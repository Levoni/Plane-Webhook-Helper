import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify'

import { ConfigError } from './config.js'
import type { HandlerConfig } from './config.js'
import { FailureTracker } from './failure-tracker.js'
import { aggregateGuardSnapshot, type Guard, type GuardDecision } from './guard.js'
import { DeliveryGuard } from './guard.js'
import { LaneCounters } from './lane-state.js'
import { configFor, defaultLane, type Lane } from './lanes.js'
import { evaluateRules, type RuleDecision } from './rules.js'
import { forwardPayload, type FetchLike, type ForwardResult } from './forwarder.js'
import type { Logger, UpstreamSummary } from './logging.js'
import { deliveryIds, eventIdProblem, parsePayload } from './payload.js'
import { verifyPlaneSignature } from './signature.js'

export interface AppDeps {
  config: HandlerConfig
  logger: Logger
  fetchImpl: FetchLike
  tracker?: FailureTracker
  guard?: Guard
  now?: () => Date
  /** Declared lanes. Absent means the shipped single-lane deployment. */
  lanes?: Lane[]
}

/** One lane's live state: its own guard (dedup + quiet window) and its own counters. */
export interface LaneRuntime {
  lane: Lane
  guard: Guard
  counters: LaneCounters
}

export interface AppHandles {
  app: FastifyInstance
  tracker: FailureTracker
  /**
   * Retained from the shipped shape: tests/app-guard.test.ts:230 does `instanceof`
   * on it, and `instanceof` will not accept a nullable operand. In a lanes
   * deployment this is the first lane's guard; read per-lane state from `lanes`.
   */
  guard: Guard
  lanes: LaneRuntime[]
}

interface DeliveryBase {
  plane_delivery_id: string | null
  event: string | null
  event_id: string | null
  delivery_id: string | null
  work_item_id: string | null
  project_id: string | null
  received_at: string
}

/**
 * FR-115: in a lanes deployment every line about a request that reached a lane
 * names that lane, including the ingress rejections. The key is absent in the
 * shipped single-lane deployment, which keeps the 13-key line intact.
 */
type DeliveryLine = DeliveryBase & { lane?: string }

export function buildApp(deps: AppDeps): AppHandles {
  const tracker = deps.tracker ?? new FailureTracker(deps.config.failureThreshold)
  const now = deps.now ?? (() => new Date())
  // Lanes mode is opt-in. Without it the app is the shipped single-lane handler:
  // same health body, same log line, and an injected guard still honoured.
  const lanesMode = deps.lanes !== undefined
  const lanes = (deps.lanes ?? [defaultLane(deps.config)]).map((lane) =>
    laneRuntime(lane, deps, now, lanesMode),
  )
  const primary = lanes[0]
  if (primary === undefined) {
    throw new ConfigError('LANES_FILE must declare at least one lane')
  }
  // Requests that passed signature verification. Anything that goes wrong after
  // that point is Plane's problem to answer with 2xx, never a 5xx (Spec §7).
  const authenticated = new WeakSet<FastifyRequest>()
  // Which lane owns a request URL, for the lines the error handler writes before
  // any lane handler ran. Legacy mode has no lane to name.
  const laneName = (url: string): string | undefined =>
    lanesMode ? laneForPath(lanes, url)?.lane.name : undefined
  const app = Fastify({
    logger: false,
    bodyLimit: deps.config.maxBodyBytes,
    // Fastify's defaults are all zero (no timeout), which lets an idle or
    // slow-writing client hold a socket and a request buffer open indefinitely.
    connectionTimeout: 10_000,
    requestTimeout: 30_000,
    keepAliveTimeout: 30_000,
    maxRequestsPerSocket: 100,
  })

  // The built-in JSON parser would re-serialize the payload, so the signature
  // would no longer cover the transmitted bytes. Capture raw bytes instead.
  app.removeContentTypeParser('application/json')
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, body)
  })

  app.get(deps.config.healthPath, async (_request, reply) =>
    reply.code(200).send(healthBody(tracker, lanes, lanesMode)),
  )

  for (const entry of lanes) {
    registerLane(app, deps, tracker, entry, now, authenticated)
  }

  app.setNotFoundHandler(async (request, reply) =>
    rejectRequest(deps, request, reply, 404, 'unknown-path'),
  )

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error.statusCode === 413) {
      deps.logger.delivery({
        ...baseOf(request, now(), laneName(request.url)),
        outcome: 'rejected(body)',
        reason: 'body-too-large',
        duration_ms: 0,
      })
      return reply.code(413).send({ error: 'body-too-large' })
    }
    // No path may answer Plane with 5xx: Plane counts failures and disables a
    // webhook after five of them. Before authentication an unexpected throw is
    // a malformed request; after authentication the delivery was already
    // accepted, so it is logged as an internal drop and answered 202.
    const base = baseOf(request, now(), laneName(request.url))
    if (!authenticated.has(request)) {
      deps.logger.delivery({
        ...base,
        outcome: 'rejected(body)',
        reason: 'unhandled-error',
        duration_ms: 0,
      })
      return reply.code(400).send({ error: 'unhandled-error' })
    }
    tracker.recordFailure(null)
    laneForPath(lanes, request.url)?.counters.recordInternalFailure()
    deps.logger.delivery({
      ...base,
      outcome: 'dropped(internal)',
      reason: 'unhandled-error',
      upstream_status: null,
      duration_ms: 0,
    })
    return reply.code(202).send({ accepted: false })
  })

  return { app, tracker, guard: primary.guard, lanes }
}

