# dsh-doc-delete · 会话回收站

DeepSeek Harness 的会话只有"积累"，没有"删除"：JSONL 持久化后端的文档写明 *Nothing deletes session files — logs accumulate under `root` until removed externally; the seam has no deletion API*。这个插件补上一条可逆的删除路径：删掉的会话先进回收站，30 天内随时找回，到期才真正消失。

> 代码来源：<https://github.com/xue-pro/dsh-doc-delete> · 作者：xue-pro · 许可：MIT

## 它做什么

- **单条删除**：会话行悬停出现垃圾桶按钮，确认后把整个会话目录 `…/<projectKey>/<sessionId>/` 移进回收站并写元数据。
- **批量删除**：侧栏底部的清单按钮打开批量页，按**工作区分区**——每个工作区一枚 chip，选中后只列该工作区的会话，支持全选；正在运行的会话不可勾选。跨工作区选择会保留，一次提交。
- **回收站**：侧栏底部的垃圾桶按钮（带条目数徽标）。条目显示标题、工作区路径（可点击复制）、大小、删除时间、剩余天数与剩余期限进度条；可「恢复」或「彻底删除」（二次确认），另有搜索与「7 天内到期 / 已到期」筛选、分组标题、到期清理。
- **目录表同步**：侧栏的行来自工作区目录表（`storages/workspace.json` 的 `sessionIds`），不是磁盘扫描。删除时摘行、恢复时挂回，彻底删除与到期清扫同样摘行；打开面板时还会对账一次，清掉历史遗留的、打不开的行（只处理本插件确实删过的 id，避免误伤尚未落盘的空白会话）。
- **多工作区**：会话归属由存储目录的项目键（`…/--C-Users-...-project--/<id>/`）决定，不是 `header.cwd`。删除会清掉所有登记过该 id 的工作区目录表，恢复只挂回项目键对应的那一个。
- **保留期 30 天**：Host 启动后延迟扫一次，之后每小时扫一次；到期条目连同元数据一起删除，全程写审计日志。

## 为什么是"移动目录"

会话在磁盘上就是一个目录一个日志文件（`session.v4.jsonl.zstd`）。持久化后端列会话时按需扫描根目录，所以目录移出根目录后它就不再出现在列表里；移回去，它完整回来（同一 id、同一份日志、同一份投影缓存）。没有数据库要改，没有索引要修：SQLite 全文索引是派生数据，会在下次对账时跟着消失或回来。

## 故障排查：`git push` 超时但 `api.github.com` 正常

本机 DNS 可能把 `github.com` 解析到 `198.51.44.x`（RFC 5737 文档保留段）之类的假地址，Windows 挑中假地址后 `git push` 直接超时。诊断：

```powershell
Resolve-DnsName github.com -Type A
Resolve-DnsName github.com -Type A -Server 223.5.5.5   # 公共解析器给出的才是真地址
```

修复（需要管理员权限）：仓库自带脚本会把真实地址钉进 hosts 并刷新缓存，改动前先备份 hosts。

```powershell
powershell -ExecutionPolicy Bypass -File scripts\fix-github-dns.ps1
```

## 限制

- **只有"正在运行"的会话拒绝删除**：依据是 Agent 自己的状态（`ctx.agents.get(id).status === 'running'`），即有回合在生成或等待确认。仅仅在侧栏开着、看着的会话是 `idle`，可以直接删；Windows 上短暂的共享冲突会做有限重试。
- 跨卷时不能 rename，退化为"复制 → 删除"，慢一些但结果一致。
- 删除的是会话记录，不清理该会话写过的文件、附件和已挂载的产物。
- 会话行的删除按钮挂在宿主的 `@media (hover: hover)` 条带里，触屏设备没有入口；批量页不受影响。
- 批量列表为每个会话读一次投影缓存取标题，几百个会话时首次打开会有可感知的延迟。

## 配置

Host 侧三个环境变量，默认值就是想要的（新名优先，旧名继续生效）：

| 变量 | 默认 | 含义 |
|---|---|---|
| `DSH_DOC_DELETE_RETENTION_DAYS` / `SESSION_TRASH_RETENTION_DAYS` | `30` | 保留天数 |
| `DSH_DOC_DELETE_SWEEP_MS` / `SESSION_TRASH_SWEEP_MS` | `3600000` | 清扫间隔（毫秒） |
| `DSH_DOC_DELETE_ROOT` / `SESSION_TRASH_ROOT` | `<DSH home>/session-trash` | 回收站目录 |

## 验证状态

- 单测：`npm test`（= `node --test --test-isolation=none test/trash-core.test.mjs test/trash.test.mjs`）→ **53/53**。
- 真实形态：`node test/real-shape.mjs` 用真会话目录与真投影缓存的副本跑「删除 → 列表 → 恢复 → 彻底删除 → 到期清扫」，恢复后日志 sha256 不变。
- 接线：`node test/wiring.mjs` 用假 Cordis 上下文跑 Host 的 `apply()` 并逐个打真 `Request`，再用 stub loader + stub React 加载浏览器半，验证模块 id、两个槽位注册与组件可渲染。
- 未验证：浏览器里的实际观感与点击（开发环境没有页面控制能力）。安装结果为 `application: applied`、`warnings: []`。

## 组件

- `index.js`：Host 插件入口、`TrashService`、`POST /api/session-trash` 路由（`list` / `sessions` / `trash` / `trashMany` / `restore` / `purge` / `sweep` / `repair`）。
- `src/trash.js`：移动、元数据、恢复、彻底删除、清扫、目录表对账、按工作区列举。
- `src/trash-core.js`：保留期与元数据的纯逻辑。
- `client.js`：浏览器半。侧栏底部两个入口（回收站 / 批量删除）、会话行删除按钮、面板与确认视图。
