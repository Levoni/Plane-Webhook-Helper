import { describe, expect, it } from 'vitest'

import type { CatalogSnapshot } from '../src/catalog.js'
import { LaneRegistry } from '../src/lane-registry.js'
import { DeliveryGuard } from '../src/guard.js'
import { DriftTracker } from '../src/lane-status.js'
import { captureLogger } from './helpers/captureLogger.js'
import { fakeClock } from './helpers/clock.js'
import { testConfig } from './helpers/testConfig.js'
import { GUNDLE_PATH, GUNDLE_URL, OPS_PATH, OPS_URL, testLane } from './helpers/testLanes.js'

const LABEL_ID = 'da2906b4-2183-48eb-b0d3-d445673f9940'

/** A catalog that is complete but knows nothing, so every condition is missing. */
const EMPTY_CATALOG: CatalogSnapshot = {
  complete: true,
  fetchedAtMs: 1,
  lastSuccessAtMs: 1,
  entries: { label: [], state: [], actor: [] },
  index: { label: new Set<string>(), state: new Set<string>(), actor: new Set<string>() },
  names: { label: new Map(), state: new Map(), actor: new Map() },
  error: null,
}

function registryWith(catalog: CatalogSnapshot | null = null) {
  const clock = fakeClock()
  const logger = captureLogger()
  const drift = new DriftTracker()
  const registry = new LaneRegistry(
    { config: testConfig(), logger: logger.logger, now: clock.now },
    drift,
    { current: () => catalog },
  )
  return { registry, clock, logger, drift }
}

