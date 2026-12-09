/**
 * Storage operations of the session trash.
 *
 * Every exported operation answers with a plain object and never throws: a
 * missing directory, a permission failure, or a cross-device move becomes a
 * `{ ok: false, code, message }` result the route can serialize as-is.
 *
 * The trash never deletes a stored session's bytes outright: `trashSession`
 * moves the whole session directory under the trash root, `restoreSession`
 * moves it back, and only `purgeEntry`/`sweepExpired` remove trash-owned files.
 */

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  CACHE_FILE,
  META_FILE,
  PAYLOAD_DIR,
  RETENTION_DAYS,
  describeEntry,
  entryPaths,
  expectedExpiry,
  isExpired,
  isSafeId,
  readMeta,
  writeMetaAtomic,
} from './trash-core.js'

/** Bytes sniffed from a projection cache before falling back to a full read. */
const TITLE_SNIFF_BYTES = 262_144

/** Structured failure result. */
function fail(code, message) {
  return { ok: false, code, message }
}

/** Message text of an unknown thrown value. */
function messageOf(error) {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : JSON.stringify(error)
}

/** Node error code of an unknown thrown value, when present. */
function codeOf(error) {
  return error && typeof error === 'object' && typeof error.code === 'string' ? error.code : undefined
}

/** Translate a filesystem error into a stable result code. */
function fsCode(error, fallback) {
  switch (codeOf(error)) {
    case 'ENOENT': return 'not-found'
    case 'EACCES':
    case 'EPERM': return 'permission-denied'
    case 'ENOTDIR':
    case 'EISDIR':
    case 'EEXIST':
    case 'ENOTEMPTY': return 'path-conflict'
    case 'ENOSPC': return 'no-space'
    case 'EBUSY': return 'busy'
    case 'EXDEV': return 'cross-device'
    default: return fallback
  }
}

/** Whether a thrown value is a missing-path error. */
function isMissing(error) {
  return codeOf(error) === 'ENOENT'
}

/** Whether a thrown value is a cross-device rename failure. */
function isCrossDevice(error) {
  return codeOf(error) === 'EXDEV'
}

/** @returns {Promise<boolean>} whether the path exists (any type). */
async function pathExists(target) {
  try {
    await fs.stat(target)
    return true
  } catch (error) {
    if (isMissing(error)) return false
    throw error
  }
}

/**
 * Move a file or directory, degrading a cross-device rename into copy + remove.
 * @param {string} from - existing source path.
 * @param {string} to - destination path that must not exist.
 * @returns {Promise<void>}
 */
async function movePath(from, to) {
  try {
    await fs.rename(from, to)
    return
  } catch (error) {
    if (!isCrossDevice(error)) throw error
  }
  await fs.cp(from, to, { recursive: true, force: false, errorOnExist: true })
  await fs.rm(from, { recursive: true, force: true })
}

/**
 * Resolve the DSH home directory.
 * @param {string} [explicit] - caller-provided override.
 * @returns {string} absolute DSH home.
 */
function resolveDshHome(explicit) {
  if (typeof explicit === 'string' && explicit !== '') return explicit
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  return path.join(os.homedir(), '.dsh')
}

/**
 * Absolute path of a session's projection cache file.
 * @param {string} id - safe session id.
 * @param {string} [dshHome] - DSH home override.
 * @returns {string} `<dshHome>/storages/session_projcache/sessions/<id>.json`.
 */
export function projectionCachePathFor(id, dshHome) {
  return path.join(resolveDshHome(dshHome), 'storages', 'session_projcache', 'sessions', `${id}.json`)
}

/**
 * Whether `target` resolves strictly inside `root`.
 * @param {string} root - trash root.
 * @param {string} target - candidate path.
 * @returns {boolean} `true` when `target` is a descendant of `root`.
 */
