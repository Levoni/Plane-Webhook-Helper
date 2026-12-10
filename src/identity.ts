import { MAX_EVENT_ID_LENGTH } from './payload.js'
import type { JsonObject } from './payload.js'

/**
 * The v2 envelope of the two scopes the live subscription carries
 * (`workitem.updated`, `workitem.created`) and the two entity types Plane emits
 * for ticket activity. Anything else is not identifiable, so the guard holds it
 * back instead of guessing (FR-122, Doc/plane-webhook-ingestion.md §2).
 */
export const SUPPORTED_EVENTS = ['workitem.updated', 'workitem.created'] as const
export const SUPPORTED_ENTITY_TYPES = ['issue', 'issue_label'] as const

export interface DeliveryIdentity {
  /** False → not a v2 work-item envelope: nothing in it can be trusted (FR-122). */
  shapeOk: boolean
  eventId: string | null
  actorId: string | null
  /** `data.id`, never `entity_id`: on `issue_label` deliveries `entity_id` is the label (FR-109). */
  ticketId: string | null
  isCreate: boolean
}

const NO_IDENTITY: DeliveryIdentity = {
  shapeOk: false,
  eventId: null,
  actorId: null,
  ticketId: null,
  isCreate: false,
}

export function extractIdentity(payload: JsonObject): DeliveryIdentity {
  const event = asTrimmedString(payload.event)
  const entityType = asTrimmedString(payload.entity_type)
  const data = asObject(payload.data)
  if (!isOneOf(SUPPORTED_EVENTS, event)) return NO_IDENTITY
  if (!isOneOf(SUPPORTED_ENTITY_TYPES, entityType)) return NO_IDENTITY
  if (data === null) return NO_IDENTITY
  const isCreate = event === 'workitem.created'
  return {
    shapeOk: true,
    eventId: asEventId(payload.event_id),
    // FR-107: the creator is only the actor of a `created` event. Attributing an
    // update to the creator would let a human edit of an agent-created ticket be
    // suppressed as agent activity.
    actorId: isCreate ? actorOfCreate(data) : asTrimmedString(data.updated_by_id),
    ticketId: asTrimmedString(data.id),
    isCreate,
  }
}

function isOneOf(allowed: readonly string[], value: string | null): value is string {
  return value !== null && allowed.includes(value)
}

function actorOfCreate(data: JsonObject): string | null {
  return asTrimmedString(data.updated_by_id) ?? asTrimmedString(data.created_by_id)
}

function asEventId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  // The length is measured on the raw value, exactly as `eventIdProblem` does in
  // src/payload.ts: the raw value is what gets forwarded, so the guard and the
  // `payload-warning` line must agree about what counts as too long. Trimming first
  // would let a padded id through the guard while the warning still fired.
  if (value.length === 0 || value.length > MAX_EVENT_ID_LENGTH) return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

function asTrimmedString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

function asObject(value: unknown): JsonObject | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  return value as JsonObject
}
