import type { HandlerConfig } from './config.js'
import { SIGNATURE_HEADER, signBody } from './signature.js'

export type ForwardOutcome =
  | 'forwarded'
  | 'dropped(upstream-status)'
  | 'dropped(upstream-timeout)'
  | 'dropped(upstream-unreachable)'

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

/**
 * Discriminated on `outcome` so a successful forward always carries an upstream
 * status, and a timeout/unreachable drop always carries null.
 */
export type ForwardResult =
  | (ForwardResultBase & { outcome: 'forwarded'; status: number })
  | (ForwardResultBase & { outcome: 'dropped(upstream-status)'; status: number })
  | TimeoutOrUnreachable

export interface UpstreamRequest {
  method: 'POST'
  headers: Record<string, string>
  body: Buffer
  signal: AbortSignal
}

export type FetchLike = (
  url: string,
  init: UpstreamRequest,
) => Promise<{ status: number; text: () => Promise<string> }>

export function buildOutbound(
  payload: unknown,
  config: HandlerConfig,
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
  config: HandlerConfig,
  fetchImpl: FetchLike,
): Promise<ForwardResult> {
  const { body, headers } = buildOutbound(payload, config)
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

type SendResult =
  | { kind: 'response'; response: { status: number; text: () => Promise<string> } }
  | { kind: 'error'; result: Omit<TimeoutOrUnreachable, 'bodyBytes'> }

async function send(
  config: HandlerConfig,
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

async function readJsonBody(response: {
  text: () => Promise<string>
}): Promise<UpstreamResponseBody | null> {
  try {
    const text = await response.text()
    if (text === '') return null
    return JSON.parse(text) as UpstreamResponseBody
  } catch {
    return null
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
