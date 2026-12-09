/**
 * Pure helpers for the session trash: id validation, entry layout, meta I/O, and
 * expiry arithmetic.
 *
 * This module is deliberately free of Cordis imports and of ambient
 * configuration reads (`process.env`): every value it needs arrives as an
 * argument, so the whole file is testable without a running Host.
 */

import fs from 'node:fs/promises'
import path from 'node:path'

/** Default retention window for a trashed session, in days. */
export const RETENTION_DAYS = 30

/** One day in milliseconds. */
export const DAY_MS = 86_400_000

/** Trash entry metadata file name, inside `<trashRoot>/<id>/`. */
export const META_FILE = 'meta.json'

/** Directory name of the moved session directory, inside `<trashRoot>/<id>/`. */
export const PAYLOAD_DIR = 'session'

/** File name of the moved projection cache, inside `<trashRoot>/<id>/`. */
export const CACHE_FILE = 'projcache.json'

/**
 * Accepted session id shape. Session ids are UUIDs in practice; the pattern is
 * intentionally narrower than "anything without a separator" so that a crafted
 * id can never address a parent directory, a drive-relative path, or a Windows
 * device name.
 */
export const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

let tmpSequence = 0

/**
 * Whether an id is safe to use as a single path segment.
 * @param {unknown} id - candidate session id.
 * @returns {boolean} `true` for `[A-Za-z0-9_-]{1,128}` only.
 */
export function isSafeId(id) {
  return typeof id === 'string' && SAFE_ID_PATTERN.test(id)
}

/**
 * Absolute-or-relative layout of one trash entry.
 * @param {string} trashRoot - trash root directory.
 * @param {string} id - safe session id.
 * @returns {{ entryDir: string, metaPath: string, payloadDir: string, projectionCachePath: string }}
 *   the four paths derived from the root and the id.
 * @throws {TypeError} when the root is empty or the id is unsafe.
 */
export function entryPaths(trashRoot, id) {
  if (typeof trashRoot !== 'string' || trashRoot === '') {
    throw new TypeError('trashRoot must be a non-empty string')
  }
  if (!isSafeId(id)) {
    throw new TypeError(`unsafe session id: ${JSON.stringify(id)}`)
  }
  const entryDir = path.join(trashRoot, id)
  return {
    entryDir,
    metaPath: path.join(entryDir, META_FILE),
    payloadDir: path.join(entryDir, PAYLOAD_DIR),
    projectionCachePath: path.join(entryDir, CACHE_FILE),
  }
}

/**
 * Coerce a time value into epoch milliseconds.
 * @param {unknown} value - number, Date, or parseable date string.
 * @returns {number} epoch milliseconds, or `NaN` when unparseable.
 */
export function toMillis(value) {
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'number') return Number.isFinite(value) ? value : Number.NaN
  if (typeof value === 'string' && value !== '') return Date.parse(value)
  return Number.NaN
}

/**
 * Retention window clamped to a usable positive number of days.
 * @param {unknown} retentionDays - candidate override.
 * @returns {number} the effective retention in days.
 */
export function normalizeRetentionDays(retentionDays) {
  const value = Number(retentionDays)
  if (!Number.isFinite(value) || value <= 0) return RETENTION_DAYS
  return value
}

/**
 * Expiry stamp for a deletion time.
 * @param {string | number | Date} deletedAt - deletion instant.
 * @param {number} [retentionDays] - retention window, defaults to {@link RETENTION_DAYS}.
 * @returns {string} ISO-8601 expiry instant.
 * @throws {TypeError} when `deletedAt` is unparseable.
 */
export function expectedExpiry(deletedAt, retentionDays = RETENTION_DAYS) {
  const base = toMillis(deletedAt)
  if (!Number.isFinite(base)) {
    throw new TypeError(`deletedAt is not a valid time: ${JSON.stringify(deletedAt)}`)
  }
  return new Date(base + normalizeRetentionDays(retentionDays) * DAY_MS).toISOString()
}

