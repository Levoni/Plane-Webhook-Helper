import { describe, expect, it } from 'vitest'

import { DeliveryGuard } from '../src/guard.js'
import { testLaneConfig, TEST_AGENT_ID } from './helpers/testConfig.js'
import { captureLogger } from './helpers/captureLogger.js'
import { fakeClock } from './helpers/clock.js'
import { LABEL_A, TICKET_A, TICKET_B, TICKET_C, v2 } from './helpers/v2payload.js'

function harness(overrides: Parameters<typeof testLaneConfig>[0] = {}) {
  const clock = fakeClock()
  const guard = new DeliveryGuard(testLaneConfig(overrides), clock.now)
  return { guard, clock }
}

describe('FR-111 / AC-124: the fixed rule order decides which reason is reported', () => {
  it('AC-122: a Shape-B envelope is unsupported-shape', () => {
    const { guard } = harness()
    const shapeB = { event: 'issue', action: 'updated', data: { id: TICKET_A } }
    expect(guard.evaluate(shapeB)).toMatchObject({ outcome: 'hold', reason: 'unsupported-shape' })
  })

  it('AC-131: an entity_type outside {issue, issue_label} is unsupported-shape', () => {
    const { guard } = harness()
    expect(guard.evaluate(v2({ entity_type: 'issue_comment' }))).toMatchObject({
      reason: 'unsupported-shape',
    })
  })

  it('AC-123: each unusable event_id is event-id-unusable', () => {
    const { guard } = harness()
    for (const event_id of [null, 42, '', '   ', 'x'.repeat(256)]) {
      expect(guard.evaluate(v2({ event_id: event_id as string | null }))).toMatchObject({
        outcome: 'hold',
        reason: 'event-id-unusable',
      })
    }
    const absent = v2({})
    delete absent.event_id
    expect(guard.evaluate(absent)).toMatchObject({ reason: 'event-id-unusable' })
  })

  it('AC-108: each unusable actor is actor-unknown', () => {
    const { guard } = harness()
    for (const actor of [null, 42, '', '   ']) {
      expect(guard.evaluate(v2({ actor: actor as string | null }))).toMatchObject({
        outcome: 'hold',
        reason: 'actor-unknown',
      })
    }
    const absent = v2({})
    delete (absent.data as Record<string, unknown>).updated_by_id
    expect(guard.evaluate(absent)).toMatchObject({ reason: 'actor-unknown' })
  })

  it('AC-109: each unusable ticket id is ticket-unknown', () => {
    const { guard } = harness()
    for (const ticket of [null, 42, '', '   ']) {
      expect(guard.evaluate(v2({ ticket: ticket as string | null }))).toMatchObject({
        outcome: 'hold',
        reason: 'ticket-unknown',
      })
    }
  })

  it('AC-105: a Levon-Agent change is actor-suppressed', () => {
    const { guard } = harness()
    expect(guard.evaluate(v2({ actor: TEST_AGENT_ID }))).toMatchObject({
      outcome: 'hold',
      reason: 'actor-suppressed',
    })
  })

  it('AC-124: every collision pair reports the earlier rule', () => {
    const pairs: [string, Record<string, unknown>][] = [
      ['suppressed actor + already seen', v2({ event_id: 'dup', actor: TEST_AGENT_ID })],
      ['unknown actor + unknown ticket', v2({ actor: null, ticket: null })],
      ['unusable event_id + unknown actor', v2({ event_id: '', actor: null })],
      ['non-v2 envelope + anything', { event: 'issue', data: { id: TICKET_A } }],
    ]
    const expected = ['actor-suppressed', 'actor-unknown', 'event-id-unusable', 'unsupported-shape']
    for (const [index, [label, payload]] of pairs.entries()) {
      const { guard } = harness()
      guard.evaluate(payload)
      expect(guard.evaluate(payload), label).toMatchObject({ reason: expected[index] })
    }
  })

  it('AC-124: unknown ticket + already seen is ticket-unknown, not duplicate-event', () => {
    const { guard } = harness()
    const unknownTicket = v2({ event_id: 'shared', ticket: null })
    expect(guard.evaluate(unknownTicket)).toMatchObject({ reason: 'ticket-unknown' })
    expect(guard.evaluate(v2({ event_id: 'shared' }))).toMatchObject({ reason: 'duplicate-event' })
    expect(guard.evaluate(unknownTicket)).toMatchObject({ reason: 'ticket-unknown' })
  })
})

