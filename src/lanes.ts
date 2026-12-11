import { readFileSync } from 'node:fs'

import type { HandlerConfig } from './config.js'
import { ConfigError } from './config.js'

// Lane validation failures are ConfigErrors: the process refuses to start.
export { ConfigError } from './config.js'

export type RuleType = 'label' | 'state' | 'actor'

export interface LaneRule {
  type: RuleType
  /** Any-of inside one rule; all-of across a lane's rules (Spec §8). */
  ids: string[]
}

export interface Lane {
  name: string
  path: string
  planeSecret: string
  openHandsUrl: string
  openHandsSecret: string
  rules: LaneRule[]
  /** Deliveries that must be seen before either FR-116 signal is trusted. */
  starveAfter: number
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MIN_SECRET_LENGTH = 16
// A lane path is handed to Fastify as a ROUTE PATTERN, so it must be a literal
// path. ":name", "*", "?", "{}" and "()" register a PARAMETERIZED route: a typo
// in LANES_FILE would swallow another lane's deliveries and forward them to this
// lane's OpenHands organisation, and a bare wildcard makes Fastify throw a raw
// Error at startup that names neither lane nor field (FR-102). "." and ".."
// segments are worse still: Fastify normalises the REQUEST path, so the lane is
// unreachable at every spelling and slips past the HEALTH_PATH collision check.
// The accepted alphabet is the one Plane's own webhook paths use: "/"-separated
// segments of letters, digits and -._~, with no empty or trailing segment.
const LANE_PATH_PATTERN = /^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/
const DOT_SEGMENT = /(^|\/)\.{1,2}(\/|$)/
export const DEFAULT_STARVE_AFTER = 20

/** Every validation failure names the lane and the field (FR-102). */
function fail(lane: string, field: string, message: string): never {
  throw new ConfigError(`lane "${lane}" — ${field}: ${message}`)
}

function requireObject(value: unknown, lane: string, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail(lane, field, 'must be an object')
  }
  return value as Record<string, unknown>
}

function requireString(record: Record<string, unknown>, field: string, lane: string): string {
  const value = record[field]
  if (typeof value !== 'string' || value === '') fail(lane, field, 'must be a non-empty string')
  return value
}

function requireSecret(record: Record<string, unknown>, field: string, lane: string): string {
  const value = requireString(record, field, lane)
  if (value.length < MIN_SECRET_LENGTH) {
    fail(lane, field, `must be at least ${MIN_SECRET_LENGTH} characters`)
  }
  return value
}

/**
 * A lane path is a Fastify route pattern, so it has to be a literal path.
 * Split out of parseLane to keep the decision seam readable and under the
 * complexity budget.
 */
function validatePath(name: string, path: string): void {
  if (!path.startsWith('/')) fail(name, 'path', 'must start with "/"')
  if (!LANE_PATH_PATTERN.test(path)) {
    fail(
      name,
      'path',
      'must be "/"-separated segments of letters, digits and -._~ — Fastify reads ":", "*" and "{}" as route syntax',
    )
  }
  if (DOT_SEGMENT.test(path)) {
    fail(
      name,
      'path',
      'must not contain "." or ".." — Fastify normalises the request path, so the lane would be unreachable',
    )
  }
}

/** The keys a lane record may carry. Anything else is a typo (FR-102). */
const LANE_FIELDS = [
  'name',
  'path',
  'planeSecret',
  'openhandsUrl',
  'openhandsSecret',
  'rules',
  'starveAfter',
]
const KNOWN_LANE_FIELDS = new Set(LANE_FIELDS)

/**
 * An unknown key is a typo, and the one that matters is `rule` for `rules`: a
 * lane with no rules forwards everything (FR-108), so a misspelled filter fails
 * OPEN and sends an entire organisation's traffic to one OpenHands org. Refusing
 * unknown keys turns that into a startup error that names the field.
 */
function rejectUnknownFields(record: Record<string, unknown>, name: string): void {
  for (const key of Object.keys(record)) {
    if (KNOWN_LANE_FIELDS.has(key)) continue
    fail(name, key, `unknown field in a lane record (known: ${LANE_FIELDS.join(', ')})`)
  }
}

function requireEventsUrl(record: Record<string, unknown>, field: string, lane: string): string {
  const value = requireString(record, field, lane)
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    fail(lane, field, 'must be an absolute http or https URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    fail(lane, field, 'must be an absolute http or https URL')
  }
  // The OpenHands events endpoint is the only destination this handler can sign for.
  if (!parsed.pathname.includes('/events/')) {
    fail(lane, field, 'must point at an OpenHands events endpoint')
  }
  return value
}

function requireRuleType(value: unknown, lane: string, index: number): RuleType {
  if (value === 'label' || value === 'state' || value === 'actor') return value
  fail(lane, `rules[${index}].type`, 'must be "label", "state", or "actor"')
}

function requireIds(value: unknown, lane: string, index: number): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    fail(lane, `rules[${index}].ids`, 'must be a non-empty array of Plane UUIDs')
  }
  for (const id of value) {
    if (typeof id !== 'string' || !UUID.test(id)) {
      fail(lane, `rules[${index}].ids`, 'each value must be a Plane UUID')
    }
  }
  return value as string[]
}

function parseRules(value: unknown, lane: string): LaneRule[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) fail(lane, 'rules', 'must be an array')
  const rules = value.map((entry, index) => {
    const record = requireObject(entry, lane, `rules[${index}]`)
    return {
      type: requireRuleType(record.type, lane, index),
      ids: requireIds(record.ids, lane, index),
    }
  })
  const types = new Set(rules.map((rule) => rule.type))
  if (types.size !== rules.length) fail(lane, 'rules', 'at most one rule per type')
  return rules
}

