import type { CatalogSnapshot } from './catalog.js'
import type { HandlerConfig } from './config.js'
import type { Guard } from './guard.js'
import { DeliveryGuard } from './guard.js'
import { LaneCounters } from './lane-state.js'
import type { LaneStatus, MissingCondition } from './lane-status.js'
import { DriftTracker } from './lane-status.js'
import type { Lane } from './lanes.js'
import { configFor } from './lanes.js'
import type { Logger } from './logging.js'

/** One lane as the delivery path sees it: its definition plus the state that outlives an edit. */
export interface LaneRuntime {
  lane: Lane
  guard: Guard
  counters: LaneCounters
  status: LaneStatus
  missing: MissingCondition[]
  pending: MissingCondition[]
}

/**
 * FR-222: an immutable snapshot. A save builds a new one and swaps it in a single
 * assignment, so a delivery in flight keeps the snapshot it resolved and no
 * delivery ever sees a half-applied edit.
 */
export interface LaneSnapshot {
  lanes: LaneRuntime[]
  byPath: Map<string, LaneRuntime>
}

export interface CatalogReader {
  current: () => CatalogSnapshot | null
}

export interface RegistryDeps {
  config: HandlerConfig
  logger: Logger
  now: () => Date
}

/**
 * The live lane set. Live state (guard, counters, drift counts) is keyed by the
 * lane's immutable id (FR-233), so renaming a lane, moving its path, or editing
 * its conditions preserves the dedup and quiet-window state of the traffic it has
 * already seen (AC-221). Deleting a lane drops that state.
 */
export class LaneRegistry {
  private readonly live = new Map<string, LaneRuntime>()
  private snap: LaneSnapshot = { lanes: [], byPath: new Map() }

  constructor(
    private readonly deps: RegistryDeps,
    private readonly drift: DriftTracker,
    private readonly catalog: CatalogReader,
  ) {}

  snapshot(): LaneSnapshot {
    return this.snap
  }

  resolve(url: string): LaneRuntime | undefined {
    // The route pattern is the whole path; Plane appends a query string.
    return this.snap.byPath.get(url.replace(/\?.*$/, ''))
  }

  /** FR-208: apply a saved lane set. The store write happens first; this is the swap. */
  apply(lanes: Lane[]): void {
    const next = new Map<string, LaneRuntime>()
    for (const lane of lanes) {
      const existing = this.live.get(lane.id)
      if (existing === undefined) {
        next.set(lane.id, this.start(lane))
        continue
      }
      if (!sameRules(existing.lane.rules, lane.rules)) this.drift.forget(lane.id)
      existing.counters.updateLane(lane)
      next.set(lane.id, { ...existing, lane })
    }
    // A deleted lane's guard and counters go with it (§17).
    this.live.clear()
    for (const [id, runtime] of next) this.live.set(id, runtime)
    // A save is not a catalog refresh, so it re-publishes statuses without
    // advancing any drift count.
    this.publish(false)
  }

  remove(laneId: string): void {
    this.live.delete(laneId)
    this.drift.forget(laneId)
    this.publish(false)
  }

  /** The catalog refresh loop calls this: one call is one refresh, so counts advance. */
  applyStatuses(): void {
    this.publish(true)
  }

  private publish(count: boolean): void {
    const lanes = [...this.live.values()]
    const results = count
      ? this.drift.evaluate(
          lanes.map((entry) => entry.lane),
          this.catalog.current(),
        )
      : this.drift.peek(
          lanes.map((entry) => entry.lane),
          this.catalog.current(),
        )
    const updated = results.map((result) => {
      const entry = this.live.get(result.laneId)
      if (entry === undefined) throw new Error(`no live state for lane ${result.laneId}`)
      return { ...entry, status: result.status, missing: result.missing, pending: result.pending }
    })
    this.warnOnTransition(updated)
    this.snap = {
      lanes: updated,
      byPath: new Map(updated.map((entry) => [entry.lane.path, entry])),
    }
  }

  private start(lane: Lane): LaneRuntime {
    return {
      lane,
      guard: new DeliveryGuard(
        configFor(lane, this.deps.config),
        this.deps.now,
        this.deps.logger,
        lane.name,
      ),
      counters: new LaneCounters(lane, this.deps.config.failureThreshold),
      status: 'ok',
      missing: [],
      pending: [],
    }
  }

  /** §15: one warning per lane entering needs-attention, never one per refresh or per delivery. */
  private warnOnTransition(updated: LaneRuntime[]): void {
    const before = new Map(this.snap.lanes.map((entry) => [entry.lane.id, entry.status]))
    for (const entry of updated) {
      if (entry.status !== 'needs-attention') continue
      if (before.get(entry.lane.id) === 'needs-attention') continue
      for (const condition of entry.missing) {
        this.deps.logger.warn('lane-needs-attention', {
          lane: entry.lane.name,
          kind: condition.kind,
          ids: condition.ids,
        })
      }
    }
  }
}

function sameRules(a: Lane['rules'], b: Lane['rules']): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}
