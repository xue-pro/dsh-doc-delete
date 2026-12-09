/**
 * Integration tests for the trash storage operations, run against real files in
 * a throwaway temporary directory with a fake `sessionPersistence`.
 *
 * Nothing here touches a real DSH home: every path is created under one
 * `mkdtemp` root and removed afterwards.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

import * as plugin from '../index.js'
import { DAY_MS } from '../src/trash-core.js'
import {
  listTrash,
  listWorkspaceSessions,
  projectionCachePathFor,
  purgeEntry,
  repairCatalog,
  restoreSession,
  sweepExpired,
  trashMany,
  trashSession,
} from '../src/trash.js'

const created = []

after(async () => {
  for (const directory of created) {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => {})
  }
})

const UUID_A = '3f7c1e6a-1b2c-4d5e-8f90-112233445566'
const UUID_B = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d'
const UUID_C = 'c1c2c3c4-d5d6-47e8-9fa0-b1b2b3b4b5b6'
const UUID_DEAD = 'deadbeef-dead-4ead-8ead-deaddeaddead'

/**
 * A self-contained fake DSH home: a store root with one directory per session
 * and a projection-cache tree, plus the trash root.
 */
class Fixture {
  constructor(root) {
    this.root = root
    this.dshHome = path.join(root, 'dsh')
    this.trashRoot = path.join(root, 'trash')
    this.storeRoot = path.join(root, 'sessions')
    this.workspaceKey = '--C-Users-someone-project--'
    /** @type {Map<string, { id: string, logPath: string, cwd: string, sizeBytes: number }>} */
    this.sessions = new Map()
  }

  /** Original session directory of an id. */
  sessionDir(id) {
    return path.join(this.storeRoot, this.workspaceKey, id)
  }

  /** Create a stored session on disk and register it with the fake persistence. */
  async addSession(id, options = {}) {
    const {
      cwd = 'C:\\Users\\someone\\project',
      title = '',
      body = 'compressed-session-bytes',
      sizeBytes,
    } = options
    const sessionDir = this.sessionDir(id)
    await fs.mkdir(sessionDir, { recursive: true })
    const logPath = path.join(sessionDir, 'session.v4.jsonl.zstd')
    await fs.writeFile(logPath, body)
    await fs.writeFile(path.join(sessionDir, 'session.v4.meta.json'), '{"version":4}')
    if (title !== '') await this.writeProjection(id, title)
    this.sessions.set(id, {
      id,
      logPath,
      cwd,
      sizeBytes: sizeBytes ?? Buffer.byteLength(body),
    })
    return logPath
  }

  /** Write a projection cache document carrying a title row. */
  async writeProjection(id, title) {
    const target = projectionCachePathFor(id, this.dshHome)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, JSON.stringify({
      version: 7,
      record: { identity: { formatVersion: 4 }, rows: { title: { ver: 1, seq: 2, val: title } } },
    }))
    return target
  }

  /** Fake `ctx.sessionPersistence`. */
  persistence(options = {}) {
    const { fail = false } = options
    return {
      list: async () => {
        if (fail) throw new Error('backend exploded')
        return [...this.sessions.values()].map((session) => ({
          header: { version: 4, id: session.id, createdAt: 1_700_000_000_000, cwd: session.cwd },
          revision: 'rev-1',
          sizeBytes: session.sizeBytes,
          location: { kind: 'jsonl', path: session.logPath },
        }))
      },
    }
  }

  /** Fake `ctx.sessions` reporting the given ids as open. */
  live(ids) {
    return { list: () => ids.map((id) => ({ id })) }
  }

  /** Fake `ctx.agents` handing out one agent per id with a fixed status. */
  agent(status) {
    return { get: (id) => ({ id, status }) }
  }

  trashRootFor(id) {
    return path.join(this.trashRoot, id)
  }

  async metaOf(id) {
    return JSON.parse(await fs.readFile(path.join(this.trashRootFor(id), 'meta.json'), 'utf8'))
  }

  async writeMeta(id, meta) {
    const metaPath = path.join(this.trashRootFor(id), 'meta.json')
    await fs.writeFile(metaPath, JSON.stringify(meta, null, 2))
  }
}

