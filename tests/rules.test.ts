import { describe, expect, it } from 'vitest'

import { evaluateRules } from '../src/rules.js'

const LABEL_ID = 'e83ec99c-862c-4625-8365-058b4b8ff589'
const OTHER_LABEL = '11111111-1111-4111-8111-111111111111'
const STATE_ID = '9071c1a8-ebb4-4a8b-9705-991535703199'
const NO_MATCH = '00000000-0000-4000-8000-000000000000'
const AGENT_ACTOR = '1658d4fd-883a-48d0-9772-2130945bc2c2'
const HUMAN_ACTOR = '5718884f-b306-4c73-9799-9b4732abdeb7'

const labelRule = { type: 'label' as const, ids: [LABEL_ID] }
const stateRule = { type: 'state' as const, ids: [STATE_ID] }
const actorRule = { type: 'actor' as const, ids: [AGENT_ACTOR] }

/** A real v2 delivery: the rule engine defers anything else to the guard. */
function delivery(
  data: Record<string, unknown> = {},
  event = 'workitem.updated',
): Record<string, unknown> {
  return { version: 'v2', event, entity_type: 'issue', event_id: 'e1', data }
}

describe('evaluateRules', () => {
  it('an empty rule set allows everything', () => {
    expect(evaluateRules([], delivery())).toEqual({
      allow: true,
      unsatisfied: [],
      fieldAbsent: [],
    })
  })

  it('a matching label rule allows the delivery', () => {
    const payload = delivery({ label_ids: [LABEL_ID, OTHER_LABEL] })
    expect(evaluateRules([labelRule], payload)).toEqual({
      allow: true,
      unsatisfied: [],
      fieldAbsent: [],
    })
  })

  it('a non-matching label rule denies it and names the rule type', () => {
    const payload = delivery({ label_ids: [OTHER_LABEL] })
    expect(evaluateRules([labelRule], payload)).toEqual({
      allow: false,
      unsatisfied: ['label'],
      fieldAbsent: [],
    })
  })

  it('matches a scalar field as well as an array', () => {
    expect(evaluateRules([stateRule], delivery({ state_id: STATE_ID })).allow).toBe(true)
  })

  it('every rule must be satisfied — all-of across rules', () => {
    const payload = delivery({ label_ids: [LABEL_ID], state_id: NO_MATCH })
    expect(evaluateRules([labelRule, stateRule], payload)).toEqual({
      allow: false,
      unsatisfied: ['state'],
      fieldAbsent: [],
    })
  })

  it('names every unsatisfied rule, not just the first (FR-112, decision D12)', () => {
    const payload = delivery({ label_ids: [OTHER_LABEL], state_id: NO_MATCH })
    expect(evaluateRules([labelRule, stateRule], payload).unsatisfied).toEqual(['label', 'state'])
  })

  it('a field the delivery does not carry is reported separately (FR-119)', () => {
    const payload = delivery({ label_ids: [LABEL_ID] })
    expect(evaluateRules([labelRule, stateRule], payload)).toEqual({
      allow: false,
      unsatisfied: [],
      fieldAbsent: ['state'],
    })
  })

  it('distinguishes an absent field from a value that did not match', () => {
    const payload = delivery({ label_ids: [OTHER_LABEL], state_id: NO_MATCH })
    const decision = evaluateRules([labelRule, stateRule, actorRule], payload)
    expect(decision.unsatisfied).toEqual(['label', 'state'])
    expect(decision.fieldAbsent).toEqual(['actor'])
  })

  it('a null field counts as absent', () => {
    expect(evaluateRules([stateRule], delivery({ state_id: null })).fieldAbsent).toEqual(['state'])
  })

  it('ignores non-string entries in an array field', () => {
    expect(evaluateRules([labelRule], delivery({ label_ids: [42, null, LABEL_ID] })).allow).toBe(
      true,
    )
    expect(evaluateRules([labelRule], delivery({ label_ids: [] })).unsatisfied).toEqual(['label'])
  })

  it('uses the guard actor semantics: an update is never attributed to the creator (FR-107)', () => {
    const created = delivery({ created_by_id: AGENT_ACTOR }, 'workitem.created')
    expect(evaluateRules([actorRule], created).allow).toBe(true)
    const updated = delivery({ created_by_id: AGENT_ACTOR, updated_by_id: HUMAN_ACTOR })
    expect(evaluateRules([actorRule], updated).unsatisfied).toEqual(['actor'])
  })

  // FR-122 plus FR-116: an envelope the rules cannot read is deferred to the shipped
  // guard, and `unreadable` tells the lane counters it is NOT evidence about a rule.
  it('defers a malformed envelope to the guard, reporting nothing (FR-122)', () => {
    const shapeB = { event: 'issue', action: 'updated', data: { labels: [] } }
    expect(evaluateRules([labelRule], shapeB)).toEqual({
      allow: true,
      unsatisfied: [],
      fieldAbsent: [],
      unreadable: true,
    })
    const unknownEntity = {
      version: 'v2',
      event: 'workitem.updated',
      entity_type: 'label',
      event_id: 'e1',
      data: {},
    }
    expect(evaluateRules([labelRule], unknownEntity)).toEqual({
      allow: true,
      unsatisfied: [],
      fieldAbsent: [],
      unreadable: true,
    })
    // A well-shaped delivery carries no such flag, so the counters keep counting.
    expect(evaluateRules([labelRule], delivery({ label_ids: [LABEL_ID] }))).toEqual({
      allow: true,
      unsatisfied: [],
      fieldAbsent: [],
    })
  })

  // FR-106 / AC-3: the "any one of them appears" branch is a RULE-SIDE list,
  // which no single-id fixture in this suite exercises.
  it('a rule holding several ids passes on any single match (FR-106, AC-3)', () => {
    const anyOf = { type: 'label' as const, ids: [NO_MATCH, LABEL_ID] }
    expect(evaluateRules([anyOf], delivery({ label_ids: [LABEL_ID] })).allow).toBe(true)
    const noneOf = { type: 'label' as const, ids: [NO_MATCH, OTHER_LABEL] }
    expect(evaluateRules([noneOf], delivery({ label_ids: [LABEL_ID] }))).toEqual({
      allow: false,
      unsatisfied: ['label'],
      fieldAbsent: [],
    })
  })

  // FR-110: Plane puts the old values in `data.previous_attributes`. A label or
  // state that was just REMOVED must not keep forwarding, so the rule engine
  // reads the delivery as it is now and never looks at the previous value.
  it('reads current values only — previous_attributes is never consulted (FR-110)', () => {
    const payload = delivery({
      state_id: NO_MATCH,
      previous_attributes: { state_id: STATE_ID },
    })
    expect(evaluateRules([stateRule], payload)).toEqual({
      allow: false,
      unsatisfied: ['state'],
      fieldAbsent: [],
    })
  })

  it('is pure — the same inputs give the same output', () => {
    const payload = delivery({ label_ids: [LABEL_ID] })
    expect(evaluateRules([labelRule], payload)).toEqual(evaluateRules([labelRule], payload))
  })
})
