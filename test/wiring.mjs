/**
 * Wiring check for both halves of dsh-doc-delete.
 *
 *   node test/wiring.mjs
 *
 * It boots the Host plugin against a fake Cordis context and drives every route
 * action, then loads the browser bundle with a stub module loader and a stub
 * React to prove it registers the two slots. No DSH process, no browser.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const workspaceKey = '--C-Users-someone-project--'
const workspacePath = 'C:\\Users\\someone\\project'
const ID_A = 'aaaaaaaa-1111-4111-8111-111111111111'
const ID_B = 'bbbbbbbb-2222-4222-8222-222222222222'
const ID_C = 'cccccccc-3333-4333-8333-333333333333'
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-doc-delete-wiring-'))
const sessionsRoot = path.join(root, 'sessions', workspaceKey)
const dshHome = path.join(root, 'home')
const trashRoot = path.join(dshHome, 'session-trash')
const cacheRoot = path.join(dshHome, 'storages', 'session_projcache', 'sessions')

// The plugin resolves its trash root from DSH_HOME. Point both at the temp tree
// before it is imported, or the harness would read (and move into) the real one.
process.env.DSH_HOME = dshHome
process.env.SESSION_TRASH_ROOT = trashRoot
assert.ok(trashRoot.startsWith(root), 'the harness must stay inside its temp tree')

/* ---------- a tiny dynamic persistence backed by real files ---------- */

const persistence = {
  async list() {
    let projects = []
    try {
      projects = await fs.readdir(path.join(root, 'sessions'), { withFileTypes: true })
    } catch {
      return []
    }
    const snapshots = []
    for (const project of projects) {
      if (!project.isDirectory()) continue
      const projectDir = path.join(root, 'sessions', project.name)
      for (const entry of await fs.readdir(projectDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const dir = path.join(projectDir, entry.name)
        const files = await fs.readdir(dir).catch(() => [])
        const artifact = files.find((name) => name.startsWith('session.') && !name.endsWith('.meta.json'))
        if (!artifact) continue
        const stat = await fs.stat(path.join(dir, artifact))
        snapshots.push({
          header: { id: entry.name, cwd: workspacePath, createdAt: Date.now(), version: 4 },
          location: { path: path.join(dir, artifact) },
          sizeBytes: stat.size,
        })
      }
    }
    return snapshots
  },
}

const workspace = {
  path: workspacePath,
  title: 'project',
  sessionIds: [ID_A, ID_B, ID_C],
  async detachSession(id) { this.sessionIds = this.sessionIds.filter((value) => value !== id) },
  async attachSession(id) { if (!this.sessionIds.includes(id)) this.sessionIds = [id, ...this.sessionIds] },
}

const agents = { get: (id) => ({ id, status: id === ID_C ? 'running' : 'idle' }) }

/* ---------- fake Cordis context ---------- */

const services = {
  sessionPersistence: persistence,
  connection: undefined,
  sessions: { get: () => undefined },
  agents,
  workspaceRegistry: { list: () => [workspace] },
}

let route = null
const effects = []
function makeScope(bound) {
  return {
    ...bound,
    logger: { warn() {}, info() {} },
    provide(name, value) { services[name] = value },
    inject(deps, callback) {
      const missing = deps.filter((name) => services[name] === undefined)
      if (missing.length > 0) return
      callback(makeScope(Object.fromEntries(deps.map((name) => [name, services[name]]))))
    },
    effect(factory, label) {
      const disposer = factory()
      effects.push({ label, disposer })
      return disposer
    },
  }
}

const connection = {
  fetch: {
    register(options) {
      route = options
      return () => { route = null }
    },
  },
}

const plugin = await import('../index.js')
const ctx = {
  logger: { warn() {}, info() {} },
  inject(deps, callback) {
    if (deps.includes('connection')) services.connection = connection
    callback(makeScope(Object.fromEntries(deps.map((name) => [name, services[name]]))))
  },
}

plugin.apply(ctx)

assert.equal(plugin.name, 'dsh-doc-delete')
assert.equal(plugin.ROUTE_PATH, '/api/session-trash')
assert.ok(route, 'the Host must register its route')
assert.deepEqual(route.methods, ['POST'])

const call = async (body) => {
  const response = await route.fetch(new Request('http://127.0.0.1/api/session-trash', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }))
  assert.equal(response.status, 200, 'the route always answers 200')
  return response.json()
}