/** Fresh fixture per test. */
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-doc-delete-it-'))
  created.push(root)
  return new Fixture(root)
}

/** Small helper: does this path exist? */
async function exists(target) {
  try {
    await fs.stat(target)
    return true
  } catch {
    return false
  }
}

describe('trashSession', () => {
  it('moves the session directory and writes correct metadata', async () => {
    const fx = await fixture()
    const logPath = await fx.addSession(UUID_A, { title: 'Rocket launch notes' })
    const startedBefore = Date.now()

    const result = await trashSession({
      sessionPersistence: fx.persistence(),
      trashRoot: fx.trashRoot,
      dshHome: fx.dshHome,
    }, UUID_A)

    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(await exists(fx.sessionDir(UUID_A)), false, 'the original directory must be gone')
    assert.equal(await exists(logPath), false, 'the log must have moved with the directory')

    const payload = path.join(fx.trashRootFor(UUID_A), 'session', 'session.v4.jsonl.zstd')
    assert.equal(await exists(payload), true, 'the log must now live in the trash')
    assert.equal(await exists(path.join(fx.trashRootFor(UUID_A), 'session', 'session.v4.meta.json')), true,
      'every file of the session directory must move, not only the log')

    const meta = await fx.metaOf(UUID_A)
    assert.equal(meta.id, UUID_A)
    assert.equal(meta.title, 'Rocket launch notes')
    assert.equal(meta.directory, 'C:\\Users\\someone\\project')
    assert.equal(meta.originalPath, logPath)
    assert.equal(meta.formatVersion, 4)
    assert.equal(meta.sizeBytes, Buffer.byteLength('compressed-session-bytes'))
    assert.equal(Date.parse(meta.expiresAt) - Date.parse(meta.deletedAt), 30 * DAY_MS,
      'expiresAt must be exactly 30 days after deletedAt')
    assert.ok(Date.parse(meta.deletedAt) >= startedBefore - 1000)

    assert.equal(await exists(path.join(fx.trashRootFor(UUID_A), 'projcache.json')), true,
      'the projection cache must be moved alongside the session')
    assert.equal(await exists(projectionCachePathFor(UUID_A, fx.dshHome)), false)

    assert.equal(result.entry.id, UUID_A)
    assert.equal(result.entry.title, 'Rocket launch notes')
    assert.equal(result.entry.daysLeft, 30)
    assert.equal(result.entry.expired, false)
  })

  it('honours a retention override', async () => {
    const fx = await fixture()
    await fx.addSession(UUID_A)
    const result = await trashSession({
      sessionPersistence: fx.persistence(),
      trashRoot: fx.trashRoot,
      dshHome: fx.dshHome,
      retentionDays: 7,
    }, UUID_A)
    assert.equal(result.ok, true, JSON.stringify(result))
    const meta = await fx.metaOf(UUID_A)
    assert.equal(Date.parse(meta.expiresAt) - Date.parse(meta.deletedAt), 7 * DAY_MS)
  })

  it('survives a missing projection cache and reports an empty title', async () => {
    const fx = await fixture()
    await fx.addSession(UUID_A, { title: '' })
    const result = await trashSession({
      sessionPersistence: fx.persistence(),
      trashRoot: fx.trashRoot,
      dshHome: fx.dshHome,
    }, UUID_A)
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal((await fx.metaOf(UUID_A)).title, '')
    assert.equal(await exists(path.join(fx.trashRootFor(UUID_A), 'projcache.json')), false)
  })

  it('survives an unparsable projection cache', async () => {
    const fx = await fixture()
    await fx.addSession(UUID_A)
    const cachePath = projectionCachePathFor(UUID_A, fx.dshHome)
    await fs.mkdir(path.dirname(cachePath), { recursive: true })
    await fs.writeFile(cachePath, '{not json at all')
    const result = await trashSession({
      sessionPersistence: fx.persistence(),
      trashRoot: fx.trashRoot,
      dshHome: fx.dshHome,
    }, UUID_A)
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal((await fx.metaOf(UUID_A)).title, '')
  })

  it('rejects an id the persistence layer does not know', async () => {
    const fx = await fixture()
    const result = await trashSession({
      sessionPersistence: fx.persistence(),
      trashRoot: fx.trashRoot,
      dshHome: fx.dshHome,
    }, UUID_A)
    assert.equal(result.ok, false)
    assert.equal(result.code, 'not-found')
  })

  it('rejects a session whose turn is still running, leaving it in place', async () => {
    const fx = await fixture()
    const logPath = await fx.addSession(UUID_A)
    const result = await trashSession({
      sessionPersistence: fx.persistence(),
      sessions: fx.live([UUID_A]),
      agents: fx.agent('running'),
      trashRoot: fx.trashRoot,
      dshHome: fx.dshHome,
    }, UUID_A)
    assert.equal(result.ok, false)
    assert.equal(result.code, 'running')
    assert.match(result.message, /会话正在运行/)
    assert.equal(await exists(logPath), true)
    assert.equal(await exists(fx.trashRootFor(UUID_A)), false)
    const log = await fs.readFile(path.join(fx.trashRoot, 'debug.log'), 'utf8')
    assert.match(log, /"outcome":"refused"/)
    assert.match(log, /"agentStatus":"running"/)
  })

  it('deletes a session that is open but idle', async () => {
    const fx = await fixture()
    const logPath = await fx.addSession(UUID_A, { title: 'Open but idle' })
    const result = await trashSession({
      sessionPersistence: fx.persistence(),
      sessions: fx.live([UUID_A]),
      agents: fx.agent('idle'),
      trashRoot: fx.trashRoot,
      dshHome: fx.dshHome,
    }, UUID_A)
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(await exists(logPath), false)
    assert.equal(await exists(path.join(fx.trashRootFor(UUID_A), 'meta.json')), true)
  })

  it('detaches the row from the workspace catalog and reattaches it on restore', async () => {
    const fx = await fixture()
    const workspacePath = 'C:\\Users\\26361\\Documents\\deepseek-harness\\default-workspace'
    await fx.addSession(UUID_A, { title: 'Cataloged', cwd: workspacePath })
    const workspace = {
      path: workspacePath,
      sessionIds: [UUID_A],
      detached: [],
      attached: [],
      async detachSession(id) { this.detached.push(id); this.sessionIds = this.sessionIds.filter((x) => x !== id) },
      async attachSession(id) { this.attached.push(id); if (!this.sessionIds.includes(id)) this.sessionIds = [id, ...this.sessionIds] },
    }
    const registry = { list: () => [workspace] }
    const context = {
      sessionPersistence: fx.persistence(),
      workspaceRegistry: registry,
      trashRoot: fx.trashRoot,
      dshHome: fx.dshHome,
    }

    const trashed = await trashSession(context, UUID_A)
    assert.equal(trashed.ok, true, JSON.stringify(trashed))
    assert.deepEqual(workspace.detached, [UUID_A], 'the sidebar row must leave the catalog')

    const restored = await restoreSession(context, UUID_A)
    assert.equal(restored.ok, true, JSON.stringify(restored))
    assert.deepEqual(workspace.attached, [UUID_A], 'restore must put the row back')
    assert.deepEqual(workspace.sessionIds, [UUID_A])
  })

  it('treats an absent or broken session service as no active session information', async () => {
    for (const sessions of [undefined, null, {}, { list: () => { throw new Error('nope') } }]) {
      const fx = await fixture()
      await fx.addSession(UUID_A)
      const result = await trashSession({
        sessionPersistence: fx.persistence(),
        sessions,
        trashRoot: fx.trashRoot,
        dshHome: fx.dshHome,
      }, UUID_A)
      assert.equal(result.ok, true, `sessions=${JSON.stringify(sessions)} -> ${JSON.stringify(result)}`)
    }
  })

  it('refuses unsafe ids without touching the filesystem', async () => {
    const fx = await fixture()
    const persistence = fx.persistence()
    for (const id of ['../x', 'a/b', 'a\\b', '', '.', '..', undefined, null]) {
      const result = await trashSession({
        sessionPersistence: persistence,
        trashRoot: fx.trashRoot,
        dshHome: fx.dshHome,
      }, id)
      assert.equal(result.ok, false, `expected ${JSON.stringify(id)} to be refused`)
      assert.equal(result.code, 'invalid-id')
    }
    assert.equal(await exists(path.join(fx.root, 'x')), false)
    assert.equal(await exists(fx.trashRoot), false, 'a refused id must not even create the trash root')
  })

  it('reports a stored session with no materialized file', async () => {
    const fx = await fixture()
    const persistence = {
      list: async () => [{
        header: { version: 4, id: UUID_A, createdAt: 1, cwd: 'C:\\w' },
        revision: 'r1',
        location: undefined,
      }],
    }
    const result = await trashSession({ sessionPersistence: persistence, trashRoot: fx.trashRoot, dshHome: fx.dshHome }, UUID_A)
    assert.equal(result.ok, false)
    assert.equal(result.code, 'location-unavailable')
  })

  it('reports a failed listing instead of throwing', async () => {
    const fx = await fixture()
    const result = await trashSession({
      sessionPersistence: fx.persistence({ fail: true }),
      trashRoot: fx.trashRoot,
      dshHome: fx.dshHome,
    }, UUID_A)
    assert.equal(result.ok, false)
    assert.equal(result.code, 'list-failed')
  })
})

