import { describe, expect, it } from 'vitest'

import type { CatalogSnapshot } from '../src/catalog.js'
import { DriftTracker, REQUIRED_COMPLETE_REFRESHES } from '../src/lane-status.js'
import type { Lane, LaneRule } from '../src/lanes.js'
import { GUNDLE_PATH, GUNDLE_URL, testLane } from './helpers/testLanes.js'

const LABEL_ID = 'da2906b4-2183-48eb-b0d3-d445673f9940'
const OTHER_ID = '11111111-1111-4111-8111-111111111111'

/**
 * A lane is identified by its id, and the count is keyed by that id — so a test
 * that wants several refreshes of the SAME lane must build the lane once and
 * reuse it. Building it per refresh would test a different lane every time.
 */
function laneWith(...ids: string[]): Lane {
  const rules: LaneRule[] = ids.length === 0 ? [] : [{ type: 'label', ids }]
  return testLane('gundle', GUNDLE_PATH, GUNDLE_URL, rules)
}

function catalogWith(ids: string[]): CatalogSnapshot {
  return {
    complete: true,
    fetchedAtMs: 1,
    lastSuccessAtMs: 1,
    entries: { label: ids.map((id) => ({ id, name: id })), state: [], actor: [] },
    index: { label: new Set(ids), state: new Set<string>(), actor: new Set<string>() },
    names: { label: new Map(), state: new Map(), actor: new Map() },
    error: null,
  }
}

const incomplete: CatalogSnapshot = { ...catalogWith([]), complete: false, error: 'timeout' }

/** Runs `times` complete refreshes over the same lanes, so a test can state how many it wants. */
function refreshes(
  tracker: DriftTracker,
  lanes: Lane[],
  snapshot: CatalogSnapshot,
  times: number,
): void {
  for (let refresh = 0; refresh < times; refresh += 1) {
    tracker.evaluate(lanes, snapshot)
  }
}

