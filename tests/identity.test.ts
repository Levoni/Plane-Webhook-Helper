import { describe, expect, it } from 'vitest'

import { extractIdentity } from '../src/identity.js'

const TICKET = '709afc6a-4b8a-4b66-9c74-0c05a62ae19c'
const HUMAN = '5718884f-b306-4c73-9799-9b4732abdeb7'

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 'v2',
    event_id: 'e1',
    entity_id: TICKET,
    entity_type: 'issue',
    event: 'workitem.updated',
    data: { id: TICKET, updated_by_id: HUMAN, created_by_id: HUMAN },
    ...overrides,
  }
}

describe('FR-122: only the v2 work-item envelope is identifiable', () => {
  it('accepts both configured scopes', () => {
    for (const event of ['workitem.updated', 'workitem.created']) {
      expect(extractIdentity(payload({ event })).shapeOk).toBe(true)
    }
  })

  it('accepts both entity types', () => {
    for (const entity_type of ['issue', 'issue_label']) {
      expect(extractIdentity(payload({ entity_type })).shapeOk).toBe(true)
    }
  })

  it('rejects the Shape B envelope', () => {
    const shapeB = { event: 'issue', action: 'updated', data: { id: TICKET } }
    expect(extractIdentity(shapeB)).toEqual({
      shapeOk: false,
      eventId: null,
      actorId: null,
      ticketId: null,
      isCreate: false,
    })
  })

  it('rejects an entity_type outside the supported set', () => {
    expect(extractIdentity(payload({ entity_type: 'issue_comment' })).shapeOk).toBe(false)
  })

  it('rejects a missing or non-object data', () => {
    expect(extractIdentity(payload({ data: undefined })).shapeOk).toBe(false)
    expect(extractIdentity(payload({ data: 'nope' })).shapeOk).toBe(false)
    expect(extractIdentity(payload({ data: [] })).shapeOk).toBe(false)
  })
})

describe('FR-123 / FR-124: event identity', () => {
  it('trims the event_id', () => {
    expect(extractIdentity(payload({ event_id: '  e1  ' })).eventId).toBe('e1')
  })

  it('treats absent, null, non-string, empty, whitespace-only, and over-long as unusable', () => {
    for (const value of [undefined, null, 42, '', '   ', 'x'.repeat(256)]) {
      expect(extractIdentity(payload({ event_id: value })).eventId).toBeNull()
    }
  })

  it('accepts exactly 255 characters', () => {
    expect(extractIdentity(payload({ event_id: 'x'.repeat(255) })).eventId).toBe('x'.repeat(255))
  })

  it('measures the length on the raw value, so it agrees with the payload warning', () => {
    // `eventIdProblem` in src/payload.ts warns on the raw value, and the raw value
    // is what gets forwarded. A padded id must be unusable in both places.
    const padded = `  ${'x'.repeat(255)}  `
    expect(extractIdentity(payload({ event_id: padded })).eventId).toBeNull()
    expect(extractIdentity(payload({ event_id: `  e1  ` })).eventId).toBe('e1')
  })
})

describe('FR-107 / FR-108: acting account', () => {
  it('reads updated_by_id for an update', () => {
    expect(extractIdentity(payload()).actorId).toBe(HUMAN)
  })

  it('falls back to created_by_id only for workitem.created', () => {
    const created = payload({
      event: 'workitem.created',
      data: { id: TICKET, created_by_id: HUMAN },
    })
    expect(extractIdentity(created).actorId).toBe(HUMAN)
    const updated = payload({ data: { id: TICKET, created_by_id: HUMAN } })
    expect(extractIdentity(updated).actorId).toBeNull()
  })

  it('treats null, number, empty, and whitespace-only as unusable', () => {
    for (const value of [null, 42, '', '  ']) {
      const data = { id: TICKET, updated_by_id: value, created_by_id: HUMAN }
      expect(extractIdentity(payload({ data })).actorId).toBeNull()
    }
  })
})

describe('FR-109 / FR-124: ticket identity is data.id, never entity_id', () => {
  it('reads data.id on an issue_label delivery, where entity_id is the label', () => {
    const identity = extractIdentity(
      payload({
        entity_type: 'issue_label',
        entity_id: 'label-1',
        data: { id: TICKET, updated_by_id: HUMAN },
      }),
    )
    expect(identity.ticketId).toBe(TICKET)
  })

  it('treats absent, null, number, empty, and whitespace-only as unusable', () => {
    for (const value of [undefined, null, 42, '', '  ']) {
      const identity = extractIdentity(payload({ data: { updated_by_id: HUMAN, id: value } }))
      expect(identity.ticketId).toBeNull()
    }
  })
})