export function isInsideRoot(root, target) {
  const resolvedRoot = path.resolve(root)
  const resolvedTarget = path.resolve(target)
  const relative = path.relative(resolvedRoot, resolvedTarget)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

/**
 * Read the session title out of a projection cache document.
 *
 * The title lives at `record.rows.title.val`. The document can reach hundreds of
 * kilobytes, so a bounded prefix is parsed first and the full file is read only
 * when that fails. Any failure yields an empty string.
 * @param {string} file - projection cache path.
 * @returns {Promise<string>} the title, or `''`.
 */
export async function readProjectionTitle(file) {
  const titleOf = (document) => {
    const value = document?.record?.rows?.title?.val
    return typeof value === 'string' ? value : ''
  }
  let prefix = ''
  try {
    const handle = await fs.open(file, 'r')
    try {
      const buffer = Buffer.alloc(TITLE_SNIFF_BYTES)
      const { bytesRead } = await handle.read(buffer, 0, TITLE_SNIFF_BYTES, 0)
      prefix = buffer.subarray(0, bytesRead).toString('utf8')
    } finally {
      await handle.close()
    }
  } catch {
    return ''
  }
  try {
    return titleOf(JSON.parse(prefix))
  } catch {
    // The prefix is truncated; fall through to a full read.
  }
  try {
    return titleOf(JSON.parse(await fs.readFile(file, 'utf8')))
  } catch {
    return ''
  }
}

/**
 * Total byte size of a directory tree, for metadata when the snapshot omits it.
 * @param {string} directory - directory path.
 * @returns {Promise<number>} summed file size, or `0` on any failure.
 */
async function directorySize(directory) {
  let total = 0
  try {
    const entries = await fs.readdir(directory, { withFileTypes: true })
    for (const entry of entries) {
      const child = path.join(directory, entry.name)
      if (entry.isDirectory()) total += await directorySize(child)
      else if (entry.isFile()) {
        try {
          total += (await fs.stat(child)).size
        } catch {
          // A single unreadable file must not fail the whole measurement.
        }
      }
    }
  } catch {
    return total
  }
  return total
}

/**
 * Read the two activity signals for one session. The Agent's own status is the
 * authority; the session store only reports whether a live body exists.
 * @param {unknown} agents - optional `ctx.agents`.
 * @param {unknown} sessions - optional `ctx.sessions`.
 * @param {string} sessionId - session id.
 * @returns {{ agentStatus: string | null, live: boolean, running: boolean }} observation.
 */
function observeActivity(agents, sessions, sessionId) {
  let agentStatus = null
  try {
    const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
    if (agent) agentStatus = typeof agent.status === 'string' ? agent.status : 'unknown'
  } catch {
    agentStatus = 'error'
  }
  let live = false
  try {
    live = Boolean(sessions && typeof sessions.get === 'function' && sessions.get(sessionId))
  } catch {
    live = false
  }
  if (agentStatus === null) {
    // No registry in this composition: fall back to a live body that reports itself.
    try {
      const session = sessions && typeof sessions.get === 'function' ? sessions.get(sessionId) : undefined
      if (session?.running === true) agentStatus = 'running'
    } catch {
      // Unreadable means unknown, which does not block.
    }
  }
  return { agentStatus, live, running: agentStatus === 'running' }
}

/**
 * Directory name the persistence backend derives from a workspace path, e.g.
 * `C:\\repo` -> `--C-repo--`. It is the only link between a stored session
 * directory and the workspace that owns it, independent of `header.cwd`.
 * @param {string} workspacePath - absolute workspace path.
 * @returns {string} project key.
 */
function projectKeyFor(workspacePath) {
  return `--${String(workspacePath).replace(/[:\\/]+/g, '-')}--`
}

/**
 * @param {unknown} registry - optional `ctx.workspaceRegistry`.
 * @returns {object[]} the registered workspaces, or an empty list.
 */
function workspaceList(registry) {
  if (!registry || typeof registry.list !== 'function') return []
  try {
    const list = registry.list()
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

/**
 * Find the workspace that owns a restored session. The stored project directory
 * wins because it is derived from the workspace path, so several workspaces with
 * different paths resolve correctly; the recorded cwd and the catalog membership
 * are fallbacks for older layouts.
 * @param {unknown} registry - optional `ctx.workspaceRegistry`.
 * @param {{ originalPath?: string, workspacePath?: string, sessionId: string }} reference - session identity.
 * @returns {object | undefined} the workspace entity, when one matches.
 */
function pickWorkspaceForRestore(registry, reference) {
  const list = workspaceList(registry)
  if (list.length === 0) return undefined
  const normalize = (value) => (typeof value === 'string' ? value.replace(/[\\/]+$/, '').toLowerCase() : '')
  // `<root>/<projectKey>/<sessionId>/<artifact>`: the key is two levels up.
  const projectKey = typeof reference.originalPath === 'string'
    ? path.basename(path.dirname(path.dirname(reference.originalPath)))
    : ''
  if (projectKey.startsWith('--') && projectKey.endsWith('--')) {
    const keyMatches = list.filter((workspace) => typeof workspace?.path === 'string' && projectKeyFor(workspace.path) === projectKey)
    if (keyMatches.length === 1) return keyMatches[0]
    if (keyMatches.length > 1) {
      // `C:\a-b` and `C:\a\b` share a project key; the recorded path breaks the tie.
      const exact = keyMatches.find((workspace) => normalize(workspace.path) === normalize(reference.workspacePath))
      return exact ?? keyMatches[0]
    }
  }
  if (reference.workspacePath) {
    const byPath = list.find((workspace) => normalize(workspace?.path) === normalize(reference.workspacePath))
    if (byPath) return byPath
  }
  return list.find((workspace) => Array.isArray(workspace?.sessionIds) && workspace.sessionIds.includes(reference.sessionId))
}

/**
 * Append one decision to `<trashRoot>/debug.log`. Best-effort diagnostics: a
 * refused delete should be explainable from the file, never from guessing.
 * @param {string} trashRoot - trash root directory.
 * @param {object} record - fields to serialize.
 * @returns {Promise<void>} resolves even when logging fails.
 */
async function recordAttempt(trashRoot, record) {
  if (typeof trashRoot !== 'string' || trashRoot === '') return
  try {
    const file = path.join(trashRoot, 'debug.log')
    const existing = await fs.readFile(file, 'utf8').catch(() => '')
    const kept = existing.length > 512 * 1024 ? existing.slice(-256 * 1024) : existing
    await fs.mkdir(trashRoot, { recursive: true })
    await fs.writeFile(file, kept + JSON.stringify({ at: new Date().toISOString(), ...record }) + '\n')
  } catch {
    // Diagnostics never fail the operation.
  }
}

/**
 * Move a directory, retrying transient Windows sharing failures. An idle but
 * still-open Session may hold a handle for a moment while its last flush lands.
 * @param {string} from - source path.
 * @param {string} to - destination path.
 * @returns {Promise<void>} resolves once the move succeeded.
 */
async function moveWithRetry(from, to) {
  const retryable = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'])
  let lastError
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await movePath(from, to)
      return
    } catch (error) {
      lastError = error
      if (!retryable.has(error?.code)) throw error
      await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)))
    }
  }
  throw lastError
}