describe('LaneRegistry.apply (FR-222, FR-233)', () => {
  it('resolves a lane by path and ignores the query string', () => {
    const { registry } = registryWith()
    registry.apply([testLane('gundle', GUNDLE_PATH, GUNDLE_URL)])
    expect(registry.resolve(`${GUNDLE_PATH}?x=1`)?.lane.name).toBe('gundle')
    expect(registry.resolve('/nope')).toBeUndefined()
  })

  it('keeps one guard and one counter set across an edit to the same lane id (AC-221)', () => {
    const { registry } = registryWith()
    const before = testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [LABEL_ID] }])
    registry.apply([before])
    const first = registry.resolve(GUNDLE_PATH)
    expect(first).toBeDefined()
    const renamed = { ...before, name: 'gundle-renamed', rules: [] }
    registry.apply([renamed])
    const second = registry.resolve(GUNDLE_PATH)
    expect(second?.guard).toBe(first?.guard)
    expect(second?.counters).toBe(first?.counters)
    expect(second?.guard).toBeInstanceOf(DeliveryGuard)
  })

  it('an edit that changes the path still keeps the live state (FR-233)', () => {
    const { registry } = registryWith()
    const before = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    registry.apply([before])
    const guard = registry.resolve(GUNDLE_PATH)?.guard
    registry.apply([{ ...before, path: OPS_PATH }])
    expect(registry.resolve(GUNDLE_PATH)).toBeUndefined()
    expect(registry.resolve(OPS_PATH)?.guard).toBe(guard)
  })

  it('a new lane starts with empty guard and counter state', () => {
    const { registry } = registryWith()
    registry.apply([testLane('gundle', GUNDLE_PATH, GUNDLE_URL)])
    expect(registry.resolve(GUNDLE_PATH)?.counters.snapshot().deliveries_seen).toBe(0)
  })

  it('a deleted lane drops its live state, and re-adding the same id starts fresh', () => {
    const { registry } = registryWith()
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    registry.apply([lane])
    const first = registry.resolve(GUNDLE_PATH)?.guard
    registry.remove(lane.id)
    expect(registry.resolve(GUNDLE_PATH)).toBeUndefined()
    registry.apply([lane])
    expect(registry.resolve(GUNDLE_PATH)?.guard).not.toBe(first)
  })

  it('an edit to one lane leaves another lane runtime identical (G5)', () => {
    const { registry } = registryWith()
    const a = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const b = testLane('ops', OPS_PATH, OPS_URL)
    registry.apply([a, b])
    const untouched = registry.resolve(GUNDLE_PATH)
    const edited = registry.resolve(OPS_PATH)
    registry.apply([a, { ...b, name: 'ops-2' }])
    // The runtime ENTRY object is replaced on every apply (that is what makes the
    // swap atomic), so what must survive is the state it points at: an edit to one
    // lane never rebuilds another lane's guard or counters.
    expect(registry.resolve(GUNDLE_PATH)?.guard).toBe(untouched?.guard)
    expect(registry.resolve(GUNDLE_PATH)?.counters).toBe(untouched?.counters)
    expect(registry.resolve(OPS_PATH)?.guard).toBe(edited?.guard)
  })

  it('the snapshot object is replaced wholesale, so an in-flight request keeps the old one (AC-213)', () => {
    const { registry } = registryWith()
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [LABEL_ID] }])
    registry.apply([lane])
    const held = registry.snapshot()
    const heldEntry = held.lanes[0]
    registry.apply([{ ...lane, rules: [] }])
    expect(heldEntry?.lane.rules).toHaveLength(1)
    expect(registry.snapshot().lanes[0]?.lane.rules).toHaveLength(0)
  })

  it('counters follow the edited rules, so starvation signals stay accurate (AC-223)', () => {
    const { registry } = registryWith()
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [LABEL_ID] }])
    registry.apply([lane])
    const counters = registry.resolve(GUNDLE_PATH)?.counters
    counters?.observe({ allow: false, unsatisfied: ['label'], fieldAbsent: [] })
    expect(counters?.snapshot().rule_signals[0]?.type).toBe('label')
    registry.apply([{ ...lane, rules: [{ type: 'state', ids: [LABEL_ID] }] }])
    expect(registry.resolve(GUNDLE_PATH)?.counters.snapshot().rule_signals[0]?.type).toBe('state')
  })

  it('resetting drift on a rules change clears needs-attention (FR-220)', () => {
    const { registry } = registryWith(EMPTY_CATALOG)
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [LABEL_ID] }])
    registry.apply([lane])
    registry.applyStatuses()
    registry.applyStatuses()
    expect(registry.resolve(GUNDLE_PATH)?.status).toBe('needs-attention')
    registry.apply([{ ...lane, rules: [] }])
    expect(registry.resolve(GUNDLE_PATH)?.status).toBe('ok')
  })

  it('logs one warning when a lane enters needs-attention, not one per refresh (§15)', () => {
    const { registry, logger } = registryWith(EMPTY_CATALOG)
    registry.apply([
      testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [LABEL_ID] }]),
    ])
    for (let refresh = 0; refresh < 4; refresh += 1) registry.applyStatuses()
    const warnings = logger.warnLines.filter((line) => line.message === 'lane-needs-attention')
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatchObject({ lane: 'gundle', kind: 'label' })
  })

  it('carries no guard or dedup state into a restarted process (FR-226)', () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const first = registryWith(null)
    first.registry.apply([lane])
    // A restarted process rebuilds the registry from the store alone, so the
    // persisted lane definition must not drag any delivery state with it.
    const restarted = registryWith(null)
    restarted.registry.apply([lane])
    const fresh = restarted.registry.resolve(lane.path)
    expect(fresh?.lane).toEqual(lane)
    expect(fresh?.counters.snapshot().deliveries_seen).toBe(0)
    expect(fresh?.guard.snapshot()).toEqual({
      forwarded: 0,
      evictions: 0,
      held: {
        'unsupported-shape': 0,
        'event-id-unusable': 0,
        'actor-unknown': 0,
        'ticket-unknown': 0,
        'actor-suppressed': 0,
        'duplicate-event': 0,
        'quiet-window': 0,
      },
    })
  })
})
