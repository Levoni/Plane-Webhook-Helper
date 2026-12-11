import { assertLiteralPath } from './literal-path.js'

export type LogLevel = 'info' | 'debug'

/**
 * The process-wide settings. FR-205: nothing here defines a lane any more — the
 * path, secrets, and destination a lane forwards to come from the lane store, so
 * a deployment with no lanes configured is still a valid deployment.
 */
export interface HandlerConfig {
  port: number
  host: string
  healthPath: string
  /** FR-201: the administration screen, served by the same listener. */
  adminPath: string
  /** FR-202: the JSON document the handler owns. Must be on a volume. */
  laneStorePath: string
  forwardTimeoutMs: number
  maxBodyBytes: number
  failureThreshold: number
  logLevel: LogLevel
  logBodies: boolean
  userAgent: string
  quietWindowMs: number
  dedupTtlMs: number
  guardMaxEntries: number
  suppressedAccountIds: string[]
  /** FR-234: deployment-wide, no longer a per-lane field. */
  starveAfter: number
  catalogRefreshMs: number
  catalogTimeoutMs: number
  /** Spec §16: null means the catalog is off — the service still forwards. */
  planeApiUrl: string | null
  planeApiToken: string | null
  planeWorkspaceSlug: string | null
  planeProjectIds: string[]
}

/**
 * What one lane forwards and guards with: the process-wide bounds plus that
 * lane's destination and secrets. `configFor` in src/lanes.ts is the only way to
 * build one, which is what keeps a lane's secrets out of process-wide state.
 */
export interface LaneConfig extends HandlerConfig {
  openHandsUrl: string
  planeSecret: string
  openHandsSecret: string
}

/** The startup summary. Never a secret, never a token (FR-228). */
export interface SafeConfig {
  port: number
  host: string
  healthPath: string
  adminPath: string
  laneStorePath: string
  forwardTimeoutMs: number
  maxBodyBytes: number
  failureThreshold: number
  logLevel: LogLevel
  logBodies: boolean
  userAgent: string
  quietWindowMs: number
  dedupTtlMs: number
  guardMaxEntries: number
  suppressedAccountIds: string[]
  starveAfter: number
  catalogRefreshMs: number
  catalogTimeoutMs: number
  /** The token itself is never here: the startup line is a log line. */
  catalog: {
    configured: boolean
    apiUrl: string | null
    workspaceSlug: string | null
    projectIds: string[]
  }
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

export function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]
  if (value === undefined || value === '') {
    throw new ConfigError(`Missing required setting: ${name}`)
  }
  return value
}

function positiveInt(raw: string, name: string): number {
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0) {
    throw new ConfigError(`Invalid setting: ${name} must be a positive integer`)
  }
  return value
}

function optionalInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  return positiveInt(env[name] ?? String(fallback), name)
}

/**
 * A bound is part of correctness here, not taste: a forward timeout longer than
 * Plane's own client timeout makes Plane record every delivery as a failure, and
 * an unbounded body cap removes the only pre-authentication resource limit.
 */
function boundedInt(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  maximum: number,
): number {
  const value = optionalInt(env, name, fallback)
  if (value > maximum) {
    throw new ConfigError(`Invalid setting: ${name} must be at most ${maximum}`)
  }
  return value
}

/**
 * FR-119 / Spec §16: the bounds are part of correctness. A quiet window longer
 * than 10 minutes can outlast a run and silence a ticket; a dedup window shorter
 * than the quiet window would let a redelivery re-open a window that is still
 * open.
 */
function rangedInt(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const value = Number(env[name] ?? String(fallback))
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new ConfigError(`Invalid setting: ${name} must be between ${minimum} and ${maximum}`)
  }
  return value
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * FR-106: the suppressed set is a list of Plane user ids. An unset value uses the
 * default (the automation account); an explicitly empty value means no
 * suppression, which is a supported operator choice, not a mistake.
 */