/**
 * Move one stored session into the trash.
 * @param {object} options - dependencies and policy.
 * @param {object} options.sessionPersistence - `ctx.sessionPersistence`.
 * @param {object} [options.sessions] - optional `ctx.sessions`.
 * @param {object} [options.agents] - optional `ctx.agents`; its status decides "running".
 * @param {string} options.trashRoot - trash root directory.
 * @param {number} [options.retentionDays] - retention override, defaults to 30.
 * @param {string} [options.dshHome] - DSH home override for the projection cache.
 * @param {string} sessionId - session id to trash.
 * @returns {Promise<object>} `{ ok: true, entry }` or `{ ok: false, code, message }`.
 */
export async function trashSession(options, sessionId) {
  const {
    sessionPersistence,
    sessions,
    agents,
    workspaceRegistry,
    trashRoot,
    retentionDays = RETENTION_DAYS,
    dshHome,
    snapshots: preloaded,
  } = options ?? {}

  if (!isSafeId(sessionId)) {
    return fail('invalid-id', `会话标识不合法：${JSON.stringify(sessionId)}（只接受 A-Za-z0-9_-，1-128 位）`)
  }
  if (typeof trashRoot !== 'string' || trashRoot === '') {
    return fail('misconfigured', '没有配置回收站根目录')
  }
  if (!sessionPersistence || typeof sessionPersistence.list !== 'function') {
    return fail('unavailable', '会话持久化服务不可用')
  }

  // A batch passes one snapshot list for all of its ids: rescanning the store per
  // session would make a 50-session batch do 50 full scans.
  let snapshots = preloaded
  if (!Array.isArray(snapshots)) {
    try {
      snapshots = await sessionPersistence.list()
    } catch (error) {
      return fail('list-failed', `读取会话列表失败：${messageOf(error)}`)
    }
  }
  const snapshot = (Array.isArray(snapshots) ? snapshots : [])
    .find((candidate) => candidate?.header?.id === sessionId)
  if (!snapshot) {
    return fail('not-found', `找不到会话 ${JSON.stringify(sessionId)} 的存储记录`)
  }

  const activity = observeActivity(agents, sessions, sessionId)
  if (activity.running) {
    await recordAttempt(trashRoot, { id: sessionId, outcome: 'refused', ...activity })
    return fail('running', `会话正在运行（状态 ${activity.agentStatus}），先停止生成再删除`)
  }
  await recordAttempt(trashRoot, { id: sessionId, outcome: 'proceed', ...activity })

  const originalPath = snapshot.location?.path
  if (typeof originalPath !== 'string' || originalPath === '') {
    return fail('location-unavailable', '后端没有给出会话文件路径，无法移动')
  }
  const sessionDir = path.dirname(originalPath)

  let paths
  try {
    paths = entryPaths(trashRoot, sessionId)
  } catch (error) {
    return fail('invalid-id', `会话标识不合法：${messageOf(error)}`)
  }

  const deletedAt = new Date().toISOString()
  let expiresAt
  try {
    expiresAt = expectedExpiry(deletedAt, retentionDays)
  } catch (error) {
    return fail('misconfigured', `回收站配置无效：${messageOf(error)}`)
  }
  const projectionCache = projectionCachePathFor(sessionId, dshHome)
  const title = await readProjectionTitle(projectionCache)

  try {
    await fs.mkdir(trashRoot, { recursive: true })
    if (await pathExists(paths.entryDir)) {
      return fail('entry-exists', `回收站里已经存在这个会话的条目：${JSON.stringify(sessionId)}`)
    }
    await fs.mkdir(paths.entryDir, { recursive: true })
  } catch (error) {
    return fail(fsCode(error, 'trash-dir-failed'), messageOf(error))
  }

  try {
    await moveWithRetry(sessionDir, paths.payloadDir)
  } catch (error) {
    await fs.rm(paths.entryDir, { recursive: true, force: true }).catch(() => {})
    return fail(fsCode(error, 'move-failed'), messageOf(error))
  }

  let cacheMoved = false
  try {
    if (await pathExists(projectionCache)) {
      await movePath(projectionCache, paths.projectionCachePath)
      cacheMoved = true
    }
  } catch {
    // The projection cache is a derived artifact; losing it costs a rebuild only.
    cacheMoved = false
  }

  const sizeBytes = Number.isFinite(snapshot.sizeBytes)
    ? snapshot.sizeBytes
    : await directorySize(paths.payloadDir)
  const header = snapshot.header ?? {}
  const workspacePath = typeof header.cwd === 'string' ? header.cwd : ''
  const meta = {
    id: sessionId,
    title,
    directory: workspacePath,
    workspacePath,
    originalPath,
    deletedAt,
    expiresAt,
    sizeBytes,
    formatVersion: Number.isFinite(header.version) ? header.version : 4,
    sessionDirectory: sessionDir,
    projectionCache: cacheMoved ? projectionCache : null,
  }

  try {
    await writeMetaAtomic(paths.metaPath, meta)
  } catch (error) {
    // Put the session back before reporting: a trashed directory without
    // metadata would be an entry the Host can neither list nor restore.
    await movePath(paths.payloadDir, sessionDir).catch(() => {})
    if (cacheMoved) await movePath(paths.projectionCachePath, projectionCache).catch(() => {})
    await fs.rm(paths.entryDir, { recursive: true, force: true }).catch(() => {})
    return fail(fsCode(error, 'meta-write-failed'), messageOf(error))
  }

  // The workspace catalog keeps its own `sessionIds`; the sidebar reads it, so a
  // moved-away session would otherwise linger as an unopenable row. Every
  // workspace that lists the id is cleaned, which also covers several workspaces
  // with different paths and a session whose cwd differs from its workspace.
  const detachedFrom = await detachEverywhere(workspaceRegistry, sessionId, workspacePath)
  await recordAttempt(trashRoot, { id: sessionId, outcome: 'detached', workspaces: detachedFrom })

  return { ok: true, entry: describeEntry(meta) }
}