function parseStarveAfter(record: Record<string, unknown>, lane: string): number {
  const value = record.starveAfter
  if (value === undefined) return DEFAULT_STARVE_AFTER
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    fail(lane, 'starveAfter', 'must be a positive integer')
  }
  return value
}

function parseLane(entry: unknown, index: number): Lane {
  const record = requireObject(entry, `#${index}`, 'lane')
  const name = requireString(record, 'name', `#${index}`)
  rejectUnknownFields(record, name)
  const path = requireString(record, 'path', name)
  validatePath(name, path)
  return {
    name,
    path,
    planeSecret: requireSecret(record, 'planeSecret', name),
    openHandsUrl: requireEventsUrl(record, 'openhandsUrl', name),
    openHandsSecret: requireSecret(record, 'openhandsSecret', name),
    rules: parseRules(record.rules, name),
    starveAfter: parseStarveAfter(record, name),
  }
}

/**
 * One OpenHands destination per lane: OpenHands deduplicates on
 * (org_id, source, provider_event_id), so two lanes pointing at the same
 * endpoint would silently collapse into one another.
 */
const UNIQUE: {
  key: (lane: Lane) => string
  field: string
  message: string
}[] = [
  { key: (lane) => `name:${lane.name}`, field: 'name', message: 'duplicate lane name' },
  { key: (lane) => `path:${lane.path}`, field: 'path', message: 'duplicate lane path' },
  {
    // Two spellings of one endpoint are one destination. OpenHands dedups on
    // (org_id, source, provider_event_id), so a trailing slash or a host of
    // another case would collapse two lanes into one another while looking
    // distinct to this check. The query is ignored for the same reason: it is
    // not part of the destination's identity.
    key: (lane) => `url:${destinationKey(lane.openHandsUrl)}`,
    field: 'openhandsUrl',
    message: 'two lanes may not share one OpenHands destination',
  },
]

function destinationKey(url: string): string {
  const parsed = new URL(url)
  // decodeURI, not the raw pathname: `/events/org/a` and `/events/org/%61` are
  // one endpoint once the request is decoded, so they must collide here. decodeURI
  // never throws on a stray escape, unlike decodeURIComponent.
  return `${parsed.origin.toLowerCase()}${decodeURI(parsed.pathname).replace(/\/+$/, '')}`
}

function assertUniqueness(lanes: Lane[]): void {
  const seen = new Set<string>()
  for (const lane of lanes) {
    for (const spec of UNIQUE) {
      const key = spec.key(lane)
      if (seen.has(key)) fail(lane.name, spec.field, spec.message)
      seen.add(key)
    }
  }
}

export function parseLanes(raw: string): Lane[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new ConfigError('Lanes file is not valid JSON')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ConfigError('Lanes file must be an object with a "lanes" array')
  }
  const entries = (parsed as Record<string, unknown>).lanes
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new ConfigError('Lanes file must declare at least one lane')
  }
  const lanes = entries.map((entry, index) => parseLane(entry, index))
  assertUniqueness(lanes)
  return lanes
}

export function defaultLane(config: HandlerConfig): Lane {
  return {
    name: 'default',
    path: config.webhookPath,
    planeSecret: config.planeSecret,
    openHandsUrl: config.openHandsUrl,
    openHandsSecret: config.openHandsSecret,
    rules: [],
    starveAfter: DEFAULT_STARVE_AFTER,
  }
}

/**
 * The config a lane forwards and guards with: the process-wide bounds, with that
 * lane's destination and secrets substituted. FR-118 — src/forwarder.ts is unchanged.
 */
export function configFor(lane: Lane, config: HandlerConfig): HandlerConfig {
  return {
    ...config,
    openHandsUrl: lane.openHandsUrl,
    planeSecret: lane.planeSecret,
    openHandsSecret: lane.openHandsSecret,
  }
}

/** What a lane looks like in a log line: destination and shape, never a secret (FR-125). */
export function describeLane(lane: Lane): {
  name: string
  path: string
  openhands_host: string
  rules: string[]
} {
  return {
    name: lane.name,
    path: lane.path,
    openhands_host: new URL(lane.openHandsUrl).host,
    rules: lane.rules.map((rule) => `${rule.type}:${rule.ids.length}`),
  }
}

/**
 * Reads the lane declaration from `LANES_FILE`.
 *
 * @returns `null` when `LANES_FILE` is unset or empty, meaning "not configured":
 *    the deployment stays the shipped single-lane handler rather than entering
 *    lanes mode, so its log lines and health body do not change (FR-118). The
 *    single lane for that deployment is built by `defaultLane` in src/app.ts,
 *    from the already-validated HandlerConfig — which is why this function no
 *    longer reads secrets from the environment itself.
 * @returns otherwise the parsed lanes, in declaration order.
 */
export function loadLanes(
  env: NodeJS.ProcessEnv = process.env,
  readFile: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): Lane[] | null {
  const file = env.LANES_FILE
  if (file === undefined || file === '') return null
  let raw: string
  try {
    raw = readFile(file)
  } catch {
    throw new ConfigError(`Lanes file could not be read: ${file}`)
  }
  const lanes = parseLanes(raw)
  const healthPath = env.HEALTH_PATH ?? '/healthz'
  for (const lane of lanes) {
    if (lane.path === healthPath) fail(lane.name, 'path', 'must not collide with HEALTH_PATH')
  }
  return lanes
}