describe('FR-101 / FR-102: the seen-event store', () => {
  it('AC-101: the second delivery of an event_id is duplicate-event', () => {
    const { guard } = harness()
    expect(guard.evaluate(v2({ event_id: 'e1' })).outcome).toBe('forward')
    expect(guard.evaluate(v2({ event_id: 'e1' }))).toMatchObject({ reason: 'duplicate-event' })
  })

  it('AC-127: an entry older than DEDUP_TTL_MS is gone', () => {
    const { guard, clock } = harness()
    expect(guard.evaluate(v2({ event_id: 'e1' })).outcome).toBe('forward')
    clock.advance(testLaneConfig().dedupTtlMs - 1)
    expect(guard.evaluate(v2({ event_id: 'e1' }))).toMatchObject({ reason: 'duplicate-event' })
    clock.advance(2)
    expect(guard.evaluate(v2({ event_id: 'e1' })).outcome).toBe('forward')
  })

  it('FR-102(a): a held-back delivery records its event_id with the hold reason', () => {
    const { guard } = harness()
    guard.evaluate(v2({ event_id: 'held', actor: TEST_AGENT_ID }))
    expect(guard.debugEntry('held')).toMatchObject({ disposition: 'held:actor-suppressed' })
  })

  it('AC-107: a duplicate does not refresh the seen entry', () => {
    const { guard, clock } = harness()
    guard.evaluate(v2({ event_id: 'e1' }))
    const expires = guard.debugEntry('e1')?.expiresAtMs
    clock.advance(60_000)
    guard.evaluate(v2({ event_id: 'e1' }))
    expect(guard.debugEntry('e1')?.expiresAtMs).toBe(expires)
  })

  it('AC-129: an entry stamped in the future is treated as expired (FR-125)', () => {
    const { guard, clock } = harness()
    guard.evaluate(v2({ event_id: 'e1' }))
    clock.set(clock.nowMs() - testLaneConfig().dedupTtlMs - 1)
    expect(guard.evaluate(v2({ event_id: 'e1' })).outcome).toBe('forward')
  })

  it('Spec §7 steps 1-2 write no state', () => {
    const { guard } = harness()
    guard.evaluate({ event: 'issue', data: { id: TICKET_A } })
    guard.evaluate(v2({ event_id: '' }))
    expect(guard.debugEntry('')).toBeUndefined()
    expect(guard.evaluate(v2({ event_id: 'e9' })).outcome).toBe('forward')
  })
})

describe('FR-124: label deliveries key on data.id, not entity_id', () => {
  it('an issue_label delivery is eligible', () => {
    const { guard } = harness()
    expect(guard.evaluate(v2({ entity_type: 'issue_label', entity_id: LABEL_A })).outcome).toBe(
      'forward',
    )
  })

  it('AC-104: two tickets are independent', () => {
    const { guard } = harness()
    expect(guard.evaluate(v2({ event_id: 'e1', ticket: TICKET_A })).outcome).toBe('forward')
    expect(guard.evaluate(v2({ event_id: 'e2', ticket: TICKET_B })).outcome).toBe('forward')
  })
})