function accountIds(env: NodeJS.ProcessEnv, name: string, fallback: string): string[] {
  const raw = env[name] ?? fallback
  const ids = [
    ...new Set(
      raw
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  ]
  for (const id of ids) {
    if (!UUID.test(id)) {
      throw new ConfigError(`Invalid setting: ${name} must be a comma-separated list of UUIDs`)
    }
  }
  return ids
}

function path(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  const value = env[name] ?? fallback
  if (!value.startsWith('/')) {
    throw new ConfigError(`Invalid setting: ${name} must start with "/"`)
  }
  return value
}

/**
 * Spec §16: the store path is a FILESYSTEM path, not a route. A relative one
 * would be resolved against the container's WORKDIR, which is why an absolute
 * path is required rather than assumed.
 */
function absolutePath(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  const value = env[name] ?? fallback
  if (!value.startsWith('/')) {
    throw new ConfigError(`Invalid setting: ${name} must be an absolute path`)
  }
  return value
}

/**
 * FR-201: the admin path is handed to Fastify as a route pattern, so it follows
 * the same literal-path rule a lane path does, and it may not shadow the health
 * route the container's HEALTHCHECK depends on.
 */
function adminPath(env: NodeJS.ProcessEnv, healthPath: string): string {
  const value = env.ADMIN_PATH ?? '/admin'
  assertLiteralPath(value, 'ADMIN_PATH')
  if (value === healthPath) {
    throw new ConfigError('Invalid setting: ADMIN_PATH must not collide with HEALTH_PATH')
  }
  return value
}

/**
 * Spec §16: a missing token is a working deployment without pickers or drift
 * detection, so it is null and not a failure. A token with no workspace slug or
 * no project list can do nothing at all, so that IS a failure, and it names the
 * setting that is missing (D18).
 */
function catalogSettings(
  env: NodeJS.ProcessEnv,
): Pick<HandlerConfig, 'planeApiUrl' | 'planeApiToken' | 'planeWorkspaceSlug' | 'planeProjectIds'> {
  const token = env.PLANE_API_TOKEN ?? ''
  const url = env.PLANE_API_URL ?? ''
  if (token === '' || url === '') {
    return { planeApiUrl: null, planeApiToken: null, planeWorkspaceSlug: null, planeProjectIds: [] }
  }
  const slug = env.PLANE_WORKSPACE_SLUG ?? ''
  if (slug === '') {
    throw new ConfigError(
      'Missing required setting: PLANE_WORKSPACE_SLUG (required with PLANE_API_TOKEN)',
    )
  }
  const projectIds = (env.PLANE_PROJECT_IDS ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  if (projectIds.length === 0) {
    throw new ConfigError(
      'Missing required setting: PLANE_PROJECT_IDS (comma-separated project ids)',
    )
  }
  // The token is a credential: sending it over anything but http(s) would leak it.
  if (!/^https?:\/\//.test(url)) {
    throw new ConfigError('Invalid setting: PLANE_API_URL must use http or https')
  }
  return {
    planeApiUrl: url.replace(/\/+$/, ''),
    planeApiToken: token,
    planeWorkspaceSlug: slug,
    planeProjectIds: projectIds,
  }
}

function boolean(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const raw = env[name]
  if (raw === undefined || raw === '') return fallback
  if (raw === 'true') return true
  if (raw === 'false') return false
  throw new ConfigError(`Invalid setting: ${name} must be "true" or "false"`)
}

function logLevel(env: NodeJS.ProcessEnv): LogLevel {
  const raw = env.LOG_LEVEL ?? 'info'
  if (raw !== 'info' && raw !== 'debug') {
    throw new ConfigError('Invalid setting: LOG_LEVEL must be "info" or "debug"')
  }
  return raw
}

export const DEFAULT_SUPPRESSED_ACCOUNT_IDS = '1658d4fd-883a-48d0-9772-2130945bc2c2'

export function loadConfig(env: NodeJS.ProcessEnv): HandlerConfig {
  // healthPath comes first: ADMIN_PATH is checked against it.
  const healthPath = path(env, 'HEALTH_PATH', '/healthz')
  const config: HandlerConfig = {
    port: positiveInt(required(env, 'PORT'), 'PORT'),
    host: env.HOST ?? '0.0.0.0',
    healthPath,
    adminPath: adminPath(env, healthPath),
    laneStorePath: absolutePath(env, 'LANE_STORE_PATH', '/data/lanes.json'),
    forwardTimeoutMs: boundedInt(env, 'FORWARD_TIMEOUT_MS', 5000, 30_000),
    maxBodyBytes: boundedInt(env, 'MAX_BODY_BYTES', 1048576, 5_242_880),
    failureThreshold: optionalInt(env, 'FAILURE_THRESHOLD', 3),
    logLevel: logLevel(env),
    logBodies: boolean(env, 'LOG_BODIES', false),
    userAgent: env.USER_AGENT ?? 'plane-webhook-handler',
    quietWindowMs: rangedInt(env, 'QUIET_WINDOW_MS', 60_000, 1_000, 600_000),
    dedupTtlMs: rangedInt(env, 'DEDUP_TTL_MS', 86_400_000, 60_000, 604_800_000),
    guardMaxEntries: rangedInt(env, 'GUARD_MAX_ENTRIES', 10_000, 1, 100_000),
    suppressedAccountIds: accountIds(env, 'SUPPRESSED_ACCOUNT_IDS', DEFAULT_SUPPRESSED_ACCOUNT_IDS),
    starveAfter: rangedInt(env, 'STARVE_AFTER_DELIVERIES', 20, 1, 1_000),
    catalogRefreshMs: rangedInt(env, 'CATALOG_REFRESH_MS', 300_000, 60_000, 3_600_000),
    catalogTimeoutMs: rangedInt(env, 'CATALOG_TIMEOUT_MS', 5_000, 100, 30_000),
    ...catalogSettings(env),
  }
  if (config.dedupTtlMs < config.quietWindowMs) {
    throw new ConfigError('Invalid setting: DEDUP_TTL_MS must be at least QUIET_WINDOW_MS')
  }
  return config
}

export function describeConfig(config: HandlerConfig): SafeConfig {
  return {
    port: config.port,
    host: config.host,
    healthPath: config.healthPath,
    adminPath: config.adminPath,
    laneStorePath: config.laneStorePath,
    forwardTimeoutMs: config.forwardTimeoutMs,
    maxBodyBytes: config.maxBodyBytes,
    failureThreshold: config.failureThreshold,
    logLevel: config.logLevel,
    logBodies: config.logBodies,
    userAgent: config.userAgent,
    quietWindowMs: config.quietWindowMs,
    dedupTtlMs: config.dedupTtlMs,
    guardMaxEntries: config.guardMaxEntries,
    suppressedAccountIds: config.suppressedAccountIds,
    starveAfter: config.starveAfter,
    catalogRefreshMs: config.catalogRefreshMs,
    catalogTimeoutMs: config.catalogTimeoutMs,
    catalog: {
      configured: config.planeApiToken !== null,
      apiUrl: config.planeApiUrl,
      workspaceSlug: config.planeWorkspaceSlug,
      projectIds: [...config.planeProjectIds],
    },
  }
}