describe('repairCatalog', () => {
  it('drops rows with no stored session and keeps stored or trashed ones', async () => {
    const fx = await fixture()
    await fx.addSession(UUID_A)
    await fx.addSession(UUID_C)
    const context = {
      sessionPersistence: fx.persistence(),
      trashRoot: fx.trashRoot,
      dshHome: fx.dshHome,
    }
    await trashSession(context, UUID_C)

    const workspace = {
      path: 'C:\\repo',
      sessionIds: [UUID_A, UUID_C, UUID_DEAD],
      detached: [],
      async detachSession(id) { this.detached.push(id); this.sessionIds = this.sessionIds.filter((x) => x !== id) },
    }
    const report = await repairCatalog({
      sessionPersistence: fx.persistence(),
      workspaceRegistry: { list: () => [workspace] },
      trashRoot: fx.trashRoot,
    })

    assert.equal(report.ok, true, JSON.stringify(report))
    assert.deepEqual(report.detached, [UUID_DEAD])
    assert.equal(report.kept, 2)
    assert.deepEqual(workspace.sessionIds, [UUID_A, UUID_C])
  })

  it('reports missing services instead of throwing', async () => {
    const report = await repairCatalog({})
    assert.equal(report.ok, false)
    assert.equal(report.code, 'unavailable')
  })

  it('leaves unrecorded rows alone when asked to trust the delete log', async () => {
    const fx = await fixture()
    await fx.addSession(UUID_A)
    const workspace = {
      path: 'C:\\repo',
      sessionIds: [UUID_A, UUID_DEAD],
      detached: [],
      async detachSession(id) { this.detached.push(id); this.sessionIds = this.sessionIds.filter((x) => x !== id) },
    }
    const options = {
      sessionPersistence: fx.persistence(),
      workspaceRegistry: { list: () => [workspace] },
      trashRoot: fx.trashRoot,
      recordedOnly: true,
    }

    const first = await repairCatalog(options)
    assert.deepEqual(first.detached, [], 'a never-flushed session must survive the reconcile')

    await fs.mkdir(fx.trashRoot, { recursive: true })
    await fs.writeFile(path.join(fx.trashRoot, 'debug.log'),
      JSON.stringify({ at: new Date().toISOString(), id: UUID_DEAD, outcome: 'proceed' }) + '\n')

    const second = await repairCatalog(options)
    assert.deepEqual(second.detached, [UUID_DEAD], 'a recorded delete is reconciled')
  })

  it('keeps several workspaces straight when their paths differ from the cwd', async () => {
    const fx = await fixture()
    // The stored directory belongs to `--C-Users-someone-project--`, while the
    // session records a different cwd: only the storage layout identifies the
    // owning workspace.
    await fx.addSession(UUID_A, { cwd: 'D:\\other\\sub' })
    const makeWorkspace = (workspacePath) => ({
      path: workspacePath,
      sessionIds: [UUID_A],
      detached: 0,
      attached: 0,
      async detachSession(id) {
        this.detached += 1
        this.sessionIds = this.sessionIds.filter((x) => x !== id)
      },
      async attachSession(id) {
        this.attached += 1
        if (!this.sessionIds.includes(id)) this.sessionIds = [id, ...this.sessionIds]
      },
    })
    const owner = makeWorkspace('C:\\Users\\someone\\project')
    const other = makeWorkspace('D:\\other')
    const context = {
      sessionPersistence: fx.persistence(),
      workspaceRegistry: { list: () => [owner, other] },
      trashRoot: fx.trashRoot,
      dshHome: fx.dshHome,
    }

    assert.equal((await trashSession(context, UUID_A)).ok, true)
    assert.equal(owner.detached, 1)
    assert.equal(other.detached, 1, 'every catalog that lists the id is cleaned')

    assert.equal((await restoreSession(context, UUID_A)).ok, true)
    assert.equal(owner.attached, 1, 'the row returns to the workspace that owns the directory')
    assert.equal(other.attached, 0, 'a different workspace is not touched')
    assert.deepEqual(owner.sessionIds, [UUID_A])
    assert.deepEqual(other.sessionIds, [])
  })

  it('purges an entry and drops the catalog row that still lists it', async () => {
    const fx = await fixture()
    await fx.addSession(UUID_A, { cwd: 'C:\\repo' })
    const workspace = {
      path: 'C:\\repo',
      sessionIds: [UUID_A],
      counters: { detached: 0 },
      async detachSession(id) {
        this.counters.detached += 1
        this.sessionIds = this.sessionIds.filter((x) => x !== id)
      },
    }
    const registry = { list: () => [workspace] }
    const context = {
      sessionPersistence: fx.persistence(),
      workspaceRegistry: registry,
      trashRoot: fx.trashRoot,
      dshHome: fx.dshHome,
    }
    assert.equal((await trashSession(context, UUID_A)).ok, true)
    // An entry written before this build still carries its row.
    workspace.sessionIds = [UUID_A]

    const purged = await purgeEntry(fx.trashRoot, UUID_A, { workspaceRegistry: registry })
    assert.equal(purged.ok, true, JSON.stringify(purged))
    assert.deepEqual(workspace.sessionIds, [])
    assert.equal(workspace.counters.detached, 2)
    assert.equal(await exists(fx.trashRootFor(UUID_A)), false)
  })
})

