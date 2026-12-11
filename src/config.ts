export type LogLevel = 'info' | 'debug'

export interface HandlerConfig {
  port: number
  host: string
  webhookPath: string
  healthPath: string
  openHandsUrl: string
  planeSecret: string
  openHandsSecret: string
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
}

export interface SafeConfig {
  port: number
  host: string
  webhookPath: string
  healthPath: string
  openHandsHost: string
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
  secrets: { planeWebhookSecret: boolean; openHandsWebhookSecret: boolean }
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

function absoluteUrl(env: NodeJS.ProcessEnv, name: string): string {
  const raw = required(env, name)
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new ConfigError(`Invalid setting: ${name} must be an absolute URL`)
  }
  // The signature is an HMAC of the payload: sending it over an unexpected
  // scheme would leak both the payload and a forgeable authenticator.
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ConfigError(`Invalid setting: ${name} must use http or https`)
  }
  return raw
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
  const config: HandlerConfig = {
    port: positiveInt(required(env, 'PORT'), 'PORT'),
    host: env.HOST ?? '0.0.0.0',
    webhookPath: path(env, 'WEBHOOK_PATH', '/plane'),
    healthPath: path(env, 'HEALTH_PATH', '/healthz'),
    openHandsUrl: absoluteUrl(env, 'OPENHANDS_URL'),
    planeSecret: required(env, 'PLANE_WEBHOOK_SECRET'),
    openHandsSecret: required(env, 'OPENHANDS_WEBHOOK_SECRET'),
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
    webhookPath: config.webhookPath,
    healthPath: config.healthPath,
    openHandsHost: new URL(config.openHandsUrl).host,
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
    secrets: {
      planeWebhookSecret: config.planeSecret !== '',
      openHandsWebhookSecret: config.openHandsSecret !== '',
    },
  }
}
