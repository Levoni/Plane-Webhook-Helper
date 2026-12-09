import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import {
  deliveryIds,
  eventIdProblem,
  MAX_EVENT_ID_LENGTH,
  parsePayload,
  type JsonObject,
} from '../src/payload.js'

function fixture(name: string): Buffer {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url))
}

function parsed(name: string): JsonObject {
  const result = parsePayload(fixture(name))
  if (!result.ok) throw new Error(`fixture ${name} should parse`)
  return result.payload
}

describe('parsePayload', () => {
  it('rejects an empty body', () => {
    expect(parsePayload(Buffer.alloc(0))).toEqual({ ok: false, reason: 'empty' })
  })

  it('rejects a body that is not valid JSON', () => {
    expect(parsePayload(Buffer.from('not json', 'utf8'))).toEqual({
      ok: false,
      reason: 'invalid-json',
    })
  })

  it.each(['[]', '"x"', '123', 'null', 'true'])('rejects JSON that is not an object: %s', (raw) => {
    expect(parsePayload(Buffer.from(raw, 'utf8'))).toEqual({ ok: false, reason: 'not-an-object' })
  })

  it('parses the recorded Plane fixture into an object', () => {
    const result = parsePayload(fixture('plane-v2-delivery.json'))
    expect(result.ok).toBe(true)
  })

  it('keeps unknown fields (FR-004 semantic equality)', () => {
    const payload = parsed('plane-v2-delivery.json')
    expect(JSON.parse(JSON.stringify(payload))).toEqual(
      JSON.parse(fixture('plane-v2-delivery.json').toString('utf8')),
    )
  })
})

describe('eventIdProblem', () => {
  it('returns null for a usable event_id', () => {
    expect(eventIdProblem({ event_id: 'a9e9befa-dfa7-45af-b786-6156c30dad14' })).toBeNull()
  })

  it('flags a missing event_id', () => {
    expect(eventIdProblem({})).toBe('event_id-missing')
  })

  it('flags an empty event_id', () => {
    expect(eventIdProblem({ event_id: '' })).toBe('event_id-empty')
  })

  it('flags a non-string event_id', () => {
    expect(eventIdProblem({ event_id: 42 })).toBe('event_id-not-a-string')
  })

  it(`flags an event_id longer than ${MAX_EVENT_ID_LENGTH} chars`, () => {
    expect(eventIdProblem({ event_id: 'x'.repeat(MAX_EVENT_ID_LENGTH + 1) })).toBe(
      'event_id-too-long',
    )
  })

  it('flags the Shape B fixture, which carries no event_id', () => {
    expect(eventIdProblem(parsed('plane-shape-b.json'))).toBe('event_id-missing')
  })
})

describe('deliveryIds', () => {
  it('extracts the identity fields from the v2 fixture', () => {
    expect(deliveryIds(parsed('plane-v2-delivery.json'))).toEqual({
      event_id: 'a9e9befa-dfa7-45af-b786-6156c30dad14',
      delivery_id: '033bae2a-52b5-47c0-804c-9c84df926d26',
      event: 'workitem.updated',
      work_item_id: '709afc6a-4b8a-4b66-9c74-0c05a62ae19c',
      project_id: '36563f2b-b8d0-40dd-9511-ad776f387342',
    })
  })

  it('returns nulls for fields that are absent or the wrong type', () => {
    expect(deliveryIds({ event_id: 7, data: 'nope' })).toEqual({
      event_id: null,
      delivery_id: null,
      event: null,
      work_item_id: null,
      project_id: null,
    })
  })
})