describe('listTrash', () => {
  it('lists trashed sessions newest first with a correct countdown', async () => {
    const fx = await fixture()
    await fx.addSession(UUID_A, { title: 'First' })
    await fx.addSession(UUID_B, { title: 'Second' })
    const persistence = fx.persistence()
    const context = { sessionPersistence: persistence, trashRoot: fx.trashRoot, dshHome: fx.dshHome }

    assert.deepEqual(await listTrash(fx.trashRoot), [])

    await trashSession(context, UUID_A)
    await new Promise((resolve) => setTimeout(resolve, 10))
    await trashSession(context, UUID_B)

    const entries = await listTrash(fx.trashRoot)
    assert.equal(entries.length, 2)
    assert.deepEqual(entries.map((entry) => entry.id), [UUID_B, UUID_A], 'newest deletion first')
    assert.equal(entries[0].title, 'Second')
    assert.equal(entries[0].daysLeft, 30)
    assert.equal(entries[0].directory, 'C:\\Users\\someone\\project')
    assert.equal(entries[0].expired, false)
  })

  it('skips a broken metadata file and keeps the good ones', async () => {
    const fx = await fixture()
    await fx.addSession(UUID_A)
    await fx.addSession(UUID_B)
    const context = { sessionPersistence: fx.persistence(), trashRoot: fx.trashRoot, dshHome: fx.dshHome }
    await trashSession(context, UUID_A)
    await trashSession(context, UUID_B)
    await fs.writeFile(path.join(fx.trashRootFor(UUID_A), 'meta.json'), '{"id":"../escape"}')

    const entries = await listTrash(fx.trashRoot)
    assert.deepEqual(entries.map((entry) => entry.id), [UUID_B])
  })

  it('returns an empty list for an absent trash root', async () => {
    const fx = await fixture()
    assert.deepEqual(await listTrash(path.join(fx.root, 'never-created')), [])
  })
})

