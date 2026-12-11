import { randomUUID } from 'node:crypto'

import type { HandlerConfig, LaneConfig } from './config.js'
import { ConfigError } from './config.js'
import { pathRuleFailure } from './literal-path.js'

// Lane validation failures are ConfigErrors: the process refuses to start.
export { ConfigError } from './config.js'

export type RuleType = 'label' | 'state' | 'actor'

export interface LaneRule {
  type: RuleType
  /** Any-of inside one rule; all-of across a lane's rules (Spec §8). */
  ids: string[]
}

export interface Lane {
  /**
   * FR-233: assigned at creation, never reused, and never edited. It is the key
   * for a lane's live guard and counter state, which is why renaming or re-pointing
   * a lane does not reset the dedup window its traffic has already opened.
   */
  id: string
  name: string
  path: string
  planeSecret: string
  openHandsUrl: string
  openHandsSecret: string
  rules: LaneRule[]
  /** Deliveries that must be seen before either FR-116 signal is trusted. */
  starveAfter: number
  /**
   * FR-216: when this lane was last changed, written by the store. Null for a
   * lane that has never been saved through the admin screen. It lives in the
   * record rather than in memory so a restart does not invent a new date.
   */
  changedAt: string | null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MIN_SECRET_LENGTH = 16
export const DEFAULT_STARVE_AFTER = 20

// FR-212: every string an operator can type is capped, so one lane cannot make the
// store, the startup line, or the screen unreasonably large.
export const MAX_NAME_LENGTH = 80
export const MAX_PATH_LENGTH = 100
export const MAX_SECRET_LENGTH = 256
export const MAX_RULE_IDS = 50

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
  if (value.length > MAX_SECRET_LENGTH) {
    fail(lane, field, `must be at most ${MAX_SECRET_LENGTH} characters`)
  }
  return value
}

/** FR-233: a lane id is a UUID, minted only by newLaneId. */
function requireId(record: Record<string, unknown>, lane: string): string {
  const value = record.id
  // One message for absent and malformed: an id is machine-generated, so either
  // way the store was edited by hand.
  if (typeof value !== 'string' || !UUID.test(value)) {
    fail(lane, 'id', 'must be a Plane-style UUID')
  }
  return value
}

/** FR-233: the only place a lane id is minted. */
export function newLaneId(): string {
  return randomUUID()
}

/** FR-212: a required string that must also fit a length cap. */
function requireCapped(
  record: Record<string, unknown>,
  field: string,
  lane: string,
  maximum: number,
): string {
  const value = requireString(record, field, lane)
  if (value.length > maximum) fail(lane, field, `must be at most ${maximum} characters`)
  return value
}

/**
 * A lane path is a Fastify route pattern, so it has to be a literal path. The
 * rule and its reasoning live in src/literal-path.ts, which src/config.ts also
 * uses for ADMIN_PATH. Lane failures keep the `lane "<name>" — <field>: …` shape.
 * Split out of parseLane to keep the decision seam readable and under the
 * complexity budget.
 */
function validatePath(name: string, path: string): void {
  const failure = pathRuleFailure(path)
  if (failure !== null) fail(name, 'path', failure)
}