/**
 * List every readable trash entry, newest deletion first.
 * @param {string} trashRoot - trash root directory.
 * @param {string | number | Date} [now] - reference instant for `daysLeft`.
 * @returns {Promise<object[]>} display objects; unreadable entries are skipped.
 */
export async function listTrash(trashRoot, now = Date.now()) {
  if (typeof trashRoot !== 'string' || trashRoot === '') return []
  let names
  try {
    names = await fs.readdir(trashRoot)
  } catch {
    return []
  }
  const entries = []
  for (const name of names) {
    if (!isSafeId(name)) continue
    let meta
    try {
      meta = await readMeta(path.join(trashRoot, name, META_FILE))
    } catch {
      continue
    }
    if (meta.id !== name) continue
    entries.push(describeEntry(meta, now))
  }
  entries.sort((left, right) => Date.parse(right.deletedAt) - Date.parse(left.deletedAt))
  return entries
}

/**
 * Move one trashed session back to its original path.
 * @param {object} options - dependencies and policy.
 * @param {string} options.trashRoot - trash root directory.
 * @param {object} [options.sessionPersistence] - accepted for symmetry with the
 *   other operations; restore is a filesystem move and does not read storage.
 * @param {string} [options.dshHome] - DSH home override for the projection cache.
 * @param {string} id - session id to restore.
 * @returns {Promise<object>} `{ ok: true, sessionId }` or `{ ok: false, code, message }`.
 */
