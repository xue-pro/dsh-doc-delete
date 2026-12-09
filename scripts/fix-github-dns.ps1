# Pin GitHub hostnames in the Windows hosts file.
#
# Why: some local accelerators and ISP resolvers answer `github.com` with bogus
# addresses (e.g. 198.51.44.8, which is an RFC 5737 documentation range). Windows
# then picks the bogus entry and `git push` times out while `api.github.com`
# still works. This script asks a public resolver for the real addresses, writes
# them into the hosts file, and flushes the DNS cache.
#
# Run from an elevated PowerShell:
#   powershell -ExecutionPolicy Bypass -File scripts\fix-github-dns.ps1

$ErrorActionPreference = 'Stop'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Error '需要管理员权限：请以管理员身份打开 PowerShell 后重新运行。'
    exit 1
}

$hosts = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
$backup = "$hosts.bak-$(Get-Date -Format yyyyMMdd-HHmmss)"
Copy-Item $hosts $backup
Write-Host "已备份 hosts -> $backup"

# Ask public resolvers first; fall back to the addresses observed working.
$resolvers = @('223.5.5.5', '119.29.29.29', '1.1.1.1')
function Resolve-Public([string]$name, [string]$fallback) {
    foreach ($server in $resolvers) {
        try {
            $answers = @(Resolve-DnsName $name -Type A -Server $server -ErrorAction Stop |
                Where-Object { $_.IPAddress -and $_.IPAddress -notmatch '^(198\.51\.|192\.0\.2\.|203\.0\.113\.)' } |
                Select-Object -ExpandProperty IPAddress)
            if ($answers.Count -gt 0) { return $answers[0] }
        } catch {
            continue
        }
    }
    return $fallback
}

$pins = [ordered]@{
    'github.com'          = Resolve-Public 'github.com' '20.205.243.166'
    'ssh.github.com'      = Resolve-Public 'ssh.github.com' '20.205.243.160'
    'codeload.github.com' = Resolve-Public 'codeload.github.com' '20.247.166.65'
    'api.github.com'      = Resolve-Public 'api.github.com' '20.205.243.168'
}

$current = Get-Content $hosts -ErrorAction SilentlyContinue
$managed = $current | Where-Object {
    $_ -notmatch '^\s*#' -and ($_ -split '\s+')[1] -in $pins.Keys
}
$kept = $current | Where-Object {
    $_ -notmatch '^\s*#' -or ($_ -split '\s+')[1] -notin $pins.Keys
}

$block = @('# dsh-doc-delete: pinned GitHub endpoints (see scripts/fix-github-dns.ps1)')
foreach ($name in $pins.Keys) {
    $block += "$($pins[$name])`t$name"
    Write-Host ("{0,-22} -> {1}" -f $name, $pins[$name])
}

($kept + $block) | Set-Content -Path $hosts -Encoding ascii
ipconfig /flushdns | Out-Null
Write-Host 'hosts 已更新并刷新 DNS 缓存。'
if ($managed) { Write-Host "替换了 $($managed.Count) 条旧记录。" }
Write-Host '验证：git ls-remote https://github.com/xue-pro/dsh-doc-delete.git'