describe('restoreSession', () => {
  it('moves the session back and removes the entry', async () => {
    const fx = await fixture()
    const logPath = await fx.addSession(UUID_A, { title: 'Restore me' })
    const context = { sessionPersistence: fx.persistence(), trashRoot: fx.trashRoot, dshHome: fx.dshHome }
    await trashSession(context, UUID_A)

    const result = await restoreSession({ trashRoot: fx.trashRoot, dshHome: fx.dshHome }, UUID_A)

    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(result.sessionId, UUID_A)
    assert.equal(await exists(logPath), true, 'the log must be back at its original path')
    assert.equal(await fs.readFile(logPath, 'utf8'), 'compressed-session-bytes')
    assert.equal(await exists(path.join(fx.sessionDir(UUID_A), 'session.v4.meta.json')), true)
    assert.equal(await exists(fx.trashRootFor(UUID_A)), false, 'the entry and its meta.json must be gone')
    assert.equal(await exists(projectionCachePathFor(UUID_A, fx.dshHome)), true,
      'the projection cache must be restored too')
    assert.deepEqual(await listTrash(fx.trashRoot), [])
  })

  it('refuses to overwrite an existing target directory', async () => {
    const fx = await fixture()
    await fx.addSession(UUID_A)
    const context = { sessionPersistence: fx.persistence(), trashRoot: fx.trashRoot, dshHome: fx.dshHome }
    await trashSession(context, UUID_A)

    // Recreate the original session directory with unrelated content.
    await fs.mkdir(fx.sessionDir(UUID_A), { recursive: true })
    await fs.writeFile(path.join(fx.sessionDir(UUID_A), 'session.v4.jsonl.zstd'), 'other-session')

    const result = await restoreSession({ trashRoot: fx.trashRoot, dshHome: fx.dshHome }, UUID_A)

    assert.equal(result.ok, false)
    assert.equal(result.code, 'target-exists')
    assert.equal(await fs.readFile(path.join(fx.sessionDir(UUID_A), 'session.v4.jsonl.zstd'), 'utf8'), 'other-session',
      'the existing file must not be overwritten')
    assert.equal(await exists(path.join(fx.trashRootFor(UUID_A), 'session', 'session.v4.jsonl.zstd')), true,
      'the trashed copy must stay in the trash')
  })

  it('rejects unsafe and unknown ids', async () => {
    const fx = await fixture()
    for (const id of ['../x', 'a/b', '', '..']) {
      const result = await restoreSession({ trashRoot: fx.trashRoot, dshHome: fx.dshHome }, id)
      assert.equal(result.ok, false)
      assert.equal(result.code, 'invalid-id')
    }
    const missing = await restoreSession({ trashRoot: fx.trashRoot, dshHome: fx.dshHome }, UUID_A)
    assert.equal(missing.ok, false)
    assert.equal(missing.code, 'not-found')
  })
})