/** The keys a lane record may carry. Anything else is a typo (FR-102). */
const LANE_FIELDS = [
  'id',
  'name',
  'path',
  'planeSecret',
  'openhandsUrl',
  'openhandsSecret',
  'rules',
  'starveAfter',
  'changedAt',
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
  // FR-212: a rule is a picker the operator clicks, not a free-text field, so a
  // very long id list means the store was edited by hand.
  if (value.length > MAX_RULE_IDS) {
    fail(lane, `rules[${index}].ids`, `must hold at most ${MAX_RULE_IDS} identifiers`)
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
  // The cap failure names the lane by name, because that is how an operator
  // recognises it on the screen — even though a name this long came from the file.
  if (name.length > MAX_NAME_LENGTH) {
    fail(name, 'name', `must be at most ${MAX_NAME_LENGTH} characters`)
  }
  rejectUnknownFields(record, name)
  const path = requireCapped(record, 'path', name, MAX_PATH_LENGTH)
  validatePath(name, path)
  return {
    id: requireId(record, name),
    name,
    path,
    planeSecret: requireSecret(record, 'planeSecret', name),
    openHandsUrl: requireEventsUrl(record, 'openhandsUrl', name),
    openHandsSecret: requireSecret(record, 'openhandsSecret', name),
    rules: parseRules(record.rules, name),
    starveAfter: parseStarveAfter(record, name),
    changedAt: parseChangedAt(record, name),
  }
}

/** Optional: a lane created by hand in the store, or before the first save, has none. */
function parseChangedAt(record: Record<string, unknown>, name: string): string | null {
  const value = record.changedAt
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') fail(name, 'changedAt', 'must be a string or null')
  return value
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

/**
 * FR-210: a lane path may not shadow the health endpoint or the admin screen, and
 * no two lanes may take the same name, path, or OpenHands destination.
 */
function assertUniqueness(lanes: Lane[], reserved: string[]): void {
  const seen = new Set<string>()
  for (const lane of lanes) {
    if (reserved.includes(lane.path)) {
      fail(lane.name, 'path', 'must not collide with the health or admin path')
    }
    for (const spec of UNIQUE) {
      const key = spec.key(lane)
      if (seen.has(key)) fail(lane.name, spec.field, spec.message)
      seen.add(key)
    }
  }
}

/**
 * The persisted shape of one lane. Its key names are the ones `parseLanes`
 * accepts, which are NOT the field names on `Lane` (`openhandsUrl` in the file,
 * `openHandsUrl` in code) — the mapping is explicit here so a round trip cannot
 * drift. `starveAfter` is deliberately absent: it comes from the deployment, not
 * the file (FR-234).
 *
 * Anything that writes a lane document — the store on disk, a save from the admin
 * screen — serialises through this, so what a save validates is what a restart
 * would read.
 */
export interface LaneJson {
  id: string
  name: string
  path: string
  planeSecret: string
  openhandsUrl: string
  openhandsSecret: string
  rules: LaneRule[]
  changedAt: string | null
}

export function laneToJson(lane: Lane): LaneJson {
  return {
    id: lane.id,
    name: lane.name,
    path: lane.path,
    planeSecret: lane.planeSecret,
    openhandsUrl: lane.openHandsUrl,
    openhandsSecret: lane.openHandsSecret,
    rules: lane.rules.map((rule) => ({ type: rule.type, ids: [...rule.ids] })),
    changedAt: lane.changedAt,
  }
}

/**
 * Validates a lane document — the same rules whether it came from the store on
 * disk or from a form the operator submitted.
 *
 * @param reserved the paths a lane may not take (health and admin). The caller
 *    knows them because it owns the routes; this module does not.
 */
export function parseLanes(raw: string, reserved: string[] = []): Lane[] {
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
  // FR-203: an empty lane set is a valid state. The operator opens the screen
  // before they have created the first lane.
  if (!Array.isArray(entries)) {
    throw new ConfigError('Lanes file must declare a "lanes" array')
  }
  const lanes = entries.map((entry, index) => parseLane(entry, index))
  assertUniqueness(lanes, reserved)
  return lanes
}

/**
 * The config a lane forwards and guards with: the process-wide bounds, with that
 * lane's destination and secrets substituted. FR-118 — src/forwarder.ts is unchanged.
 */
export function configFor(lane: Lane, config: HandlerConfig): LaneConfig {
  return {
    ...config,
    openHandsUrl: lane.openHandsUrl,
    planeSecret: lane.planeSecret,
    openHandsSecret: lane.openHandsSecret,
  }
}

/** What a lane looks like in a log line: destination and shape, never a secret (FR-125). */
export function describeLane(lane: Lane): {
  id: string
  name: string
  path: string
  openhands_host: string
  rules: string[]
} {
  return {
    // FR-233: a lane is named by its id as well as its name, because the name is
    // something the operator can change and the id is what the store keys on.
    id: lane.id,
    name: lane.name,
    path: lane.path,
    openhands_host: new URL(lane.openHandsUrl).host,
    rules: lane.rules.map((rule) => `${rule.type}:${rule.ids.length}`),
  }
}
