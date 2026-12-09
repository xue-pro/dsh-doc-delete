/**
 * Session trash — Host half.
 *
 * Registers one authenticated route, `POST /api/session-trash`, that lists,
 * moves into the trash, restores, purges, and sweeps stored sessions. The
 * official persistence package documents that it exposes no delete API, so the
 * only supported way to make a session disappear from the session list without
 * destroying it is to move its directory out of the persistence root; that is
 * exactly what this plugin does, and the move is reversible until the
 * retention window elapses.
 *
 * Every response is HTTP 200 with a JSON body; failures travel as
 * `{ ok: false, code, message }`.
 */

import os from 'node:os'
import path from 'node:path'

import { RETENTION_DAYS } from './src/trash-core.js'
import {
  listTrash,
  listWorkspaceSessions,
  purgeEntry,
  repairCatalog,
  restoreSession,
  sweepExpired,
  trashMany as trashManySessions,
  trashSession,
} from './src/trash.js'

/** Plugin name registered with the Loader. */
export const name = 'dsh-doc-delete'

/** Services the plugin cannot work without; `sessions` is attached optionally. */
export const inject = ['sessionPersistence', 'connection']

/** The single route this plugin owns. */
export const ROUTE_PATH = '/api/session-trash'

/** Default sweep period: one hour. */
const DEFAULT_SWEEP_INTERVAL_MS = 3_600_000

/** Delay before the first sweep after activation, so startup is not contended. */
const DEFAULT_SWEEP_DELAY_MS = 10_000

/** Message text of an unknown thrown value. */
function messageOf(error) {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : JSON.stringify(error)
}

/**
 * Read a positive integer from a string, falling back on anything unusable.
 * @param {string | undefined} raw - raw environment value.
 * @param {number} fallback - value used when the input is not a positive number.
 * @returns {number} the parsed value or the fallback.
 */
function positiveFrom(raw, fallback) {
  if (typeof raw !== 'string' || raw.trim() === '') return fallback
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? value : fallback
}

/**
 * Resolve the DSH home directory used for the projection cache default path.
 * @returns {string} absolute DSH home.
 */
function dshHomePath() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  return path.join(os.homedir(), '.dsh')
}

/**
 * Resolve runtime policy from the environment.
 * @returns {{ trashRoot: string, dshHome: string, retentionDays: number, sweepIntervalMs: number, sweepDelayMs: number }}
 *   resolved options.
 */
function readOptions() {
  const dshHome = dshHomePath()
  const rootFromEnv = process.env.DSH_DOC_DELETE_ROOT ?? process.env.SESSION_TRASH_ROOT
  const trashRoot = typeof rootFromEnv === 'string' && rootFromEnv.trim() !== ''
    ? rootFromEnv.trim()
    : path.join(dshHome, 'session-trash')
  return {
    trashRoot,
    dshHome,
    retentionDays: positiveFrom(process.env.DSH_DOC_DELETE_RETENTION_DAYS ?? process.env.SESSION_TRASH_RETENTION_DAYS, RETENTION_DAYS),
    sweepIntervalMs: positiveFrom(process.env.DSH_DOC_DELETE_SWEEP_MS ?? process.env.SESSION_TRASH_SWEEP_MS, DEFAULT_SWEEP_INTERVAL_MS),
    sweepDelayMs: DEFAULT_SWEEP_DELAY_MS,
  }
}

/** JSON response helper: the route always answers 200 with a JSON body. */
function jsonResponse(payload) {
  return Response.json(payload, { status: 200 })
}

/** Structured failure payload. */
function failure(code, message) {
  return { ok: false, code, message }
}

/**
 * The trash facade handed to `ctx.sessionTrash`.
 */
export class TrashService {
  /**
   * @param {object} options - resolved options plus the persistence service.
   * @param {object} options.sessionPersistence - `ctx.sessionPersistence`.
   * @param {string} options.trashRoot - trash root directory.
   * @param {string} options.dshHome - DSH home directory.
   * @param {number} options.retentionDays - retention window in days.
   */
  constructor({ sessionPersistence, trashRoot, dshHome, retentionDays }) {
    this.sessionPersistence = sessionPersistence
    this.trashRoot = trashRoot
    this.dshHome = dshHome
    this.retentionDays = retentionDays
    /** Optional live-session service; absent means "no active session information". */
    this.sessions = undefined
    /** Optional agent registry; its `status` is the only "running" authority. */
    this.agents = undefined
    /** @internal exposed for diagnostics only. */
    this.routePath = ROUTE_PATH
    /** @internal last catalog reconcile, so opening the panel cannot rescan in a loop. */
    this.lastRepairAt = 0
  }

  /**
   * Attach the optional live-session service.
   * @param {object | undefined} sessions - `ctx.sessions`, when the Host provides it.
   * @returns {void}
   */
  attachSessions(sessions) {
    this.sessions = sessions
  }