describe('purgeEntry', () => {
  it('removes one entry for good', async () => {
    const fx = await fixture()
    await fx.addSession(UUID_A)
    await trashSession({
      sessionPersistence: fx.persistence(), trashRoot: fx.trashRoot, dshHome: fx.dshHome,
    }, UUID_A)
    assert.equal(await exists(fx.trashRootFor(UUID_A)), true)

    const result = await purgeEntry(fx.trashRoot, UUID_A)

    assert.equal(result.ok, true)
    assert.equal(await exists(fx.trashRootFor(UUID_A)), false)
  })

  it('refuses an unsafe id', async () => {
    const fx = await fixture()
    await fs.mkdir(fx.trashRoot, { recursive: true })
    for (const id of ['../x', 'a/b', '']) {
      const result = await purgeEntry(fx.trashRoot, id)
      assert.equal(result.ok, false)
      assert.equal(result.code, 'invalid-id')
    }
  })
})

describe('sweepExpired', () => {
  it('purges expired entries only', async () => {
    const fx = await fixture()
    await fx.addSession(UUID_A)
    await fx.addSession(UUID_B)
    const context = { sessionPersistence: fx.persistence(), trashRoot: fx.trashRoot, dshHome: fx.dshHome }
    await trashSession(context, UUID_A)
    await trashSession(context, UUID_B)

    // Age the first entry past its retention window.
    const aged = await fx.metaOf(UUID_A)
    const past = new Date(Date.now() - 31 * DAY_MS).toISOString()
    aged.deletedAt = past
    aged.expiresAt = new Date(Date.now() - DAY_MS).toISOString()
    await fx.writeMeta(UUID_A, aged)

    const report = await sweepExpired(fx.trashRoot)

    assert.equal(report.purged, 1)
    assert.deepEqual(report.ids, [UUID_A])
    assert.equal(report.skipped, 0)
    assert.equal(await exists(fx.trashRootFor(UUID_A)), false, 'the expired entry must be gone')
    assert.equal(await exists(fx.trashRootFor(UUID_B)), true, 'the live entry must survive')

    const survivors = await listTrash(fx.trashRoot)
    assert.deepEqual(survivors.map((entry) => entry.id), [UUID_B])
  })

  it('skips entries with broken metadata instead of guessing', async () => {
    const fx = await fixture()
    await fx.addSession(UUID_A)
    await fx.addSession(UUID_B)
    const context = { sessionPersistence: fx.persistence(), trashRoot: fx.trashRoot, dshHome: fx.dshHome }
    await trashSession(context, UUID_A)
    await trashSession(context, UUID_B)
    await fs.writeFile(path.join(fx.trashRootFor(UUID_A), 'meta.json'), 'not json')
    const aged = await fx.metaOf(UUID_B)
    aged.expiresAt = new Date(Date.now() - DAY_MS).toISOString()
    await fx.writeMeta(UUID_B, aged)

    const report = await sweepExpired(fx.trashRoot)

    assert.equal(report.purged, 1)
    assert.deepEqual(report.ids, [UUID_B])
    assert.equal(report.skipped, 1)
    assert.equal(await exists(fx.trashRootFor(UUID_A)), true, 'unreadable metadata is never deleted')
  })

  it('reports nothing for an absent trash root', async () => {
    const fx = await fixture()
    assert.deepEqual(await sweepExpired(path.join(fx.root, 'nope')), {
      purged: 0, ids: [], skipped: 0, failures: [],
    })
  })
})

