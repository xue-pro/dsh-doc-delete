/**
 * Unit tests for the pure trash helpers: id validation, entry layout, expiry
 * arithmetic, and metadata I/O.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

import {
  DAY_MS,
  RETENTION_DAYS,
  describeEntry,
  daysLeft,
  entryPaths,
  expectedExpiry,
  isExpired,
  isSafeId,
  isValidMeta,
  readMeta,
  writeMetaAtomic,
} from '../src/trash-core.js'

const created = []

after(async () => {
  for (const directory of created) {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => {})
  }
})

async function tempDir() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'session-trash-core-'))
  created.push(directory)
  return directory
}

/** A metadata document that satisfies {@link isValidMeta}. */
function sampleMeta(overrides = {}) {
  const deletedAt = '2026-01-01T00:00:00.000Z'
  return {
    id: '3f7c1e6a-1b2c-4d5e-8f90-112233445566',
    title: 'Recycle bin design',
    directory: 'C:\\Users\\someone\\work',
    originalPath: 'C:\\store\\ws\\3f7c1e6a-1b2c-4d5e-8f90-112233445566\\session.v4.jsonl.zstd',
    deletedAt,
    expiresAt: expectedExpiry(deletedAt),
    sizeBytes: 4096,
    formatVersion: 4,
    ...overrides,
  }
}

describe('RETENTION_DAYS', () => {
  it('defaults to 30 days', () => {
    assert.equal(RETENTION_DAYS, 30)
  })
})

describe('isSafeId', () => {
  it('accepts uuid-shaped ids and conservative alphanumerics', () => {
    assert.equal(isSafeId('3f7c1e6a-1b2c-4d5e-8f90-112233445566'), true)
    assert.equal(isSafeId('abc_DEF-123'), true)
    assert.equal(isSafeId('a'.repeat(128)), true)
  })

  it('rejects traversal, separators, empty strings, and long ids', () => {
    for (const id of ['../x', 'a/b', 'a\\b', '', '../../etc/passwd', '.', '..', 'a b', 'a.b', 'a'.repeat(129)]) {
      assert.equal(isSafeId(id), false, `expected ${JSON.stringify(id)} to be rejected`)
    }
  })

  it('rejects non-strings', () => {
    for (const id of [undefined, null, 42, {}, ['a']]) {
      assert.equal(isSafeId(id), false)
    }
  })
})

describe('entryPaths', () => {
  it('derives the four paths from the root and the id', () => {
    const paths = entryPaths(path.join('C:', 'trash'), 'abc-123')
    assert.deepEqual(paths, {
      entryDir: path.join('C:', 'trash', 'abc-123'),
      metaPath: path.join('C:', 'trash', 'abc-123', 'meta.json'),
      payloadDir: path.join('C:', 'trash', 'abc-123', 'session'),
      projectionCachePath: path.join('C:', 'trash', 'abc-123', 'projcache.json'),
    })
  })

  it('refuses an unsafe id instead of building a path', () => {
    assert.throws(() => entryPaths('trash', '../x'), TypeError)
    assert.throws(() => entryPaths('', 'abc'), TypeError)
  })
})

describe('expectedExpiry', () => {
  it('is exactly 30 days after the deletion instant', () => {
    const deletedAt = '2026-03-01T12:00:00.000Z'
    const expiresAt = expectedExpiry(deletedAt)
    assert.equal(Date.parse(expiresAt) - Date.parse(deletedAt), 30 * DAY_MS)
    assert.equal(expiresAt, '2026-03-31T12:00:00.000Z')
  })

  it('honours a retention override', () => {
    const deletedAt = '2026-03-01T00:00:00.000Z'
    assert.equal(expectedExpiry(deletedAt, 7), '2026-03-08T00:00:00.000Z')
  })

  it('rejects an unparseable deletion instant', () => {
    assert.throws(() => expectedExpiry('not-a-date'), TypeError)
  })
})

describe('isExpired / daysLeft', () => {
  const now = Date.parse('2026-01-15T00:00:00.000Z')

  it('reports a fresh entry as unexpired with 30 days left', () => {
    const meta = sampleMeta({ deletedAt: new Date(now).toISOString(), expiresAt: expectedExpiry(now) })
    assert.equal(isExpired(meta, now), false)
    assert.equal(daysLeft(meta, now), 30)
  })

  it('rounds partial days up', () => {
    const meta = sampleMeta({ expiresAt: new Date(now + 60 * 60 * 1000).toISOString() })
    assert.equal(daysLeft(meta, now), 1)
  })

  it('is expired at the exact boundary and reports zero days left', () => {
    const meta = sampleMeta({ expiresAt: new Date(now).toISOString() })
    assert.equal(isExpired(meta, now), true)
    assert.equal(daysLeft(meta, now), 0)
  })

  it('never reports negative days for a long-expired entry', () => {
    const meta = sampleMeta({ expiresAt: new Date(now - 90 * DAY_MS).toISOString() })
    assert.equal(daysLeft(meta, now), 0)
    assert.equal(isExpired(meta, now), true)
  })

  it('treats an unreadable expiry as never expired', () => {
    assert.equal(isExpired({ expiresAt: 'garbage' }, now), false)
    assert.equal(daysLeft({ expiresAt: 'garbage' }, now), 0)
    assert.equal(isExpired(null, now), false)
  })
})

describe('metadata I/O', () => {
  it('round-trips through an atomic write', async () => {
    const directory = await tempDir()
    const metaPath = path.join(directory, 'abc', 'meta.json')
    const meta = sampleMeta({ id: 'abc' })
    await writeMetaAtomic(metaPath, meta)
    assert.deepEqual(await readMeta(metaPath), meta)
    const siblings = await fs.readdir(path.dirname(metaPath))
    assert.deepEqual(siblings, ['meta.json'], 'the temporary file must not survive')
  })

  it('rejects a document that is not metadata', async () => {
    const directory = await tempDir()
    const metaPath = path.join(directory, 'meta.json')
    await fs.writeFile(metaPath, JSON.stringify({ id: '../x' }))
    await assert.rejects(() => readMeta(metaPath))
    assert.equal(isValidMeta({ id: '../x' }), false)
    assert.equal(isValidMeta(sampleMeta()), true)
  })

  it('reports a missing metadata file', async () => {
    const directory = await tempDir()
    await assert.rejects(() => readMeta(path.join(directory, 'missing.json')), { code: 'ENOENT' })
  })
})

describe('describeEntry', () => {
  it('projects only display fields and derives the countdown', () => {
    const now = Date.parse('2026-01-02T00:00:00.000Z')
    const meta = sampleMeta()
    const entry = describeEntry(meta, now)
    assert.deepEqual(entry, {
      id: meta.id,
      title: 'Recycle bin design',
      directory: 'C:\\Users\\someone\\work',
      originalPath: meta.originalPath,
      deletedAt: meta.deletedAt,
      expiresAt: meta.expiresAt,
      sizeBytes: 4096,
      formatVersion: 4,
      daysLeft: 29,
      expired: false,
    })
  })

  it('fills defaults for optional metadata fields', () => {
    const meta = sampleMeta({ title: undefined, directory: undefined, sizeBytes: undefined })
    const entry = describeEntry(meta, Date.parse(meta.deletedAt))
    assert.equal(entry.title, '')
    assert.equal(entry.directory, '')
    assert.equal(entry.sizeBytes, 0)
    assert.equal(entry.daysLeft, 30)
  })
})