export async function restoreSession(options, id) {
  const { trashRoot, dshHome, workspaceRegistry } = options ?? {}
  if (!isSafeId(id)) {
    return fail('invalid-id', `会话标识不合法：${JSON.stringify(id)}（只接受 A-Za-z0-9_-，1-128 位）`)
  }
  if (typeof trashRoot !== 'string' || trashRoot === '') {
    return fail('misconfigured', '没有配置回收站根目录')
  }

  let paths
  try {
    paths = entryPaths(trashRoot, id)
  } catch (error) {
    return fail('invalid-id', `会话标识不合法：${messageOf(error)}`)
  }

  let meta
  try {
    meta = await readMeta(paths.metaPath)
  } catch (error) {
    return fail(isMissing(error) ? 'not-found' : 'meta-invalid',
      isMissing(error) ? '回收站里没有这个条目' : `条目元数据无法使用：${messageOf(error)}`)
  }
  if (meta.id !== id) {
    return fail('meta-invalid', '条目元数据与请求的会话不一致')
  }

  const target = meta.originalPath
  if (typeof target !== 'string' || target === '' || !path.isAbsolute(target)) {
    return fail('meta-invalid', '条目元数据缺少绝对原始路径')
  }
  const targetDir = path.dirname(target)

  try {
    if (await pathExists(target)) {
      return fail('target-exists', '原位置已存在同名会话文件，不覆盖')
    }
    if (await pathExists(targetDir)) {
      return fail('target-exists', '原位置已存在会话目录，先处理它再恢复')
    }
  } catch (error) {
    return fail(fsCode(error, 'stat-failed'), messageOf(error))
  }

  try {
    if (!(await pathExists(paths.payloadDir))) {
      return fail('payload-missing', '回收站里找不到这个会话的目录')
    }
  } catch (error) {
    return fail(fsCode(error, 'stat-failed'), messageOf(error))
  }

  try {
    // Only the parent may be created: the destination directory itself must not
    // exist, or the rename below would collide with it.
    await fs.mkdir(path.dirname(targetDir), { recursive: true })
  } catch (error) {
    return fail(fsCode(error, 'target-unavailable'), messageOf(error))
  }

  try {
    await moveWithRetry(paths.payloadDir, targetDir)
  } catch (error) {
    return fail(fsCode(error, 'move-failed'), messageOf(error))
  }

  try {
    const cacheTarget = projectionCachePathFor(id, dshHome)
    if (await pathExists(paths.projectionCachePath)) {
      await fs.mkdir(path.dirname(cacheTarget), { recursive: true })
      if (!(await pathExists(cacheTarget))) {
        await movePath(paths.projectionCachePath, cacheTarget)
      }
    }
  } catch {
    // Derived cache: a failed restore there is not a failed session restore.
  }

  try {
    await fs.rm(paths.entryDir, { recursive: true, force: true })
  } catch (error) {
    return fail(fsCode(error, 'cleanup-failed'), messageOf(error))
  }

  // Put the row back into its workspace catalog, now that the log is on disk
  // again. The stored project directory decides which workspace that is, so
  // several workspaces with different paths each get their own sessions back.
  const workspace = pickWorkspaceForRestore(workspaceRegistry, {
    originalPath: meta.originalPath,
    workspacePath: meta.workspacePath ?? meta.directory,
    sessionId: id,
  })
  if (workspace && typeof workspace.attachSession === 'function') {
    try {
      await workspace.attachSession(id)
      await recordAttempt(trashRoot, { id, outcome: 'reattached', workspace: workspace.path ?? null })
    } catch (error) {
      await recordAttempt(trashRoot, { id, outcome: 'reattach-failed', message: messageOf(error) })
    }
  }

  await recordAttempt(trashRoot, { id, outcome: 'restored' })
  return { ok: true, sessionId: id }
}