describe('FR-103 / AC-102: the per-ticket quiet window', () => {
  it('the first change forwards and the next two inside the window are held', () => {
    const { guard, clock } = harness()
    expect(guard.evaluate(v2({ event_id: 'e1' })).outcome).toBe('forward')
    clock.advance(8_000)
    expect(guard.evaluate(v2({ event_id: 'e2' }))).toMatchObject({
      outcome: 'hold',
      reason: 'quiet-window',
    })
    clock.advance(12_000)
    expect(guard.evaluate(v2({ event_id: 'e3' }))).toMatchObject({ reason: 'quiet-window' })
  })

  it('AC-103: after the window the next change forwards and opens a new one', () => {
    const { guard, clock } = harness()
    guard.evaluate(v2({ event_id: 'e1' }))
    clock.advance(testLaneConfig().quietWindowMs - 1)
    expect(guard.evaluate(v2({ event_id: 'e2' }))).toMatchObject({ reason: 'quiet-window' })
    clock.advance(2)
    expect(guard.evaluate(v2({ event_id: 'e3' })).outcome).toBe('forward')
    expect(guard.evaluate(v2({ event_id: 'e4' }))).toMatchObject({ reason: 'quiet-window' })
  })

  it('AC-106 / FR-110: a suppressed change opens no window, so a human change forwards', () => {
    const { guard } = harness()
    guard.evaluate(v2({ event_id: 'e1', actor: TEST_AGENT_ID }))
    expect(guard.evaluate(v2({ event_id: 'e2' })).outcome).toBe('forward')
  })

  it('FR-110: a duplicate opens no window', () => {
    const { guard, clock } = harness()
    guard.evaluate(v2({ event_id: 'e1' }))
    clock.advance(testLaneConfig().quietWindowMs + 1)
    guard.evaluate(v2({ event_id: 'e1' }))
    expect(guard.evaluate(v2({ event_id: 'e2' })).outcome).toBe('forward')
  })

  it('AC-111: a quiet-window hold reports the window it hit', () => {
    const { guard, clock } = harness()
    guard.evaluate(v2({ event_id: 'opener' }))
    clock.advance(5_000)
    const decision = guard.evaluate(v2({ event_id: 'late' }))
    expect(decision.windowExpiresAt?.getTime()).toBe(
      clock.nowMs() + testLaneConfig().quietWindowMs - 5_000,
    )
    expect(decision.triggerEventId).toBe('opener')
  })

  it('AC-125: a label delivery and an issue delivery share one ticket window', () => {
    const { guard } = harness()
    expect(guard.evaluate(v2({ event_id: 'e1' })).outcome).toBe('forward')
    expect(
      guard.evaluate(v2({ event_id: 'e2', entity_type: 'issue_label', entity_id: LABEL_A })),
    ).toMatchObject({ reason: 'quiet-window' })
  })

  it('AC-130: workitem.created forwards, opens a window, and falls back to created_by_id', () => {
    const { guard } = harness()
    expect(
      guard.evaluate(v2({ event: 'workitem.created', event_id: 'c1', actor: null })).outcome,
    ).toBe('forward')
    expect(guard.evaluate(v2({ event: 'workitem.created', event_id: 'c2' }))).toMatchObject({
      reason: 'quiet-window',
    })
    expect(
      guard.evaluate(v2({ event: 'workitem.updated', event_id: 'u1', actor: null })),
    ).toMatchObject({ reason: 'actor-unknown' })
  })

  it('AC-129: a backward clock step closes an open window (FR-125)', () => {
    const { guard, clock } = harness()
    guard.evaluate(v2({ event_id: 'e1' }))
    clock.set(clock.nowMs() - testLaneConfig().quietWindowMs - 1)
    expect(guard.evaluate(v2({ event_id: 'e2' })).outcome).toBe('forward')
  })
})

