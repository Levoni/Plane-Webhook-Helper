import { describe, expect, it } from 'vitest'

import { LaneCounters } from '../src/lane-state.js'
import type { ForwardResult } from '../src/forwarder.js'
import type { RuleDecision } from '../src/rules.js'

const LABEL_ID = 'e83ec99c-862c-4625-8365-058b4b8ff589'
const STATE_ID = '9071c1a8-ebb4-4a8b-9705-991535703199'

const lane = {
  id: '4b0ac1a6-2f1e-4c3a-9d5e-6a7b8c9d0e1f',
  name: 'gundle',
  path: '/plane/gundle',
  planeSecret: 'a-secret-at-least-sixteen-chars',
  openHandsUrl: 'https://openhands.test/api/automation/v1/events/org-1/gundle',
  openHandsSecret: 'a-secret-at-least-sixteen-chars',
  rules: [{ type: 'label' as const, ids: [LABEL_ID] }],
  starveAfter: 20,
  changedAt: null,
}

const forwarded: ForwardResult = {
  outcome: 'forwarded',
  status: 200,
  body: null,
  bodyBytes: 10,
}
const upstream500: ForwardResult = {
  outcome: 'dropped(upstream-status)',
  status: 500,
  body: null,
  bodyBytes: 10,
}
const unreachable: ForwardResult = {
  outcome: 'dropped(upstream-unreachable)',
  status: null,
  body: null,
  bodyBytes: 10,
}

function allowed(): RuleDecision {
  return { allow: true, unsatisfied: [], fieldAbsent: [] }
}

/** A delivery the rules cannot read: allowed here, left to the shipped guard. */
function unreadable(): RuleDecision {
  return { allow: true, unsatisfied: [], fieldAbsent: [], unreadable: true }
}

const twoRuleLane = {
  ...lane,
  rules: [
    { type: 'label' as const, ids: [LABEL_ID] },
    { type: 'state' as const, ids: [STATE_ID] },
  ],
  starveAfter: 4,
  changedAt: null,
}

describe('LaneCounters', () => {
  it('starts clean', () => {
    const counters = new LaneCounters(lane, 3)
    expect(counters.snapshot()).toMatchObject({
      name: 'gundle',
      state: 'ok',
      deliveries_seen: 0,
      forwarded: 0,
      dropped_by_rule: { label: 0, state: 0, actor: 0 },
      field_absent_drops: 0,
      consecutive_forward_failures: 0,
      last_upstream_status: null,
    })
  })

  // FR-116: comment, attachment and other unreadable deliveries arrive constantly
  // in production — the shipped guard already counts them as `unsupported-shape`
  // holds. If they counted as rule matches, both starvation signals would be
  // buried and `rule_signals` would report phantom matches to the operator.
  it('does not count a delivery the rules could not read as a rule match (FR-116)', () => {
    const counters = new LaneCounters(twoRuleLane, 3)
    for (let attempt = 0; attempt < 6; attempt += 1) counters.observe(unreadable())

    const body = counters.snapshot()
    expect(body.state).toBe('ok')
    expect(body.deliveries_seen).toBe(6)
    expect(body.rule_signals).toEqual([
      { type: 'label', ids_seen: 0, matched: 0 },
      { type: 'state', ids_seen: 0, matched: 0 },
    ])
  })

  // The same unreadable traffic must not rescue a lane whose rules never match
  // together: that is signal 2, and it is the louder of the two.
  it('keeps an unsatisfiable lane flagged while unreadable traffic arrives (FR-116)', () => {
    const counters = new LaneCounters(twoRuleLane, 3)
    counters.observe({ allow: false, unsatisfied: ['state'], fieldAbsent: [] })
    counters.observe({ allow: false, unsatisfied: ['label'], fieldAbsent: [] })
    counters.observe({ allow: false, unsatisfied: ['state'], fieldAbsent: [] })
    for (let attempt = 0; attempt < 4; attempt += 1) counters.observe(unreadable())

    expect(counters.snapshot().state).toBe('unsatisfiable')
  })

  it('counts a rule drop without touching the failure counter', () => {
    const counters = new LaneCounters(lane, 3)
    counters.observe({ allow: false, unsatisfied: ['label'], fieldAbsent: [] })
    expect(counters.snapshot()).toMatchObject({
      state: 'ok',
      deliveries_seen: 1,
      forwarded: 0,
      dropped_by_rule: { label: 1, state: 0, actor: 0 },
      consecutive_forward_failures: 0,
    })
  })

  it('counts a field-absent drop separately (FR-119)', () => {
    const counters = new LaneCounters(lane, 3)
    counters.observe({ allow: false, unsatisfied: [], fieldAbsent: ['state'] })
    const snapshot = counters.snapshot()
    expect(snapshot.field_absent_drops).toBe(1)
    expect(snapshot.dropped_by_rule.state).toBe(0)
  })

  it('counts forwards and upstream failures', () => {
    const counters = new LaneCounters(lane, 3)
    counters.observe(allowed())
    counters.recordForward(forwarded)
    counters.observe(allowed())
    counters.recordForward(upstream500)
    expect(counters.snapshot()).toMatchObject({
      deliveries_seen: 2,
      forwarded: 1,
      consecutive_forward_failures: 1,
      last_upstream_status: 500,
    })
  })

  it('turns degraded at the threshold and recovers on the next 2xx', () => {
    const counters = new LaneCounters(lane, 2)
    counters.recordForward(unreachable)
    expect(counters.snapshot().state).toBe('ok')
    counters.recordForward(upstream500)
    expect(counters.snapshot().state).toBe('degraded')
    counters.recordForward(forwarded)
    expect(counters.snapshot().state).toBe('ok')
  })

  it("keeps one lane's failures out of another lane's counters", () => {
    const a = new LaneCounters(lane, 1)
    const other = { ...lane, name: 'other', path: '/other' }
    const b = new LaneCounters(other, 1)
    a.recordForward(upstream500)
    expect(a.snapshot().state).toBe('degraded')
    expect(b.snapshot().state).toBe('ok')
    expect(b.snapshot().consecutive_forward_failures).toBe(0)
  })

  it('counts an internal fault in the lane that threw', () => {
    const counters = new LaneCounters(lane, 2)
    counters.recordInternalFailure()
    expect(counters.snapshot().consecutive_forward_failures).toBe(1)
  })
})

