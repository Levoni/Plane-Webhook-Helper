import type { LaneConfig } from './config.js'
import { SIGNATURE_HEADER, signBody } from './signature.js'

export type ForwardOutcome =
  | 'forwarded'
  | 'dropped(upstream-status)'
  | 'dropped(upstream-timeout)'
  | 'dropped(upstream-unreachable)'
  | 'dropped(internal)'

/**
 * OpenHands answers with a small EventResponse; anything larger is either a
 * proxy error page or a hostile upstream. The body is not parsed past this size.
 */
export const MAX_RESPONSE_BYTES = 65_536

/** OpenHands' EventResponse (Doc/plane-webhook-ingestion.md §3 step 9). */
export interface UpstreamResponseBody {
  received?: boolean
  matched?: number
  runs_created?: unknown[]
  conversations_continued?: unknown[]
}

interface ForwardResultBase {
  body: UpstreamResponseBody | null
  reason?: string
  bodyBytes: number
}

type TimeoutOrUnreachable = ForwardResultBase & {
  outcome: 'dropped(upstream-timeout)' | 'dropped(upstream-unreachable)'
  status: null
}

type InternalDrop = ForwardResultBase & {
  outcome: 'dropped(internal)'
  status: null
}

/**
 * Discriminated on `outcome` so a successful forward always carries an upstream
 * status, and a timeout/unreachable drop always carries null.
 */
export type ForwardResult =
  | (ForwardResultBase & { outcome: 'forwarded'; status: number })
  | (ForwardResultBase & { outcome: 'dropped(upstream-status)'; status: number })
  | TimeoutOrUnreachable
  | InternalDrop

/**
 * The two shapes this service sends upstream, discriminated on the method so the
 * rules the HTTP client depends on are in the type: a delivery is always a POST
 * with a signed body, and a Plane catalog read is always a GET with none —
 * `fetch` rejects a GET that carries one (FR-213).
 */
export type UpstreamRequest =
  | { method: 'POST'; headers: Record<string, string>; body: Buffer; signal: AbortSignal }
  | { method: 'GET'; headers: Record<string, string>; signal: AbortSignal }

export type FetchLike = (url: string, init: UpstreamRequest) => Promise<UpstreamResponse>

export interface UpstreamResponse {
  status: number
  text: () => Promise<string>
  headers?: Record<string, string>
}

export function buildOutbound(
  payload: unknown,
  config: LaneConfig,
): { body: Buffer; headers: Record<string, string> } {
  // Serialize ONCE. The buffer signed here is the buffer sent, so the signature
  // always covers the transmitted bytes (Spec §12 "outbound integrity").
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  return {
    body,
    headers: {
      'content-type': 'application/json',
      'user-agent': config.userAgent,
      [SIGNATURE_HEADER]: signBody(body, config.openHandsSecret),
    },
  }
}

export async function forwardPayload(
  payload: unknown,
  config: LaneConfig,
  fetchImpl: FetchLike,
): Promise<ForwardResult> {
  const built = buildOutboundSafe(payload, config)
  if (built === null) {
    return {
      outcome: 'dropped(internal)',
      status: null,
      body: null,
      reason: 'payload could not be serialized',
      bodyBytes: 0,
    }
  }
  const { body, headers } = built
  const attempt = await send(config, fetchImpl, headers, body)
  if (attempt.kind === 'error') {
    return { ...attempt.result, bodyBytes: body.length }
  }
  const parsed = await readJsonBody(attempt.response)
  if (attempt.response.status >= 200 && attempt.response.status < 300) {
    return {
      outcome: 'forwarded',
      status: attempt.response.status,
      body: parsed,
      bodyBytes: body.length,
    }
  }
  return {
    outcome: 'dropped(upstream-status)',
    status: attempt.response.status,
    body: parsed,
    reason: `upstream returned ${attempt.response.status}`,
    bodyBytes: body.length,
  }
}

/**
 * A payload that came from JSON.parse should always be serializable, but a
 * throw here must never reach Plane as a 5xx (Spec §7: every authentic
 * delivery is answered), so it is contained and reported as an internal drop.
 */
function buildOutboundSafe(
  payload: unknown,
  config: LaneConfig,
): { body: Buffer; headers: Record<string, string> } | null {
  try {
    return buildOutbound(payload, config)
  } catch {
    return null
  }
}

type SendResult =
  | { kind: 'response'; response: UpstreamResponse }
  | { kind: 'error'; result: Omit<TimeoutOrUnreachable, 'bodyBytes'> }

async function send(
  config: LaneConfig,
  fetchImpl: FetchLike,
  headers: Record<string, string>,
  body: Buffer,
): Promise<SendResult> {
  try {
    const response = await fetchImpl(config.openHandsUrl, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(config.forwardTimeoutMs),
    })
    return { kind: 'response', response }
  } catch (error: unknown) {
    const timedOut =
      error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
    return {
      kind: 'error',
      result: {
        outcome: timedOut ? 'dropped(upstream-timeout)' : 'dropped(upstream-unreachable)',
        status: null,
        body: null,
        reason: timedOut
          ? `forward timed out after ${config.forwardTimeoutMs}ms`
          : `forward failed: ${messageOf(error)}`,
      },
    }
  }
}

async function readJsonBody(response: UpstreamResponse): Promise<UpstreamResponseBody | null> {
  const declared = Number(response.headers?.['content-length'])
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) return null
  try {
    const text = await response.text()
    if (text === '') return null
    // A chunked upstream can lie about size, so the parsed body is also gated.
    if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) return null
    return JSON.parse(text) as UpstreamResponseBody
  } catch {
    return null
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