describe('FR-105 / AC-126: a failed forward gives its state back', () => {
  it('retract clears the seen entry, so a retry forwards again', () => {
    const { guard } = harness()
    const decision = guard.evaluate(v2({ event_id: 'e1' }))
    expect(guard.evaluate(v2({ event_id: 'e1' }))).toMatchObject({ reason: 'duplicate-event' })
    decision.retract()
    expect(guard.debugEntry('e1')).toBeUndefined()
    expect(guard.evaluate(v2({ event_id: 'e1' })).outcome).toBe('forward')
  })

  it('retract clears the window this event opened', () => {
    const { guard } = harness()
    const decision = guard.evaluate(v2({ event_id: 'e1' }))
    decision.retract()
    expect(guard.evaluate(v2({ event_id: 'e2' })).outcome).toBe('forward')
  })

  it('retract does not close a window another event owns', () => {
    const { guard, clock } = harness()
    const first = guard.evaluate(v2({ event_id: 'e1' }))
    clock.advance(testLaneConfig().quietWindowMs + 1)
    const second = guard.evaluate(v2({ event_id: 'e2' }))
    first.retract()
    expect(guard.evaluate(v2({ event_id: 'e3' }))).toMatchObject({ reason: 'quiet-window' })
    // A different ticket is unaffected — and it needs its own event_id, because
    // 'e3' is already recorded as seen.
    second.commit()
    expect(guard.evaluate(v2({ event_id: 'e4', ticket: TICKET_B })).outcome).toBe('forward')
  })

  it('commit leaves the state in place', () => {
    const { guard } = harness()
    guard.evaluate(v2({ event_id: 'e1' })).commit()
    expect(guard.evaluate(v2({ event_id: 'e1' }))).toMatchObject({ reason: 'duplicate-event' })
  })
})

describe('FR-117 / AC-115: the seen-event cap', () => {
  it('evicts the oldest entries by first_seen_at and keeps answering', () => {
    const { guard, clock } = harness({ guardMaxEntries: 3 })
    for (const event_id of ['e1', 'e2', 'e3']) {
      guard.evaluate(v2({ event_id, ticket: TICKET_C }))
      clock.advance(1)
    }
    guard.evaluate(v2({ event_id: 'e4', ticket: TICKET_C }))
    expect(guard.debugEntry('e1')).toBeUndefined()
    expect(guard.debugEntry('e4')).toBeDefined()
    // The evicted event_id is forwarded again: the cap is a memory bound, not a rule.
    clock.advance(testLaneConfig().quietWindowMs + 1)
    expect(guard.evaluate(v2({ event_id: 'e1', ticket: TICKET_C })).outcome).toBe('forward')
  })

  it('logs one guard-eviction line with evicted_count and cap', () => {
    const clock = fakeClock()
    const captured = captureLogger()
    const guard = new DeliveryGuard(
      testLaneConfig({ guardMaxEntries: 2 }),
      clock.now,
      captured.logger,
    )
    for (const event_id of ['e1', 'e2', 'e3']) guard.evaluate(v2({ event_id }))
    expect(captured.warnLines.filter((line) => line.message === 'guard-eviction')).toEqual([
      { level: 'warn', message: 'guard-eviction', evicted_count: 1, cap: 2 },
    ])
  })

  it('FR-115: a lanes deployment names the lane that is losing dedup state', () => {
    // Each lane owns a guard, so cap thrashing is a per-lane problem: an operator
    // reading guard-eviction has to know which lane to resize.
    const clock = fakeClock()
    const captured = captureLogger()
    const guard = new DeliveryGuard(
      testLaneConfig({ guardMaxEntries: 2 }),
      clock.now,
      captured.logger,
      'gundle',
    )
    for (const event_id of ['e1', 'e2', 'e3']) guard.evaluate(v2({ event_id }))
    expect(captured.warnLines.filter((line) => line.message === 'guard-eviction')).toEqual([
      { level: 'warn', message: 'guard-eviction', evicted_count: 1, cap: 2, lane: 'gundle' },
    ])
  })

  it('FR-117: the seen cap never evicts an unexpired window', () => {
    const { guard } = harness({ guardMaxEntries: 1 })
    guard.evaluate(v2({ event_id: 'e1', ticket: TICKET_A }))
    guard.evaluate(v2({ event_id: 'e2', ticket: TICKET_B }))
    expect(guard.evaluate(v2({ event_id: 'e3', ticket: TICKET_A }))).toMatchObject({
      reason: 'quiet-window',
    })
  })
})