  /**
   * Attach the optional agent registry. An open but idle Session must stay
   * deletable, so only `status === 'running'` blocks a delete.
   * @param {object | undefined} agents - `ctx.agents`, when the Host provides it.
   * @returns {void}
   */
  attachAgents(agents) {
    this.agents = agents
  }

  /**
   * Attach the optional workspace registry. The sidebar reads the workspace
   * catalog's own `sessionIds`, so delete and restore keep that catalog in sync.
   * @param {object | undefined} workspaceRegistry - `ctx.workspaceRegistry`.
   * @returns {void}
   */
  attachWorkspaceRegistry(workspaceRegistry) {
    this.workspaceRegistry = workspaceRegistry
  }

  /** @returns {{ trashRoot: string, retentionDays: number }} non-secret policy summary. */
  describe() {
    return { trashRoot: this.trashRoot, retentionDays: this.retentionDays }
  }

  /**
   * List trash entries, newest deletion first.
   * @param {string | number | Date} [now] - reference instant.
   * @returns {Promise<object[]>} display entries.
   */
  list(now = Date.now()) {
    return listTrash(this.trashRoot, now)
  }

  /**
   * Move a stored session into the trash.
   * @param {string} sessionId - session id.
   * @returns {Promise<object>} structured result.
   */
  trash(sessionId) {
    return trashSession({
      sessionPersistence: this.sessionPersistence,
      sessions: this.sessions,
      agents: this.agents,
      workspaceRegistry: this.workspaceRegistry,
      trashRoot: this.trashRoot,
      retentionDays: this.retentionDays,
      dshHome: this.dshHome,
    }, sessionId)
  }

  /**
   * Move a trashed session back to its original path.
   * @param {string} id - session id.
   * @returns {Promise<object>} structured result.
   */
  restore(id) {
    return restoreSession({
      trashRoot: this.trashRoot,
      sessionPersistence: this.sessionPersistence,
      workspaceRegistry: this.workspaceRegistry,
      dshHome: this.dshHome,
    }, id)
  }

  /**
   * Every stored session grouped by workspace, for the batch-delete tab.
   * @returns {Promise<object>} structured result.
   */
  sessionsByWorkspace() {
    return listWorkspaceSessions({
      sessionPersistence: this.sessionPersistence,
      workspaceRegistry: this.workspaceRegistry,
      agents: this.agents,
      dshHome: this.dshHome,
    })
  }

  /**
   * Move several sessions into the trash.
   * @param {string[]} ids - session ids.
   * @returns {Promise<object>} structured result.
   */
  trashMany(ids) {
    return trashManySessions({
      sessionPersistence: this.sessionPersistence,
      sessions: this.sessions,
      agents: this.agents,
      workspaceRegistry: this.workspaceRegistry,
      trashRoot: this.trashRoot,
      retentionDays: this.retentionDays,
      dshHome: this.dshHome,
    }, ids)
  }

  /**
   * Delete one trash entry for good.
   * @param {string} id - session id.
   * @returns {Promise<object>} structured result.
   */
  purge(id) {
    return purgeEntry(this.trashRoot, id, { workspaceRegistry: this.workspaceRegistry })
  }

  /**
   * Drop catalog rows whose session is neither stored nor trashed.
   * @returns {Promise<object>} structured result.
   */
  /**
   * Reconcile the workspace catalogs against stored sessions.
   * @param {object} [options] - `{ throttle }`.
   * @param {boolean} [options.throttle] - skip when the last pass is younger than
   *   15 seconds, which is what the panel-open path asks for.
   * @returns {Promise<object>} structured result; a skipped pass reports no work.
   */
  repair(options = {}) {
    if (options.throttle === true) {
      const now = Date.now()
      if (now - this.lastRepairAt < 15000) {
        return Promise.resolve({ ok: true, detached: [], kept: 0, failures: [], skipped: true })
      }
      this.lastRepairAt = now
    }
    return repairCatalog({
      sessionPersistence: this.sessionPersistence,
      workspaceRegistry: this.workspaceRegistry,
      trashRoot: this.trashRoot,
      recordedOnly: true,
    })
  }

  /**
   * Purge every entry past its retention window.
   * @param {string | number | Date} [now] - reference instant.
   * @returns {Promise<object>} purge report.
   */
  sweep(now = Date.now()) {
    return sweepExpired(this.trashRoot, { now, workspaceRegistry: this.workspaceRegistry })
  }
}

/**
 * Parse the request body as a JSON object.
 * @param {Request} request - buffered Fetch request.
 * @returns {Promise<object>} the parsed object.
 * @throws when the body is not a JSON object.
 */
async function readJsonBody(request) {
  const text = await request.text()
  const parsed = JSON.parse(text)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('request body must be a JSON object')
  }
  return parsed
}