describe('DriftTracker (FR-217, AC-220)', () => {
  it('marks a lane unverified when no catalog has ever been read (A3)', () => {
    const tracker = new DriftTracker()
    expect(tracker.evaluate([laneWith(LABEL_ID)], null)[0]?.status).toBe('unverified')
  })

  it('leaves a lane with no conditions ok without a catalog — there is nothing to verify', () => {
    const tracker = new DriftTracker()
    expect(tracker.evaluate([laneWith()], null)[0]?.status).toBe('ok')
  })

  it('does not mark needs-attention after ONE complete refresh missing the id', () => {
    const tracker = new DriftTracker()
    const result = tracker.evaluate([laneWith(LABEL_ID)], catalogWith([]))[0]
    expect(result?.status).toBe('ok')
    expect(result?.pending).toEqual([{ kind: 'label', ids: [LABEL_ID] }])
  })

  it('marks needs-attention on the second consecutive complete refresh, naming the kind and id', () => {
    const tracker = new DriftTracker()
    const lane = laneWith(LABEL_ID)
    refreshes(tracker, [lane], catalogWith([]), REQUIRED_COMPLETE_REFRESHES)
    const result = tracker.evaluate([lane], catalogWith([]))[0]
    expect(result?.status).toBe('needs-attention')
    expect(result?.missing).toEqual([{ kind: 'label', ids: [LABEL_ID] }])
  })

  it('does not reach needs-attention across a NON-consecutive gap (FR-217, D11)', () => {
    const tracker = new DriftTracker()
    const lane = laneWith(LABEL_ID)
    tracker.evaluate([lane], catalogWith([]))
    tracker.evaluate([lane], catalogWith([LABEL_ID]))
    const result = tracker.evaluate([lane], catalogWith([]))[0]
    expect(result?.status).toBe('ok')
    expect(result?.pending).toHaveLength(1)
  })

  it('an incomplete refresh neither advances the count nor clears it (AC-219)', () => {
    const tracker = new DriftTracker()
    const lane = laneWith(LABEL_ID)
    tracker.evaluate([lane], catalogWith([]))
    const during = tracker.evaluate([lane], incomplete)[0]
    expect(during?.status).toBe('unverified')
    expect(during?.missing).toEqual([])
    const after = tracker.evaluate([lane], catalogWith([]))[0]
    expect(after?.status).toBe('needs-attention')
  })

  it('a refresh that never saw the field at all still counts, because the catalog is the authority', () => {
    const tracker = new DriftTracker()
    const lane = laneWith(LABEL_ID)
    refreshes(tracker, [lane], catalogWith([OTHER_ID]), REQUIRED_COMPLETE_REFRESHES)
    expect(tracker.evaluate([lane], catalogWith([OTHER_ID]))[0]?.status).toBe('needs-attention')
  })

  it('clears the count when the identifier comes back (FR-220 recovery)', () => {
    const tracker = new DriftTracker()
    const lane = laneWith(LABEL_ID)
    tracker.evaluate([lane], catalogWith([]))
    tracker.evaluate([lane], catalogWith([LABEL_ID]))
    expect(tracker.evaluate([lane], catalogWith([]))[0]?.status).toBe('ok')
  })

  it('forget() resets the lane, so a corrected condition starts clean (FR-220)', () => {
    const tracker = new DriftTracker()
    const lane = laneWith(LABEL_ID)
    refreshes(tracker, [lane], catalogWith([]), REQUIRED_COMPLETE_REFRESHES)
    tracker.forget(lane.id)
    expect(tracker.evaluate([lane], catalogWith([]))[0]?.status).toBe('ok')
  })

  it('peek() gives the same verdict as evaluate() but never advances the count', () => {
    const tracker = new DriftTracker()
    const lane = laneWith(LABEL_ID)
    expect(tracker.peek([lane], catalogWith([]))[0]?.status).toBe('ok')
    expect(tracker.peek([lane], catalogWith([]))[0]?.pending).toHaveLength(1)
    // A lane save calls peek. The refreshes the operator never had still have to
    // happen before the lane is marked (FR-217 counts refreshes, not saves).
    tracker.evaluate([lane], catalogWith([]))
    expect(tracker.evaluate([lane], catalogWith([]))[0]?.status).toBe('needs-attention')
  })

  it('peek() does not clear a count when the id is present', () => {
    const tracker = new DriftTracker()
    const lane = laneWith(LABEL_ID)
    tracker.evaluate([lane], catalogWith([]))
    tracker.peek([lane], catalogWith([LABEL_ID]))
    expect(tracker.evaluate([lane], catalogWith([]))[0]?.status).toBe('needs-attention')
  })

  it('names the rule kind, so a deleted state is not reported as a label', () => {
    const tracker = new DriftTracker()
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'state', ids: [LABEL_ID] }])
    refreshes(tracker, [lane], catalogWith([]), REQUIRED_COMPLETE_REFRESHES)
    expect(tracker.evaluate([lane], catalogWith([]))[0]?.missing).toEqual([
      { kind: 'state', ids: [LABEL_ID] },
    ])
  })

  it('reports each rule separately, and only the ids that went missing', () => {
    const tracker = new DriftTracker()
    const rules: LaneRule[] = [
      { type: 'label', ids: [LABEL_ID, OTHER_ID] },
      { type: 'actor', ids: [OTHER_ID] },
    ]
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL, rules)
    // The catalog knows LABEL_ID as a label and has never heard of OTHER_ID under
    // either kind, so both rules report it — each under its own kind.
    const present: CatalogSnapshot = {
      ...catalogWith([LABEL_ID]),
      index: { label: new Set([LABEL_ID]), state: new Set<string>(), actor: new Set<string>() },
    }
    refreshes(tracker, [lane], present, REQUIRED_COMPLETE_REFRESHES)
    const result = tracker.evaluate([lane], present)[0]
    expect(result?.missing).toEqual([
      { kind: 'label', ids: [OTHER_ID] },
      { kind: 'actor', ids: [OTHER_ID] },
    ])
    expect(result?.pending).toEqual([])
  })

  it('stops counting an id the operator removed from the lane, so re-adding it starts clean', () => {
    const tracker = new DriftTracker()
    const lane = laneWith(LABEL_ID)
    const edited: Lane = { ...lane, rules: [{ type: 'label', ids: [OTHER_ID] }] }
    tracker.evaluate([lane], catalogWith([]))
    tracker.evaluate([edited], catalogWith([]))
    // LABEL_ID is no longer a condition of this lane, so its count must not
    // still be sitting there waiting to tip over on the next refresh.
    const result = tracker.evaluate([lane], catalogWith([]))[0]
    expect(result?.status).toBe('ok')
    expect(result?.pending).toEqual([{ kind: 'label', ids: [LABEL_ID] }])
  })

  it('tracks each lane separately', () => {
    const tracker = new DriftTracker()
    const a = testLane('a', '/plane/a', 'http://upstream.test/api/automation/v1/events/org/a', [
      { type: 'label', ids: [LABEL_ID] },
    ])
    const b = testLane('b', '/plane/b', 'http://upstream.test/api/automation/v1/events/org/b', [
      { type: 'label', ids: [OTHER_ID] },
    ])
    refreshes(tracker, [a, b], catalogWith([OTHER_ID]), REQUIRED_COMPLETE_REFRESHES)
    const results = tracker.evaluate([a, b], catalogWith([OTHER_ID]))
    expect(results[0]?.status).toBe('needs-attention')
    expect(results[1]?.status).toBe('ok')
  })
})
