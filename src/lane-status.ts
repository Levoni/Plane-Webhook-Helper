import type { CatalogKind, CatalogSnapshot } from './catalog.js'
import type { Lane, LaneRule } from './lanes.js'

/**
 * FR-217: whether a lane's conditions still refer to things that exist in Plane.
 *
 * This is NOT the starvation verdict in src/lane-state.ts (`stale`,
 * `unsatisfiable`), which asks "does this rule ever match in practice". Spec §7.1
 * requires the two to stay distinct in code and in the health body, so this type
 * has its own name and its own health key (`status`, not `state`).
 */
export type LaneStatus = 'ok' | 'needs-attention' | 'unverified'

export interface MissingCondition {
  kind: CatalogKind
  ids: string[]
}

export interface LaneStatusResult {
  laneId: string
  status: LaneStatus
  /** Conditions absent from `REQUIRED_COMPLETE_REFRESHES` complete catalogs: the lane stops forwarding. */
  missing: MissingCondition[]
  /** Absent from one complete catalog: visible to the operator, still forwarding (§14 detection latency). */
  pending: MissingCondition[]
}

/** D11: one incomplete or partial read must never be read as a deletion. */
export const REQUIRED_COMPLETE_REFRESHES = 2

function key(laneId: string, kind: CatalogKind, id: string): string {
  return `${laneId}|${kind}|${id}`
}

function unverified(lane: Lane): LaneStatusResult {
  return {
    laneId: lane.id,
    status: lane.rules.length === 0 ? 'ok' : 'unverified',
    missing: [],
    pending: [],
  }
}

/**
 * Stateful across refreshes, because the rule is about CONSECUTIVE complete
 * refreshes. It is in-memory only, like the guard and the counters: a restart
 * starts the count over, which is the safe direction (§14).
 */
export class DriftTracker {
  private readonly misses = new Map<string, number>()

  evaluate(lanes: Lane[], snapshot: CatalogSnapshot | null): LaneStatusResult[] {
    return this.judgeAll(lanes, snapshot, true)
  }

  /**
   * The same verdict, without advancing or clearing any count. A lane save is not
   * a catalog refresh, and FR-217 counts CONSECUTIVE REFRESHES — so re-publishing
   * statuses after a save must not tip a lane over the threshold by itself.
   */
  peek(lanes: Lane[], snapshot: CatalogSnapshot | null): LaneStatusResult[] {
    return this.judgeAll(lanes, snapshot, false)
  }

  private judgeAll(
    lanes: Lane[],
    snapshot: CatalogSnapshot | null,
    count: boolean,
  ): LaneStatusResult[] {
    // FR-219: a failed or partial read keeps matching on saved identifiers and
    // never advances a count. A lane with no conditions has nothing to verify.
    if (snapshot === null || !snapshot.complete) {
      return lanes.map(unverified)
    }
    return lanes.map((lane) => this.judge(lane, snapshot, count))
  }

  /** FR-220: a corrected or deleted condition starts from zero. */
  forget(laneId: string): void {
    const prefix = `${laneId}|`
    for (const at of [...this.misses.keys()]) {
      if (at.startsWith(prefix)) this.misses.delete(at)
    }
  }

  private judge(lane: Lane, snapshot: CatalogSnapshot, count: boolean): LaneStatusResult {
    const current = new Set<string>()
    const verdicts = lane.rules.map((rule) => this.judgeRule(lane, rule, snapshot, count, current))
    if (count) this.prune(lane, current)
    return {
      laneId: lane.id,
      status: verdicts.some((verdict) => verdict.absent.length > 0) ? 'needs-attention' : 'ok',
      missing: verdicts
        .filter((verdict) => verdict.absent.length > 0)
        .map((verdict) => ({ kind: verdict.kind, ids: verdict.absent })),
      pending: verdicts
        .filter((verdict) => verdict.waiting.length > 0)
        .map((verdict) => ({ kind: verdict.kind, ids: verdict.waiting })),
    }
  }

  /** One rule's verdict: which of its ids are gone, and which are only one refresh from gone. */
  private judgeRule(
    lane: Lane,
    rule: LaneRule,
    snapshot: CatalogSnapshot,
    count: boolean,
    current: Set<string>,
  ): { kind: CatalogKind; absent: string[]; waiting: string[] } {
    const absent: string[] = []
    const waiting: string[] = []
    for (const id of rule.ids) {
      const at = key(lane.id, rule.type, id)
      current.add(at)
      if (snapshot.index[rule.type].has(id)) {
        if (count) this.misses.delete(at)
        continue
      }
      const hits = (this.misses.get(at) ?? 0) + 1
      if (count) this.misses.set(at, hits)
      if (hits >= REQUIRED_COMPLETE_REFRESHES) absent.push(id)
      else waiting.push(id)
    }
    return { kind: rule.type, absent, waiting }
  }

  /**
   * An id the operator removed from a lane stops being a condition, so its count
   * must go with it: otherwise a stale count sits there and tips the lane over
   * the next time that id reappears in the rules.
   */
  private prune(lane: Lane, current: Set<string>): void {
    const prefix = `${lane.id}|`
    for (const at of this.misses.keys()) {
      if (at.startsWith(prefix) && !current.has(at)) this.misses.delete(at)
    }
  }
}