/* ---------- fixture: three stored sessions with titles ---------- */

async function addSession(id, title) {
  const dir = path.join(sessionsRoot, id)
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'session.v4.jsonl.zstd'), 'log-bytes-' + id)
  await fs.mkdir(cacheRoot, { recursive: true })
  await fs.writeFile(path.join(cacheRoot, id + '.json'), JSON.stringify({ record: { rows: { title: { val: title } } } }))
}

await addSession(ID_A, '第一个会话')
await addSession(ID_B, '第二个会话')
await addSession(ID_C, '正在跑的会话')

/* ---------- every action the client can send ---------- */

const empty = await call({ action: 'list' })
assert.equal(empty.ok, true)
assert.deepEqual(empty.entries, [])
assert.equal(empty.retentionDays, 30)

const catalog = await call({ action: 'sessions' })
assert.equal(catalog.ok, true, JSON.stringify(catalog))
const group = catalog.workspaces.find((entry) => entry.path === workspacePath)
assert.ok(group, 'the workspace must be listed')
assert.equal(group.sessions.length, 3)
const byId = new Map(group.sessions.map((session) => [session.id, session]))
assert.equal(byId.get(ID_A).title, '第一个会话')
assert.equal(byId.get(ID_C).running, true)
assert.equal(byId.get(ID_A).running, false)

const one = await call({ action: 'trash', id: ID_A })
assert.equal(one.ok, true, JSON.stringify(one))
assert.equal(one.entry.title, '第一个会话')

const batch = await call({ action: 'trashMany', ids: [ID_B, ID_C, 'not-a-real-id'] })
assert.equal(batch.ok, true, JSON.stringify(batch))
assert.equal(batch.trashed, 1, 'only the idle, stored session moves')
assert.equal(batch.failed, 2)
assert.equal(batch.results.find((entry) => entry.id === ID_C).code, 'running')

const listed = await call({ action: 'list' })
assert.equal(listed.entries.length, 2)
assert.deepEqual(listed.entries.map((entry) => entry.id).sort(), [ID_A, ID_B].sort())
assert.equal(workspace.sessionIds.includes(ID_C), true, 'the running session stays in its workspace')

const restored = await call({ action: 'restore', id: ID_A })
assert.equal(restored.ok, true, JSON.stringify(restored))
assert.equal(await fs.readFile(path.join(sessionsRoot, ID_A, 'session.v4.jsonl.zstd'), 'utf8'), 'log-bytes-' + ID_A)
assert.equal(workspace.sessionIds.includes(ID_A), true, 'restore puts the row back')

const purged = await call({ action: 'purge', id: ID_B })
assert.equal(purged.ok, true, JSON.stringify(purged))
assert.equal(await fs.access(path.join(trashRoot, ID_B)).then(() => true, () => false), false)

const swept = await call({ action: 'sweep' })
assert.equal(swept.ok, true)
assert.equal(swept.purged, 0)

const repaired = await call({ action: 'repair' })
assert.equal(repaired.ok, true, JSON.stringify(repaired))
assert.deepEqual(repaired.detached, [], 'nothing stale to reconcile')

const bad = await call('{not json')
assert.equal(bad.ok, false)
assert.equal(bad.code, 'bad-request')

const unknown = await call({ action: 'nope' })
assert.equal(unknown.code, 'unknown-action')