/**
 * Delete one trash entry and everything under it.
 * @param {string} trashRoot - trash root directory.
 * @param {string} id - session id whose entry is removed.
 * @returns {Promise<object>} `{ ok: true, id }` or `{ ok: false, code, message }`.
 */
/**
 * Delete one trash entry and everything under it, and drop whatever catalog row
 * still points at it. Purging is the moment the session stops existing at all,
 * so the sidebar row must not outlive it.
 * @param {string} trashRoot - trash root directory.
 * @param {string} id - session id whose entry is removed.
 * @param {object} [options] - `{ workspaceRegistry }`.
 * @returns {Promise<object>} `{ ok: true, id }` or `{ ok: false, code, message }`.
 */
export async function purgeEntry(trashRoot, id, options = {}) {
  if (!isSafeId(id)) {
    return fail('invalid-id', `会话标识不合法：${JSON.stringify(id)}（只接受 A-Za-z0-9_-，1-128 位）`)
  }
  if (typeof trashRoot !== 'string' || trashRoot === '') {
    return fail('misconfigured', '没有配置回收站根目录')
  }
  const entryDir = path.join(trashRoot, id)
  if (!isInsideRoot(trashRoot, entryDir)) {
    return fail('unsafe-path', '拒绝删除回收站之外的路径')
  }
  let meta
  try {
    meta = await readMeta(path.join(entryDir, META_FILE))
  } catch {
    meta = undefined
  }
  try {
    await fs.rm(entryDir, { recursive: true, force: true })
  } catch (error) {
    return fail(fsCode(error, 'purge-failed'), messageOf(error))
  }
  await detachEverywhere(options.workspaceRegistry, id, meta?.workspacePath ?? meta?.directory)
  await recordAttempt(trashRoot, { id, outcome: 'purged' })
  return { ok: true, id }
}

/**
 * Drop every catalog row that still lists this session, whichever workspace owns
 * it. Safe when the registry or the row is already gone.
 * @param {unknown} registry - optional `ctx.workspaceRegistry`.
 * @param {string} id - session id.
 * @param {string} [preferredPath] - the session's recorded workspace path.
 * @returns {Promise<string[]>} paths of the workspaces a row was removed from.
 */
async function detachEverywhere(registry, id, preferredPath) {
  const removedFrom = []
  for (const workspace of workspaceList(registry)) {
    const lists = Array.isArray(workspace?.sessionIds) && workspace.sessionIds.includes(id)
    const samePath = typeof preferredPath === 'string' && typeof workspace?.path === 'string'
      && workspace.path.replace(/[\\/]+$/, '').toLowerCase() === preferredPath.replace(/[\\/]+$/, '').toLowerCase()
    if (!lists && !samePath) continue
    if (typeof workspace.detachSession !== 'function') continue
    try {
      await workspace.detachSession(id)
      removedFrom.push(typeof workspace.path === 'string' ? workspace.path : '')
    } catch {
      // A row another writer already removed is not a failure.
    }
  }
  return removedFrom
}

/**
 * Purge every entry whose retention window has elapsed.
 *
 * Entries with unreadable metadata, or whose directory name disagrees with the
 * metadata id, are skipped: the sweep never guesses.
 * @param {string} trashRoot - trash root directory.
 * @param {string | number | Date | { now?: string | number | Date, workspaceRegistry?: unknown }} [options]
 *   reference instant, or an option object carrying it plus the registry.
 * @returns {Promise<{ purged: number, ids: string[], skipped: number, failures: object[] }>}
 *   purge report.
 */