describe('batch helpers', () => {
  it('scans the session store once for a whole batch', async () => {
    const fx = await fixture()
    await fx.addSession(UUID_A, { cwd: 'C:\\repo' })
    await fx.addSession(UUID_B, { cwd: 'C:\\repo' })
    await fx.addSession(UUID_C, { cwd: 'C:\\repo' })
    const persistence = fx.persistence()
    let scans = 0
    const counting = {
      ...persistence,
      async list() {
        scans += 1
        return persistence.list()
      },
    }
    const report = await trashMany({
      sessionPersistence: counting,
      agents: { get: (id) => ({ id, status: 'idle' }) },
      trashRoot: fx.trashRoot,
      dshHome: fx.dshHome,
    }, [UUID_A, UUID_B, UUID_C])

    assert.equal(report.trashed, 3, JSON.stringify(report))
    assert.equal(scans, 1, 'a batch must not rescan per session')
  })

  it('groups stored sessions by workspace and flags running ones', async () => {
    const fx = await fixture()
    await fx.addSession(UUID_A, { title: '空闲', cwd: 'C:\\repo' })
    await fx.addSession(UUID_B, { title: '在跑', cwd: 'C:\\repo' })
    const report = await listWorkspaceSessions({
      sessionPersistence: fx.persistence(),
      workspaceRegistry: { list: () => [{ path: 'C:\\repo', title: 'repo', sessionIds: [UUID_A, UUID_B] }] },
      agents: { get: (id) => ({ id, status: id === UUID_B ? 'running' : 'idle' }) },
      dshHome: fx.dshHome,
    })
    assert.equal(report.ok, true, JSON.stringify(report))
    const [workspace] = report.workspaces
    assert.equal(workspace.path, 'C:\\repo')
    const byId = new Map(workspace.sessions.map((session) => [session.id, session]))
    assert.equal(byId.get(UUID_A).running, false)
    assert.equal(byId.get(UUID_B).running, true)
    assert.equal(byId.get(UUID_A).title, '空闲')
  })

  it('trashes the deletable ids and reports the refused ones', async () => {
    const fx = await fixture()
    await fx.addSession(UUID_A, { cwd: 'C:\\repo' })
    await fx.addSession(UUID_B, { cwd: 'C:\\repo' })
    const registry = {
      list: () => [{
        path: 'C:\\repo',
        sessionIds: [UUID_A, UUID_B],
        async detachSession(id) { this.sessionIds = this.sessionIds.filter((x) => x !== id) },
      }],
    }
    const report = await trashMany({
      sessionPersistence: fx.persistence(),
      agents: { get: (id) => ({ id, status: id === UUID_B ? 'running' : 'idle' }) },
      workspaceRegistry: registry,
      trashRoot: fx.trashRoot,
      dshHome: fx.dshHome,
    }, [UUID_A, UUID_B])

    assert.equal(report.ok, true, JSON.stringify(report))
    assert.equal(report.trashed, 1)
    assert.equal(report.failed, 1)
    const refused = report.results.find((entry) => entry.id === UUID_B)
    assert.equal(refused.code, 'running')
    assert.equal((await listTrash(fx.trashRoot)).length, 1)
  })
})