console.log('ok  host route    list / sessions / trash / trashMany / restore / purge / sweep / repair')
console.log('ok  host effects  ' + effects.map((entry) => entry.label).join(' | '))
console.log('ok  catalog sync  detach on trash, attach on restore, running session untouched')

/* ---------- browser bundle: stub loader, stub React ---------- */

const registrations = []
const injections = []
let loaded = null
const fakeReact = {
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useRef: () => ({ current: null }),
}

globalThis.window = {
  __ModuleLoader__: {
    load(options) { loaded = options },
  },
}
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, entries: [] }) })

await import('../client.js')
assert.ok(loaded, 'the bundle must call window.__ModuleLoader__.load')
assert.equal(loaded.id, 'dsh-doc-delete')

const clientPlugin = loaded.factory((name) => {
  assert.equal(name, 'react')
  return fakeReact
})
assert.equal(clientPlugin.name, 'dsh-doc-delete')
assert.ok(clientPlugin.inject.includes('slots'))

// The panel shows this version; it must not drift from the package manifest.
const manifest = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8'))
assert.equal(clientPlugin.version, manifest.version, 'client VERSION must match package.json')

clientPlugin.apply({
  effect: (factory) => { factory() },
  slots: {
    inject: (name, callback) => { injections.push(name); callback() },
    register: (options, component) => { registrations.push({ options, component }) },
  },
})

assert.deepEqual(
  injections.sort(),
  ['sidebar.footer.action', 'sidebar.footer.action', 'sidebar.workspaces.session.row.action'],
)
const footer = registrations.find((entry) => entry.options.id === 'dsh-doc-delete.footer')
const batchEntry = registrations.find((entry) => entry.options.id === 'dsh-doc-delete.batch')
const row = registrations.find((entry) => entry.options.name === 'sidebar.workspaces.session.row.action')
assert.ok(footer && batchEntry && row, 'footer, batch and row entries must all be registered')
assert.equal(footer.options.name, 'sidebar.footer.action')
assert.equal(batchEntry.options.name, 'sidebar.footer.action')
assert.equal(row.options.id, 'dsh-doc-delete.delete')
assert.equal(typeof footer.component, 'function')
assert.equal(typeof row.component, 'function')

// Render each entry once with stub React: this catches a component that throws
// before touching the DOM.
const rowTree = row.component({ sessionId: ID_A, displayTitle: '第一个会话' })
assert.ok(rowTree && rowTree.type === 'button', 'the row entry renders a button')
const footerTree = footer.component({ wide: true })
assert.ok(footerTree && footerTree.children, 'the footer entry renders')
const batchTree = batchEntry.component({ wide: true })
assert.ok(batchTree && batchTree.children, 'the batch footer entry renders')

/* ---------- refresh vs reload: the branch that decides a page reload ---------- */

let refreshes = 0
clientPlugin.apply({
  effect: (factory) => { factory() },
  slots: { inject: (name, callback) => callback(), register: () => {} },
  sessions: { refresh: async () => { refreshes += 1 } },
})
assert.equal(clientPlugin.__probe.hasSessions(), true, 'the client session service must be visible')
assert.equal(clientPlugin.__probe.refreshSidebarList(), true, 'a visible service means in-place refresh, never a reload')
assert.equal(refreshes, 1)

// Without the service the same call must ask for the page-level fallback.
const realWarn = console.warn
console.warn = () => {}
clientPlugin.apply({
  effect: (factory) => { factory() },
  slots: { inject: (name, callback) => callback(), register: () => {} },
})
assert.equal(clientPlugin.__probe.hasSessions(), false)
assert.equal(clientPlugin.__probe.refreshSidebarList(), false, 'no service means the caller reloads')
console.warn = realWarn

console.log('ok  refresh path   in-place refresh when ctx.sessions exists, reload only as fallback')

console.log('ok  client bundle  id / inject / slot ids / row render')

await fs.rm(root, { recursive: true, force: true })
