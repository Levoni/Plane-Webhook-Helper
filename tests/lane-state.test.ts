import { describe, expect, it } from 'vitest'

import { LaneCounters } from '../src/lane-state.js'
import type { ForwardResult } from '../src/forwarder.js'
import type { RuleDecision } from '../src/rules.js'

const lane = {
  name: 'gundle',
  path: '/plane/gundle',
  planeSecret: 'a-secret-at-least-sixteen-chars',
  openHandsUrl: 'https://openhands.test/api/automation/v1/events/org-1/gundle',
  openHandsSecret: 'a-secret-at-least-sixteen-chars',
  rules: [{ type: 'label' as const, ids: ['e83ec99c-862c-4625-8365-058b4b8ff589'] }],
  starveAfter: 20,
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
