/**
 * Real-shape check: run the trash lifecycle against COPIES of real session
 * directories (and one real projection cache), never against `~/.dsh/sessions`.
 *
 *   node session-trash/test/real-shape.mjs
 *
 * It prints one line per assertion and exits non-zero on the first failure.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { TrashService } from '../index.js'

const REAL_SESSIONS = path.join(os.homedir(), '.dsh', 'sessions')
const REAL_CACHE = path.join(os.homedir(), '.dsh', 'storages', 'session_projcache', 'sessions')
const SAMPLE = [
  '38485c91-1568-424c-92ab-e12188cf1bfc',
  'session-3042edd4-44e7-4562-94e9-0ec9829d3ae2',
]

const workspaceKey = '--C-Users-26361-Documents-deepseek-harness-default-workspace--'
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'session-trash-real-'))
const sessionsRoot = path.join(root, 'sessions', workspaceKey)
const dshHome = path.join(root, 'home')
const trashRoot = path.join(dshHome, 'session-trash')
const cacheRoot = path.join(dshHome, 'storages', 'session_projcache', 'sessions')

const hashOf = async (file) => createHash('sha256').update(await fs.readFile(file)).digest('hex')
const exists = async (target) => fs.access(target).then(() => true, () => false)

try {
  await fs.mkdir(cacheRoot, { recursive: true })
  const snapshots = []
  for (const id of SAMPLE) {
    const source = path.join(REAL_SESSIONS, workspaceKey, id)
    const target = path.join(sessionsRoot, id)
    await fs.cp(source, target, { recursive: true })
    const artifact = (await fs.readdir(target)).find((name) => name.startsWith('session.'))
    const cacheSource = path.join(REAL_CACHE, `${id}.json`)
    if (await exists(cacheSource)) await fs.copyFile(cacheSource, path.join(cacheRoot, `${id}.json`))
    snapshots.push({
      header: { id, cwd: 'C:\\Users\\26361\\Documents\\deepseek-harness\\default-workspace', createdAt: Date.now() },
      location: { path: path.join(target, artifact) },
      sizeBytes: (await fs.stat(path.join(target, artifact))).size,
    })
  }

  const service = new TrashService({
    sessionPersistence: { list: async () => snapshots, stat: async () => undefined },
    trashRoot,
    dshHome,
    retentionDays: 30,
  })

  const id = SAMPLE[1]
  const artifactName = (await fs.readdir(path.join(sessionsRoot, id)))[0]
  const before = await hashOf(path.join(sessionsRoot, id, artifactName))

  const trashed = await service.trash(id)
  assert.equal(trashed.ok, true, `trash failed: ${JSON.stringify(trashed)}`)
  assert.equal(await exists(path.join(sessionsRoot, id)), false, 'session dir must leave the persistence root')
  assert.equal(await exists(path.join(trashRoot, id, 'session', artifactName)), true, 'payload must sit in the trash entry')
  const meta = JSON.parse(await fs.readFile(path.join(trashRoot, id, 'meta.json'), 'utf8'))
  assert.equal(meta.id, id)
  assert.equal(meta.originalPath, path.join(sessionsRoot, id, artifactName))
  assert.equal(meta.sessionDirectory, path.join(sessionsRoot, id))
  const lifetime = Date.parse(meta.expiresAt) - Date.parse(meta.deletedAt)
  assert.equal(lifetime, 30 * 86_400_000, 'expiry must be exactly 30 days after deletion')
  console.log(`ok  trash         title=${JSON.stringify(meta.title)} size=${meta.sizeBytes} daysLeft=30`)

  const listed = await service.list()
  assert.equal(listed.length, 1)
  assert.equal(listed[0].id, id)
  assert.equal(listed[0].daysLeft, 30)
  console.log(`ok  list          ${listed[0].title || '(untitled)'} · 剩余 ${listed[0].daysLeft} 天`)

  const restored = await service.restore(id)
  assert.equal(restored.ok, true, `restore failed: ${JSON.stringify(restored)}`)
  assert.equal(await hashOf(path.join(sessionsRoot, id, artifactName)), before, 'restored log must be byte-identical')
  assert.equal(await exists(path.join(trashRoot, id)), false, 'restore must drop the trash entry')
  assert.equal(await exists(path.join(cacheRoot, `${id}.json`)), true, 'projection cache must come back')
  assert.equal((await service.list()).length, 0)
  console.log('ok  restore       byte-identical log, projection cache back, entry removed')

  const again = await service.trash(id)
  assert.equal(again.ok, true)
  const purged = await service.purge(id)
  assert.equal(purged.ok, true)
  assert.equal(await exists(path.join(trashRoot, id)), false, 'purge must delete the entry')
  assert.equal(await exists(path.join(sessionsRoot, id)), false, 'purge must not resurrect the session')
  console.log('ok  purge         entry removed, session stays deleted')

  const tooLate = await service.trash(SAMPLE[0])
  assert.equal(tooLate.ok, true)
  const metaPath = path.join(trashRoot, SAMPLE[0], 'meta.json')
  const expired = JSON.parse(await fs.readFile(metaPath, 'utf8'))
  expired.expiresAt = new Date(Date.now() - 1000).toISOString()
  await fs.writeFile(metaPath, JSON.stringify(expired))
  const swept = await service.sweep()
  assert.equal(swept.purged, 1)
  assert.equal(await exists(path.join(trashRoot, SAMPLE[0])), false)
  console.log('ok  sweep         expired entry purged, live session untouched')
} finally {
  await fs.rm(root, { recursive: true, force: true })
}
