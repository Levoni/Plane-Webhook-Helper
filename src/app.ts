import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify'

import type { HandlerConfig } from './config.js'
import { FailureTracker } from './failure-tracker.js'
import { forwardPayload, type FetchLike, type ForwardResult } from './forwarder.js'
import { DeliveryGuard, type Guard } from './guard.js'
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
}

export interface AppHandles {
  app: FastifyInstance
  tracker: FailureTracker
  guard: Guard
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

export function buildApp(deps: AppDeps): AppHandles {
  const tracker = deps.tracker ?? new FailureTracker(deps.config.failureThreshold)
  const now = deps.now ?? (() => new Date())
  // One clock for the whole pipeline: the guard's window arithmetic and the log
  // timestamps must agree.
  const guard = deps.guard ?? new DeliveryGuard(deps.config, now, deps.logger)
  // Requests that passed signature verification. Anything that goes wrong after
  // that point is Plane's problem to answer with 2xx, never a 5xx (Spec §7).
  const authenticated = new WeakSet<FastifyRequest>()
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

  app.get(deps.config.healthPath, async (_request, reply) => {
    return reply.code(200).send({ ...tracker.snapshot(), guard: guard.snapshot() })
  })

  app.route({
    method: ['GET', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    url: deps.config.webhookPath,
    handler: async (request, reply) =>
      rejectRequest(deps, request, reply, 405, 'method-not-allowed'),
  })

  app.post(deps.config.webhookPath, async (request, reply) =>
    handleDelivery(deps, tracker, guard, now, authenticated, request, reply),
  )

  app.setNotFoundHandler(async (request, reply) =>
    rejectRequest(deps, request, reply, 404, 'unknown-path'),
  )

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error.statusCode === 413) {
      deps.logger.delivery({
        ...baseOf(request, now()),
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
    const base = baseOf(request, now())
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
    deps.logger.delivery({
      ...base,
      outcome: 'dropped(internal)',
      reason: 'unhandled-error',
      upstream_status: null,
      duration_ms: 0,
    })
    return reply.code(202).send({ accepted: false })
  })

  return { app, tracker, guard }
}

async function handleDelivery(
  deps: AppDeps,
  tracker: FailureTracker,
  guard: Guard,
  now: () => Date,
  authenticated: WeakSet<FastifyRequest>,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  const startedAt = now()
  const base = baseOf(request, startedAt)

  if (!isJsonContentType(header(request, 'content-type'))) {
    return rejectBody(deps, base, reply, startedAt, 415, 'unsupported-media-type')
  }
  const raw = rawBody(request)
  const signature = header(request, 'x-plane-signature')
  if (signature === null) {
    return rejectAuth(deps, base, reply, startedAt, 'missing-signature')
  }
  if (!verifyPlaneSignature(raw, signature, deps.config.planeSecret)) {
    return rejectAuth(deps, base, reply, startedAt, 'signature-mismatch')
  }
  authenticated.add(request)
  const parsed = parsePayload(raw)
  if (!parsed.ok) {
    return rejectBody(deps, base, reply, startedAt, 400, parsed.reason)
  }
  return acceptAndForward(deps, tracker, guard, now, base, parsed.payload, reply, startedAt)
}

async function acceptAndForward(
  deps: AppDeps,
  tracker: FailureTracker,
  guard: Guard,
  now: () => Date,
  base: DeliveryBase,
  payload: Record<string, unknown>,
  reply: FastifyReply,
  startedAt: Date,
) {
  const record = { ...base, ...deliveryIds(payload) }
  const warnings = payloadWarnings(deps, record, payload)

  const decision = guard.evaluate(payload)
  if (decision.outcome === 'hold') {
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

  const result = await forwardPayload(payload, deps.config, deps.fetchImpl)
  if (result.outcome === 'forwarded') {
    tracker.recordSuccess(result.status)
    decision.commit()
  } else {
    // FR-105: a failed forward must not consume the ticket window or burn Plane's
    // retry budget — give both back so the redelivery can succeed.
    tracker.recordFailure(result.status)
    decision.retract()
  }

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
  record: DeliveryBase,
  payload: Record<string, unknown>,
): string[] {
  const problem = eventIdProblem(payload)
  if (problem === null) return []
  deps.logger.warn('payload-warning', {
    reason: problem,
    plane_delivery_id: record.plane_delivery_id,
  })
  return [problem]
}

function rejectAuth(
  deps: AppDeps,
  base: DeliveryBase,
  reply: FastifyReply,
  startedAt: Date,
  reason: string,
) {
  deps.logger.delivery({ ...base, outcome: 'rejected(auth)', reason, duration_ms: 0 })
  return reply.code(401).send({ error: reason })
}

function rejectBody(
  deps: AppDeps,
  base: DeliveryBase,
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
) {
  deps.logger.warn('request-rejected', {
    reason,
    method: request.method,
    path: request.url,
    plane_delivery_id: header(request, 'x-plane-delivery'),
  })
  return reply.code(code).send({ error: reason })
}

function baseOf(request: FastifyRequest, startedAt: Date): DeliveryBase {
  return {
    plane_delivery_id: header(request, 'x-plane-delivery'),
    event: header(request, 'x-plane-event'),
    event_id: null,
    delivery_id: null,
    work_item_id: null,
    project_id: null,
    received_at: startedAt.toISOString(),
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