describe('starvation signals', () => {
  const twoRules = {
    ...lane,
    rules: [
      { type: 'label' as const, ids: [LABEL_ID] },
      { type: 'state' as const, ids: [STATE_ID] },
    ],
    starveAfter: 3,
    changedAt: null,
  }

  it('reports nothing before the signal window is reached', () => {
    const counters = new LaneCounters(twoRules, 5)
    counters.observe({ allow: false, unsatisfied: ['label'], fieldAbsent: [] })
    expect(counters.snapshot().state).toBe('ok')
    expect(counters.snapshot().rule_signals).toEqual([
      { type: 'label', ids_seen: 1, matched: 0 },
      // The delivery carried state_id and satisfied that rule; it was dropped for the label alone.
      { type: 'state', ids_seen: 1, matched: 1 },
    ])
  })

  it('names a stale rule once enough deliveries have carried the field without the id', () => {
    const counters = new LaneCounters(twoRules, 5)
    for (let i = 0; i < 3; i += 1) {
      counters.observe({ allow: false, unsatisfied: ['label'], fieldAbsent: [] })
    }
    const snapshot = counters.snapshot()
    expect(snapshot.state).toBe('stale')
    expect(snapshot.rule_signals).toEqual([
      { type: 'label', ids_seen: 3, matched: 0 },
      { type: 'state', ids_seen: 3, matched: 3 },
    ])
  })

  it('reports an unsatisfiable combination when each rule matches but never together', () => {
    const counters = new LaneCounters(twoRules, 5)
    for (let i = 0; i < 3; i += 1) {
      counters.observe({ allow: false, unsatisfied: ['label'], fieldAbsent: [] })
      counters.observe({ allow: false, unsatisfied: ['state'], fieldAbsent: [] })
    }
    const snapshot = counters.snapshot()
    expect(snapshot.state).toBe('unsatisfiable')
    expect(snapshot.rule_signals).toEqual([
      { type: 'label', ids_seen: 6, matched: 3 },
      { type: 'state', ids_seen: 6, matched: 3 },
    ])
  })

  it('does not flag a lane whose rules simply match rarely', () => {
    const counters = new LaneCounters(twoRules, 5)
    for (let i = 0; i < 3; i += 1) {
      counters.observe({ allow: false, unsatisfied: ['label'], fieldAbsent: [] })
      counters.observe({ allow: false, unsatisfied: ['state'], fieldAbsent: [] })
    }
    // Strict, but satisfiable: one delivery in six passes both rules.
    counters.observe({ allow: true, unsatisfied: [], fieldAbsent: [] })
    counters.recordForward(forwarded)
    expect(counters.snapshot().state).toBe('ok')
  })

  it('a field that never appears is reported as field-absent, not as a stale rule', () => {
    const counters = new LaneCounters({ ...twoRules, starveAfter: 2 }, 5)
    counters.observe({ allow: false, unsatisfied: [], fieldAbsent: ['state'] })
    counters.observe({ allow: false, unsatisfied: [], fieldAbsent: ['state'] })
    const snapshot = counters.snapshot()
    expect(snapshot.state).toBe('ok')
    expect(snapshot.field_absent_drops).toBe(2)
    expect(snapshot.rule_signals).toEqual([
      { type: 'label', ids_seen: 2, matched: 2 },
      { type: 'state', ids_seen: 0, matched: 0 },
    ])
  })

  it('a lane with no rules is never flagged', () => {
    const counters = new LaneCounters({ ...lane, rules: [], starveAfter: 1 }, 5)
    counters.observe(allowed())
    expect(counters.snapshot().state).toBe('ok')
    expect(counters.snapshot().rule_signals).toEqual([])
  })

  it('degraded outranks a stale rule', () => {
    const counters = new LaneCounters({ ...lane, starveAfter: 1 }, 1)
    counters.observe({ allow: false, unsatisfied: ['label'], fieldAbsent: [] })
    counters.recordForward(upstream500)
    expect(counters.snapshot().state).toBe('degraded')
  })
})