describe('host plugin wiring', () => {
  it('exports the Cordis plugin shape', () => {
    assert.equal(plugin.name, 'dsh-doc-delete')
    assert.deepEqual(plugin.inject, ['sessionPersistence', 'connection'])
    assert.equal(typeof plugin.apply, 'function')
    assert.equal(plugin.ROUTE_PATH, '/api/session-trash')
    assert.equal(typeof plugin.TrashService, 'function')
  })

  it('drives the same operations through TrashService', async () => {
    const fx = await fixture()
    await fx.addSession(UUID_A, { title: 'Service round trip' })
    const service = new plugin.TrashService({
      sessionPersistence: fx.persistence(),
      trashRoot: fx.trashRoot,
      dshHome: fx.dshHome,
      retentionDays: 30,
    })
    service.attachSessions(undefined)

    const before = await service.list()
    assert.deepEqual(before, [])

    const trashed = await service.trash(UUID_A)
    assert.equal(trashed.ok, true, JSON.stringify(trashed))
    assert.equal(trashed.entry.title, 'Service round trip')

    const entries = await service.list()
    assert.equal(entries.length, 1)
    assert.equal(entries[0].id, UUID_A)
    assert.equal(entries[0].daysLeft, 30)

    const purged = await service.purge(UUID_A)
    assert.equal(purged.ok, true)
    assert.deepEqual(await service.list(), [])

    const swept = await service.sweep()
    assert.equal(swept.purged, 0)
    assert.deepEqual(service.describe(), { trashRoot: fx.trashRoot, retentionDays: 30 })
  })

  it('keeps an idle session deletable through the service', async () => {    const fx = await fixture()
    await fx.addSession(UUID_A)
    const service = new plugin.TrashService({
      sessionPersistence: fx.persistence(),
      trashRoot: fx.trashRoot,
      dshHome: fx.dshHome,
      retentionDays: 30,
    })
    service.attachSessions(fx.live([UUID_A]))
    service.attachAgents(fx.agent('idle'))
    const idle = await service.trash(UUID_A)
    assert.equal(idle.ok, true, JSON.stringify(idle))
  })

  it('refuses a running session through the service', async () => {
    const fx = await fixture()
    await fx.addSession(UUID_A)
    const service = new plugin.TrashService({
      sessionPersistence: fx.persistence(),
      trashRoot: fx.trashRoot,
      dshHome: fx.dshHome,
      retentionDays: 30,
    })
    service.attachAgents(fx.agent('running'))
    const result = await service.trash(UUID_A)
    assert.equal(result.ok, false)
    assert.equal(result.code, 'running')
  })
})
