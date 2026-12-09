export type JsonObject = Record<string, unknown>

export type ParseFailure = 'empty' | 'invalid-json' | 'not-an-object'

export type ParseResult = { ok: true; payload: JsonObject } | { ok: false; reason: ParseFailure }

/** OpenHands requires the value of `event_id_expr` to be a non-empty string of at most 255 chars. */
export const MAX_EVENT_ID_LENGTH = 255

export function parsePayload(raw: Buffer): ParseResult {
  if (raw.length === 0) return { ok: false, reason: 'empty' }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.toString('utf8'))
  } catch {
    return { ok: false, reason: 'invalid-json' }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'not-an-object' }
  }
  return { ok: true, payload: parsed as JsonObject }
}

export function eventIdProblem(payload: JsonObject): string | null {
  const value = payload.event_id
  if (value === undefined) return 'event_id-missing'
  if (typeof value !== 'string') return 'event_id-not-a-string'
  if (value === '') return 'event_id-empty'
  if (value.length > MAX_EVENT_ID_LENGTH) return 'event_id-too-long'
  return null
}

export interface DeliveryIds {
  event_id: string | null
  delivery_id: string | null
  event: string | null
  work_item_id: string | null
  project_id: string | null
}

/**
 * Keys are snake_case so the result can be spread straight into the FR-009 log
 * record without a renaming step.
 */
export function deliveryIds(payload: JsonObject): DeliveryIds {
  const data =
    typeof payload.data === 'object' && payload.data !== null ? (payload.data as JsonObject) : {}
  return {
    event_id: asString(payload.event_id),
    delivery_id: asString(payload.delivery_id),
    event: asString(payload.event),
    work_item_id: asString(payload.entity_id),
    project_id: asString(data.project_id),
  }
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}