/**
 * Dispatch one `POST /api/session-trash` request.
 * @param {TrashService} service - trash facade.
 * @param {{ logger?: { warn?: Function } }} ctx - host context for diagnostics.
 * @param {Request} request - authenticated Fetch request.
 * @returns {Promise<Response>} always HTTP 200 with a JSON body.
 */
async function handleRequest(service, ctx, request) {
  let body
  try {
    body = await readJsonBody(request)
  } catch (error) {
    return jsonResponse(failure('bad-request', `request body is not a JSON object: ${messageOf(error)}`))
  }

  const action = typeof body.action === 'string' ? body.action : ''
  const id = typeof body.id === 'string' ? body.id : undefined

  try {
    switch (action) {
      case 'list': {
        const now = Date.now()
        const entries = await service.list(now)
        // Opening the panel is also the reconcile point: a purged session whose
        // catalog row survived older deletes disappears here, without a second
        // maintenance action in the UI.
        const repair = await service.repair({ throttle: true })
        return jsonResponse({
          ok: true,
          retentionDays: service.retentionDays,
          entries,
          repaired: repair.ok === true ? repair.detached.length : 0,
        })
      }
      case 'trash':
        return jsonResponse(await service.trash(id))
      case 'restore':
        return jsonResponse(await service.restore(id))
      case 'purge':
        return jsonResponse(await service.purge(id))
      case 'sweep':
        return jsonResponse({ ok: true, ...(await service.sweep()) })
      case 'sessions':
        return jsonResponse(await service.sessionsByWorkspace())
      case 'trashMany':
        return jsonResponse(await service.trashMany(Array.isArray(body.ids) ? body.ids : []))
      case 'repair':
        return jsonResponse(await service.repair())
      default:
        return jsonResponse(failure('unknown-action', `unknown action: ${JSON.stringify(action)}`))
    }
  } catch (error) {
    ctx?.logger?.warn?.(`dsh-doc-delete: action ${action} failed: ${messageOf(error)}`)
    return jsonResponse(failure('internal-error', messageOf(error)))
  }
}

/**
 * Host plugin entry.
 *
 * Assembly uses `ctx.inject` twice: the outer scope waits for the persistence
 * and connection services the route needs, and the inner scope waits for the
 * optional live-session service. A missing `sessions` simply leaves the inner
 * fiber pending forever, which the trash treats as "no active session
 * information" — it never fails the plugin load.
 * @param {object} ctx - Host context.
 * @returns {void}
 */
export function apply(ctx) {
  ctx.inject(['sessionPersistence', 'connection'], (scope) => {
    const options = readOptions()
    const service = new TrashService({
      sessionPersistence: scope.sessionPersistence,
      trashRoot: options.trashRoot,
      dshHome: options.dshHome,
      retentionDays: options.retentionDays,
    })

    // Cordis service registration: `ctx.provide(name, value)` registers the
    // implementation on the current fiber and returns its disposer, which the
    // fiber runs on unload. `ctx.set` only overwrites an existing provision, so
    // the first registration must be `provide`.
    try {
      scope.provide('sessionTrash', service)
    } catch (error) {
      // A second live instance of this plugin already owns the name; the route
      // below still works, so the plugin degrades instead of failing to load.
      scope.logger?.warn?.(`dsh-doc-delete: cannot provide service: ${messageOf(error)}`)
    }

    scope.inject(['sessions'], (inner) => {
      service.attachSessions(inner.sessions)
    })

    // `agents` carries the only authoritative "this Session has a turn in flight"
    // signal. Absent, the trash falls back to "not running", which keeps an open
    // but idle conversation deletable exactly as the user asked.
    scope.inject(['agents'], (inner) => {
      service.attachAgents(inner.agents)
    })

    // The workspace catalog owns the sidebar rows; without this the deleted
    // session keeps a row that can no longer be opened.
    scope.inject(['workspaceRegistry'], (inner) => {
      service.attachWorkspaceRegistry(inner.workspaceRegistry)
    })

    scope.effect(() => scope.connection.fetch.register({
      path: ROUTE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: (request) => handleRequest(service, scope, request),
    }), `dsh-doc-delete: ${ROUTE_PATH}`)

    scope.effect(() => {
      let stopped = false
      const runSweep = () => {
        if (stopped) return
        Promise.resolve()
          .then(() => service.sweep(Date.now()))
          .then((report) => {
            if (report && report.purged > 0) {
              scope.logger?.info?.(`dsh-doc-delete: swept ${report.purged} expired session(s)`)
            }
          })
          .catch((error) => {
            scope.logger?.warn?.(`dsh-doc-delete: sweep failed: ${messageOf(error)}`)
          })
      }
      const first = setTimeout(runSweep, options.sweepDelayMs)
      const periodic = setInterval(runSweep, options.sweepIntervalMs)
      // Timers must not hold the process open by themselves.
      first.unref?.()
      periodic.unref?.()
      return () => {
        stopped = true
        clearTimeout(first)
        clearInterval(periodic)
      }
    }, 'dsh-doc-delete: sweep timer')
  })
}
