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
  secrets: { planeWebhookSecret: boolean; openHandsWebhookSecret: boolean }
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

function required(env: NodeJS.ProcessEnv, name: string): string {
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

export function loadConfig(env: NodeJS.ProcessEnv): HandlerConfig {
  return {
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
  }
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
    secrets: {
      planeWebhookSecret: config.planeSecret !== '',
      openHandsWebhookSecret: config.openHandsSecret !== '',
    },
  }
}