export async function sweepExpired(trashRoot, options = Date.now()) {
  const now = options && typeof options === 'object' && !(options instanceof Date) ? (options.now ?? Date.now()) : options
  const workspaceRegistry = options && typeof options === 'object' && !(options instanceof Date) ? options.workspaceRegistry : undefined
  const report = { purged: 0, ids: [], skipped: 0, failures: [] }
  if (typeof trashRoot !== 'string' || trashRoot === '') return report
  let dirents
  try {
    dirents = await fs.readdir(trashRoot, { withFileTypes: true })
  } catch {
    return report
  }
  for (const dirent of dirents) {
    // Only entry directories count: the trash root also holds `debug.log`.
    if (!dirent.isDirectory()) continue
    const name = dirent.name
    if (!isSafeId(name)) {
      report.skipped += 1
      continue
    }
    let meta
    try {
      meta = await readMeta(path.join(trashRoot, name, META_FILE))
    } catch {
      report.skipped += 1
      continue
    }
    if (meta.id !== name) {
      report.skipped += 1
      continue
    }
    if (!isExpired(meta, now)) continue
    const outcome = await purgeEntry(trashRoot, name, { workspaceRegistry })
    if (outcome.ok) {
      report.purged += 1
      report.ids.push(name)
    } else {
      report.failures.push({ id: name, code: outcome.code, message: outcome.message })
    }
  }
  return report
}

/**
 * Ids this plugin is on record as having moved: current trash entries plus every
 * id named in `debug.log`. Used to keep the automatic catalog repair away from
 * sessions that simply have not been flushed to disk yet.
 * @param {string} trashRoot - trash root directory.
 * @returns {Promise<Set<string>>} recorded ids.
 */
async function readRecordedIds(trashRoot) {
  const ids = new Set()
  const entries = await listTrash(trashRoot).catch(() => [])
  for (const entry of entries) ids.add(entry.id)
  try {
    const log = await fs.readFile(path.join(trashRoot, 'debug.log'), 'utf8')
    for (const line of log.split('\n')) {
      if (line === '') continue
      try {
        const record = JSON.parse(line)
        if (record && typeof record.id === 'string') ids.add(record.id)
      } catch {
        // A torn line is not worth failing over.
      }
    }
  } catch {
    // No log yet: trash entries alone are the record.
  }
  return ids
}

/**
 * Drop catalog rows whose session is neither stored nor trashed. Older deletes
 * (or a manual file removal) can leave such rows in `storages/workspace.json`,
 * where they show up as sessions that cannot be opened.
 * @param {object} options - dependencies.
 * @param {object} options.sessionPersistence - `ctx.sessionPersistence`.
 * @param {object} options.workspaceRegistry - `ctx.workspaceRegistry`.
 * @param {string} options.trashRoot - trash root, its entries count as retained.
 * @param {boolean} [options.recordedOnly] - only touch ids this plugin deleted.
 * @returns {Promise<object>} `{ ok: true, detached, kept, failures }`.
 */
export async function repairCatalog(options) {
  const { sessionPersistence, workspaceRegistry, trashRoot, recordedOnly = false } = options ?? {}
  if (!workspaceRegistry || typeof workspaceRegistry.list !== 'function') {
    return fail('unavailable', '这个 Host 组合里没有工作区注册表，无法修复列表')
  }
  if (!sessionPersistence || typeof sessionPersistence.list !== 'function') {
    return fail('unavailable', '会话持久化服务不可用')
  }
  let stored
  try {
    stored = await sessionPersistence.list()
  } catch (error) {
    return fail('list-failed', `读取会话列表失败：${messageOf(error)}`)
  }
  const storedIds = new Set((Array.isArray(stored) ? stored : []).map((snapshot) => snapshot?.header?.id))
  const trashed = await listTrash(trashRoot).catch(() => [])
  const trashedIds = new Set(trashed.map((entry) => entry.id))
  const recorded = recordedOnly ? await readRecordedIds(trashRoot) : undefined
  const detached = []
  const failures = []
  let kept = 0
  let workspaces
  try {
    workspaces = workspaceRegistry.list()
  } catch (error) {
    return fail('unavailable', `读取工作区失败：${messageOf(error)}`)
  }
  for (const workspace of Array.isArray(workspaces) ? workspaces : []) {
    for (const id of [...(workspace?.sessionIds ?? [])]) {
      if (storedIds.has(id) || trashedIds.has(id)) {
        kept += 1
        continue
      }
      if (recorded && !recorded.has(id)) {
        // Not stored and not trashed, but this plugin never moved it: a session
        // that has not materialized yet looks the same, so leave it alone.
        kept += 1
        continue
      }
      try {
        await workspace.detachSession(id)
        detached.push(id)
      } catch (error) {
        failures.push({ id, message: messageOf(error) })
      }
    }
  }
  await recordAttempt(trashRoot, { outcome: 'repair', detached: detached.length, kept })
  return { ok: true, detached, kept, failures }
}