function laneRuntime(lane: Lane, deps: AppDeps, now: () => Date, lanesMode: boolean): LaneRuntime {
  // One clock for the whole pipeline: the guard's window arithmetic and the log
  // timestamps must agree. An injected guard belongs to the legacy deployment —
  // one guard cannot serve N lanes without sharing their dedup state (Spec §9).
  const injected = lanesMode ? undefined : deps.guard
  return {
    lane,
    guard:
      injected ??
      new DeliveryGuard(
        configFor(lane, deps.config),
        now,
        deps.logger,
        lanesMode ? lane.name : undefined,
      ),
    counters: new LaneCounters(lane, deps.config.failureThreshold),
  }
}

function registerLane(
  app: FastifyInstance,
  deps: AppDeps,
  tracker: FailureTracker,
  entry: LaneRuntime,
  now: () => Date,
  authenticated: WeakSet<FastifyRequest>,
): void {
  app.route({
    method: ['GET', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    url: entry.lane.path,
    handler: async (request, reply) =>
      // FR-118: the legacy deployment registers its default lane through this
      // same function, and its shipped request-rejected line has no lane key —
      // only a real lanes deployment may name one.
      rejectRequest(
        deps,
        request,
        reply,
        405,
        'method-not-allowed',
        deps.lanes === undefined ? undefined : entry.lane.name,
      ),
  })
  app.post(entry.lane.path, async (request, reply) =>
    handleDelivery(deps, tracker, entry, now, authenticated, request, reply),
  )
}

function healthBody(tracker: FailureTracker, lanes: LaneRuntime[], lanesMode: boolean) {
  const body = {
    ...tracker.snapshot(),
    guard: aggregateGuardSnapshot(lanes.map((entry) => entry.guard)),
  }
  if (!lanesMode) return body
  // FR-115 keeps the shipped keys' process-wide meaning; a lane degraded on its
  // own counters must still be visible to an operator reading the top-level status.
  const degraded = lanes.some((entry) => entry.counters.snapshot().state === 'degraded')
  return {
    ...body,
    status: body.status === 'degraded' || degraded ? 'degraded' : body.status,
    lanes: lanes.map(laneHealth),
  }
}

function laneForPath(lanes: LaneRuntime[], url: string): LaneRuntime | undefined {
  const path = url.split('?')[0] ?? url
  for (const entry of lanes) {
    if (entry.lane.path === path) return entry
  }
  return undefined
}

function laneHealth(entry: LaneRuntime) {
  return {
    ...entry.counters.snapshot(),
    // Which OpenHands this lane actually points at, so a mis-pointed lane is
    // visible from the health endpoint. new URL() cannot throw here: parseLane
    // validated openHandsUrl with the same constructor.
    openhands_host: new URL(entry.lane.openHandsUrl).host,
    guard: entry.guard.snapshot(),
  }
}

async function handleDelivery(
  deps: AppDeps,
  tracker: FailureTracker,
  entry: LaneRuntime,
  now: () => Date,
  authenticated: WeakSet<FastifyRequest>,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  const startedAt = now()
  // The lane owns this route, so the ingress lines it writes name it. Legacy mode
  // has no lane to name and keeps the shipped 13-key line.
  const base = baseOf(request, startedAt, deps.lanes === undefined ? undefined : entry.lane.name)

  if (!isJsonContentType(header(request, 'content-type'))) {
    return rejectBody(deps, base, reply, startedAt, 415, 'unsupported-media-type')
  }
  const raw = rawBody(request)
  const signature = header(request, 'x-plane-signature')
  if (signature === null) {
    return rejectAuth(deps, base, reply, startedAt, 'missing-signature')
  }
  if (!verifyPlaneSignature(raw, signature, entry.lane.planeSecret)) {
    return rejectAuth(deps, base, reply, startedAt, 'signature-mismatch')
  }
  authenticated.add(request)
  const parsed = parsePayload(raw)
  if (!parsed.ok) {
    return rejectBody(deps, base, reply, startedAt, 400, parsed.reason)
  }
  return acceptAndForward(deps, tracker, entry, now, base, parsed.payload, reply, startedAt)
}

async function acceptAndForward(
  deps: AppDeps,
  tracker: FailureTracker,
  entry: LaneRuntime,
  now: () => Date,
  base: DeliveryLine,
  payload: Record<string, unknown>,
  reply: FastifyReply,
  startedAt: Date,
) {
  const record = { ...base, ...deliveryIds(payload) }
  const warnings = payloadWarnings(deps, record, payload)

  // FR-113/FR-114: the rule step runs BEFORE the guard, so a delivery this lane
  // does not want consumes no dedup slot and opens no ticket window (FR-110),
  // and the closed HOLD_REASONS vocabulary stays untouched.
  const rule = evaluateRules(entry.lane.rules, payload)
  entry.counters.observe(rule)
  if (!rule.allow) {
    return dropByRule(deps, entry, record, rule, warnings, payload, reply, now, startedAt)
  }

  const decision = entry.guard.evaluate(payload)
  if (decision.outcome === 'hold') {
    return dropByGuard(deps, entry, record, decision, warnings, payload, reply, now, startedAt)
  }
  return forward(deps, tracker, entry, decision, record, warnings, payload, reply, now, startedAt)
}

function dropByRule(
  deps: AppDeps,
  entry: LaneRuntime,
  record: DeliveryLine,
  rule: RuleDecision,
  warnings: string[],
  payload: Record<string, unknown>,
  reply: FastifyReply,
  now: () => Date,
  startedAt: Date,
) {
  deps.logger.delivery({
    ...record,
    outcome: 'dropped(rule)',
    // FR-119: "the field is missing" and "no value matched" are different answers.
    reason: rule.fieldAbsent.length > 0 ? 'rule-field-absent' : 'rule-unsatisfied',
    rules_unsatisfied: rule.unsatisfied,
    field_absent: rule.fieldAbsent,
    warnings,
    duration_ms: elapsed(now, startedAt),
    body: payload,
  })
  return reply.code(202).send({ accepted: true })
}

function dropByGuard(
  deps: AppDeps,
  entry: LaneRuntime,
  record: DeliveryLine,
  decision: GuardDecision,
  warnings: string[],
  payload: Record<string, unknown>,
  reply: FastifyReply,
  now: () => Date,
  startedAt: Date,
) {
  // FR-113: a held-back delivery is answered exactly as the shipped handler
  // answers a rule denial. FR-114: a guard denial always carries a reason, so the
  // shipped `rule-denied` fallback is gone.
  deps.logger.delivery({
    ...record,
    outcome: 'dropped(rule)',
    reason: decision.reason,
    window_expires_at: decision.windowExpiresAt?.toISOString(),
    trigger_event_id: decision.triggerEventId,
    warnings,
    duration_ms: elapsed(now, startedAt),
    body: payload,
  })
  return reply.code(202).send({ accepted: true })
}

async function forward(
  deps: AppDeps,
  tracker: FailureTracker,
  entry: LaneRuntime,
  decision: GuardDecision,
  record: DeliveryLine,
  warnings: string[],
  payload: Record<string, unknown>,
  reply: FastifyReply,
  now: () => Date,
  startedAt: Date,
) {
  const result = await forwardPayload(payload, configFor(entry.lane, deps.config), deps.fetchImpl)
  if (result.outcome === 'forwarded') {
    tracker.recordSuccess(result.status)
    decision.commit()
  } else {
    // FR-105: a failed forward must not consume the ticket window or burn Plane's
    // retry budget — give both back so the redelivery can succeed.
    tracker.recordFailure(result.status)
    decision.retract()
  }
  entry.counters.recordForward(result)

  deps.logger.delivery({
    ...record,
    outcome: result.outcome,
    reason: result.reason,
    warnings: warnings.length > 0 ? warnings : undefined,
    upstream_status: result.status,
    upstream: summarize(result),
    duration_ms: elapsed(now, startedAt),
    // The logger drops this unless LOG_BODIES is opted in (FR-009).
    body: payload,
  })
  return reply.code(202).send({ accepted: true })
}

function payloadWarnings(
  deps: AppDeps,
  record: DeliveryLine,
  payload: Record<string, unknown>,
): string[] {
  const problem = eventIdProblem(payload)
  if (problem === null) return []
  deps.logger.warn('payload-warning', {
    reason: problem,
    plane_delivery_id: record.plane_delivery_id,
    ...(record.lane === undefined ? {} : { lane: record.lane }),
  })
  return [problem]
}

function rejectAuth(
  deps: AppDeps,
  base: DeliveryLine,
  reply: FastifyReply,
  startedAt: Date,
  reason: string,
) {
  deps.logger.delivery({ ...base, outcome: 'rejected(auth)', reason, duration_ms: 0 })
  return reply.code(401).send({ error: reason })
}

function rejectBody(
  deps: AppDeps,
  base: DeliveryLine,
  reply: FastifyReply,
  startedAt: Date,
  code: number,
  reason: string,
) {
  deps.logger.delivery({ ...base, outcome: 'rejected(body)', reason, duration_ms: 0 })
  void startedAt
  return reply.code(code).send({ error: reason })
}

function rejectRequest(
  deps: AppDeps,
  request: FastifyRequest,
  reply: FastifyReply,
  code: number,
  reason: string,
  lane?: string,
) {
  deps.logger.warn('request-rejected', {
    reason,
    method: request.method,
    path: request.url,
    plane_delivery_id: header(request, 'x-plane-delivery'),
    ...(lane === undefined ? {} : { lane }),
  })
  return reply.code(code).send({ error: reason })
}

function baseOf(request: FastifyRequest, startedAt: Date, lane?: string): DeliveryLine {
  return {
    plane_delivery_id: header(request, 'x-plane-delivery'),
    event: header(request, 'x-plane-event'),
    event_id: null,
    delivery_id: null,
    work_item_id: null,
    project_id: null,
    received_at: startedAt.toISOString(),
    ...(lane === undefined ? {} : { lane }),
  }
}

function summarize(result: ForwardResult): UpstreamSummary | undefined {
  if (result.body === null) return undefined
  return {
    received: result.body.received,
    matched: typeof result.body.matched === 'number' ? result.body.matched : null,
    runs_created: Array.isArray(result.body.runs_created)
      ? result.body.runs_created.length
      : undefined,
    conversations_continued: Array.isArray(result.body.conversations_continued)
      ? result.body.conversations_continued.length
      : undefined,
  }
}

function rawBody(request: FastifyRequest): Buffer {
  const body = request.body
  if (Buffer.isBuffer(body)) return body
  if (typeof body === 'string') return Buffer.from(body, 'utf8')
  return Buffer.alloc(0)
}

function header(request: FastifyRequest, name: string): string | null {
  const value = request.headers[name]
  if (typeof value === 'string') return value
  // A repeated header makes "which value was verified" ambiguous, so it is
  // treated as absent rather than picking one.
  return null
}

function isJsonContentType(contentType: string | null): boolean {
  if (contentType === null) return false
  return contentType.split(';')[0]?.trim().toLowerCase() === 'application/json'
}

function elapsed(now: () => Date, startedAt: Date): number {
  return now().getTime() - startedAt.getTime()
}