/**
 * Whether a stored entry must be swept. An entry with an unreadable expiry is
 * never treated as expired: the sweep deletes data, so it only acts on proof.
 * @param {{ expiresAt?: unknown } | null | undefined} meta - entry metadata.
 * @param {string | number | Date} [now] - reference instant.
 * @returns {boolean} `true` when `expiresAt <= now`.
 */
export function isExpired(meta, now = Date.now()) {
  const expires = toMillis(meta?.expiresAt)
  const reference = toMillis(now)
  if (!Number.isFinite(expires) || !Number.isFinite(reference)) return false
  return expires <= reference
}

/**
 * Whole days remaining before expiry, rounded up and never negative.
 * @param {{ expiresAt?: unknown } | null | undefined} meta - entry metadata.
 * @param {string | number | Date} [now] - reference instant.
 * @returns {number} `0` when already expired or the expiry is unreadable.
 */
export function daysLeft(meta, now = Date.now()) {
  const expires = toMillis(meta?.expiresAt)
  const reference = toMillis(now)
  if (!Number.isFinite(expires) || !Number.isFinite(reference)) return 0
  const remaining = expires - reference
  if (remaining <= 0) return 0
  return Math.ceil(remaining / DAY_MS)
}

/**
 * Structural check for a `meta.json` document worth trusting.
 * @param {unknown} meta - parsed candidate.
 * @returns {boolean} `true` when the document can drive list/restore/sweep.
 */
export function isValidMeta(meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return false
  if (!isSafeId(meta.id)) return false
  if (typeof meta.originalPath !== 'string' || meta.originalPath === '') return false
  if (!Number.isFinite(toMillis(meta.deletedAt))) return false
  if (!Number.isFinite(toMillis(meta.expiresAt))) return false
  return true
}

/**
 * Read and validate one entry's metadata.
 * @param {string} metaPath - absolute path of `meta.json`.
 * @returns {Promise<object>} the validated metadata document.
 * @throws when the file is missing, unreadable, not JSON, or structurally invalid.
 */
export async function readMeta(metaPath) {
  const text = await fs.readFile(metaPath, 'utf8')
  const meta = JSON.parse(text)
  if (!isValidMeta(meta)) {
    throw new Error(`${metaPath}: not a session-trash metadata document`)
  }
  return meta
}

/**
 * Write metadata through a temporary file plus rename, so a crash never leaves a
 * half-written `meta.json` behind.
 * @param {string} metaPath - absolute path of `meta.json`.
 * @param {object} meta - metadata document.
 * @returns {Promise<string>} `metaPath`.
 */
export async function writeMetaAtomic(metaPath, meta) {
  const directory = path.dirname(metaPath)
  await fs.mkdir(directory, { recursive: true })
  const suffix = `${Date.now().toString(36)}-${(++tmpSequence).toString(36)}`
  const tmpPath = `${metaPath}.${suffix}.tmp`
  const text = `${JSON.stringify(meta, null, 2)}\n`
  const handle = await fs.open(tmpPath, 'w')
  try {
    await handle.writeFile(text, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  await fs.rename(tmpPath, metaPath)
  return metaPath
}

/**
 * Client-facing projection of one entry. Only display fields leave the Host.
 * @param {object} meta - validated metadata document.
 * @param {string | number | Date} [now] - reference instant for `daysLeft`.
 * @returns {object} the display object returned by the `list` action.
 */
export function describeEntry(meta, now = Date.now()) {
  return {
    id: meta.id,
    title: typeof meta.title === 'string' ? meta.title : '',
    directory: typeof meta.directory === 'string' ? meta.directory : '',
    originalPath: meta.originalPath,
    deletedAt: meta.deletedAt,
    expiresAt: meta.expiresAt,
    sizeBytes: Number.isFinite(meta.sizeBytes) ? meta.sizeBytes : 0,
    formatVersion: Number.isFinite(meta.formatVersion) ? meta.formatVersion : null,
    daysLeft: daysLeft(meta, now),
    expired: isExpired(meta, now),
  }
}