/**
 * Every stored session, grouped by the workspace whose catalog lists it. Used by
 * the batch-delete tab; titles come from the projection cache, running state from
 * the agent registry, and each workspace keeps its own path.
 * @param {object} options - dependencies.
 * @param {object} options.sessionPersistence - `ctx.sessionPersistence`.
 * @param {object} options.workspaceRegistry - `ctx.workspaceRegistry`.
 * @param {object} [options.agents] - optional `ctx.agents`.
 * @param {string} [options.dshHome] - DSH home override for projection titles.
 * @returns {Promise<object>} `{ ok: true, workspaces }` or a failure.
 */
export async function listWorkspaceSessions(options) {
  const { sessionPersistence, workspaceRegistry, agents, dshHome } = options ?? {}
  if (!sessionPersistence || typeof sessionPersistence.list !== 'function') {
    return fail('unavailable', '会话持久化服务不可用')
  }
  if (!workspaceRegistry || typeof workspaceRegistry.list !== 'function') {
    return fail('unavailable', '这个 Host 组合里没有工作区注册表，无法按工作区列出会话')
  }
  let snapshots
  try {
    snapshots = await sessionPersistence.list()
  } catch (error) {
    return fail('list-failed', `读取会话列表失败：${messageOf(error)}`)
  }
  const stored = new Map()
  for (const snapshot of Array.isArray(snapshots) ? snapshots : []) {
    const id = snapshot?.header?.id
    if (typeof id === 'string') stored.set(id, snapshot)
  }
  const workspaces = []
  for (const workspace of workspaceList(workspaceRegistry)) {
    const ids = Array.isArray(workspace?.sessionIds)
      ? workspace.sessionIds.filter((id) => stored.has(id))
      : []
    const sessions = []
    const wanted = ids.slice(0, 500)
    // Titles come from one small file each; walk the list in small waves so a
    // several-hundred-session workspace opens without a serial file-read crawl.
    const readRow = async (id) => {
      const snapshot = stored.get(id)
      let title = ''
      try {
        title = await readProjectionTitle(projectionCachePathFor(id, dshHome))
      } catch {
        title = ''
      }
      let running = false
      try {
        const agent = agents && typeof agents.get === 'function' ? agents.get(id) : undefined
        running = Boolean(agent) && agent.status === 'running'
      } catch {
        running = false
      }
      return {
        id,
        title,
        createdAt: Number.isFinite(snapshot?.header?.createdAt) ? snapshot.header.createdAt : null,
        sizeBytes: Number.isFinite(snapshot?.sizeBytes) ? snapshot.sizeBytes : null,
        running,
      }
    }
    for (let offset = 0; offset < wanted.length; offset += 6) {
      const wave = wanted.slice(offset, offset + 6)
      sessions.push(...await Promise.all(wave.map((id) => readRow(id))))
    }
    sessions.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
    workspaces.push({
      path: typeof workspace?.path === 'string' ? workspace.path : '',
      title: typeof workspace?.title === 'string' ? workspace.title : '',
      sessions,
    })
  }
  return { ok: true, workspaces }
}

/**
 * Move several sessions into the trash, one by one. A refused id does not stop
 * the rest; every outcome is reported.
 * @param {object} options - the same dependencies `trashSession` takes.
 * @param {string[]} ids - session ids to move.
 * @returns {Promise<object>} `{ ok: true, results: object[], trashed, failed }`.
 */
export async function trashMany(options, ids) {
  if (!Array.isArray(ids) || ids.length === 0) return fail('bad-request', '没有选择任何会话')
  if (ids.length > 200) return fail('bad-request', '一次最多删除 200 个会话')
  let snapshots
  try {
    snapshots = await options?.sessionPersistence?.list?.()
  } catch (error) {
    return fail('list-failed', `读取会话列表失败：${messageOf(error)}`)
  }
  const shared = { ...options, snapshots }
  const results = []
  for (const id of ids) {
    let outcome
    try {
      outcome = await trashSession(shared, id)
    } catch (error) {
      outcome = fail('internal-error', messageOf(error))
    }
    results.push({ id, ok: outcome.ok === true, code: outcome.code, message: outcome.message })
  }
  const trashed = results.filter((entry) => entry.ok).length
  return { ok: true, results, trashed, failed: results.length - trashed }
}

export { CACHE_FILE, META_FILE, PAYLOAD_DIR }