describe('FR-120 / AC-116: guard counters', () => {
  it('counts forwards that were committed, holds per reason, and evictions', () => {
    const { guard, clock } = harness({ guardMaxEntries: 2 })
    const afterWindow = () => clock.advance(testLaneConfig().quietWindowMs + 1)
    guard.evaluate(v2({ event_id: 'e1' })).commit()
    afterWindow()
    guard.evaluate(v2({ event_id: 'e2' })) // forwarded, but never committed
    guard.evaluate(v2({ event_id: 'e2' })).retract() // duplicate-event hold
    afterWindow()
    guard.evaluate(v2({ event_id: 'e3', actor: TEST_AGENT_ID }))
    afterWindow()
    guard.evaluate(v2({ event_id: 'e4' }))
    afterWindow()
    guard.evaluate(v2({ event_id: 'e5' }))
    expect(guard.snapshot()).toEqual({
      forwarded: 1,
      held: {
        'unsupported-shape': 0,
        'event-id-unusable': 0,
        'actor-unknown': 0,
        'ticket-unknown': 0,
        'actor-suppressed': 1,
        'duplicate-event': 1,
        'quiet-window': 0,
      },
      evictions: 3,
    })
  })

  it('counters are cumulative and never make the guard look unhealthy', () => {
    const { guard } = harness()
    guard.evaluate(v2({ actor: TEST_AGENT_ID }))
    expect(guard.snapshot().held['actor-suppressed']).toBe(1)
    guard.evaluate(v2({ actor: TEST_AGENT_ID, event_id: 'other' }))
    expect(guard.snapshot().held['actor-suppressed']).toBe(2)
  })
})

describe('QA: memory bounds and eviction order', () => {
  const TICKET_D = '2b9d4e73-05af-4c1d-9f84-6d1c0e7b5a92'

  it('FR-117 / Spec §13: expired windows are reclaimed by unrelated traffic', () => {
    const { guard, clock } = harness()
    for (const [event_id, ticket] of [
      ['w1', TICKET_A],
      ['w2', TICKET_B],
      ['w3', TICKET_C],
    ] as const) {
      expect(guard.evaluate(v2({ event_id, ticket })).outcome).toBe('forward')
    }
    expect(guard.debugWindows()).toHaveLength(3)
    clock.advance(testLaneConfig().quietWindowMs + 1)
    // A delivery on a fourth ticket reclaims the three expired windows. Without the
    // sweep the map converges on one entry per ticket ever touched.
    guard.evaluate(v2({ event_id: 'w4', ticket: TICKET_D }))
    expect(guard.debugWindows()).toEqual([TICKET_D])
  })

  it('FR-117: the sweep never closes a window that is still open', () => {
    const { guard, clock } = harness()
    guard.evaluate(v2({ event_id: 'w1', ticket: TICKET_A }))
    clock.advance(testLaneConfig().quietWindowMs - 1)
    guard.evaluate(v2({ event_id: 'w2', ticket: TICKET_B }))
    expect(guard.debugWindows().sort()).toEqual([TICKET_A, TICKET_B].sort())
    expect(guard.evaluate(v2({ event_id: 'w3', ticket: TICKET_A }))).toMatchObject({
      reason: 'quiet-window',
    })
  })

  it('AC-115: eviction follows first_seen_at even when insertion order disagrees', () => {
    const { guard, clock } = harness({ guardMaxEntries: 3 })
    guard.evaluate(v2({ event_id: 'e1', ticket: TICKET_C }))
    clock.advance(1_000)
    guard.evaluate(v2({ event_id: 'e2', ticket: TICKET_C }))
    clock.advance(1_000)
    guard.evaluate(v2({ event_id: 'e3', ticket: TICKET_C }))
    // A backward clock step (AC-129) makes the entry inserted last the oldest by
    // first_seen_at, so insertion order and age order now disagree.
    clock.set(clock.nowMs() - 5_000)
    guard.evaluate(v2({ event_id: 'e4', ticket: TICKET_C }))
    expect(guard.debugEntry('e4')).toBeUndefined()
    expect(guard.debugEntry('e1')).toBeDefined()
    expect(guard.snapshot().evictions).toBe(1)
  })
})
