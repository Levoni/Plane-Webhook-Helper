import type { LaneRule, RuleType } from './lanes.js'
import type { Lane } from './lanes.js'
import type { RuleDecision } from './rules.js'
import type { ForwardResult } from './forwarder.js'

export type LaneState = 'ok' | 'degraded'

export interface LaneSignals {
  name: string
  state: LaneState
  deliveries_seen: number
  forwarded: number
  dropped_by_rule: Record<RuleType, number>
  field_absent_drops: number
  consecutive_forward_failures: number
  last_upstream_status: number | null
}

const zeroCounts = (): Record<RuleType, number> => ({ label: 0, state: 0, actor: 0 })

/**
 * FR-113/FR-114: one counter set per lane. A rule drop never touches the failure
 * counter; only a failed forward does. In-memory only — a restart resets it,
 * exactly like the global FailureTracker.
 */
export class LaneCounters {
  private seen = 0
  private forwarded = 0
  private droppedByRule = zeroCounts()
  private fieldAbsentDrops = 0
  // Written here, read by the starvation verdict in Task 5.
  private idsSeen = zeroCounts()
  private matched = zeroCounts()
  private allSatisfied = 0
  private failures = 0
  private lastStatus: number | null = null

  constructor(
    private readonly lane: Lane,
    private readonly threshold: number,
  ) {}

  /** Called once for every authenticated delivery that reached the rules. */
  observe(decision: RuleDecision): void {
    this.seen += 1
    const unsatisfied = new Set(decision.unsatisfied)
    const absent = new Set(decision.fieldAbsent)
    for (const rule of this.lane.rules) this.countRule(rule, unsatisfied, absent)
    for (const type of unsatisfied) this.droppedByRule[type] += 1
    if (absent.size > 0) this.fieldAbsentDrops += 1
    if (
      this.countSatisfied(unsatisfied, absent) === this.lane.rules.length &&
      this.lane.rules.length > 0
    ) {
      this.allSatisfied += 1
    }
  }

  private countRule(rule: LaneRule, unsatisfied: Set<RuleType>, absent: Set<RuleType>): void {
    if (absent.has(rule.type)) return
    this.idsSeen[rule.type] += 1
    if (unsatisfied.has(rule.type)) return
    this.matched[rule.type] += 1
  }

  private countSatisfied(unsatisfied: Set<RuleType>, absent: Set<RuleType>): number {
    return this.lane.rules.filter((rule) => !unsatisfied.has(rule.type) && !absent.has(rule.type))
      .length
  }

  recordForward(result: ForwardResult): void {
    if (result.outcome === 'forwarded') {
      this.forwarded += 1
      this.failures = 0
      this.lastStatus = result.status
      return
    }
    this.failures += 1
    this.lastStatus = result.status
  }

  /** A throw inside the decision seam: the lane counts it, the app still answers 202. */
  recordInternalFailure(): void {
    this.failures += 1
  }

  snapshot(): LaneSignals {
    return {
      name: this.lane.name,
      state: this.failures >= this.threshold ? 'degraded' : 'ok',
      deliveries_seen: this.seen,
      forwarded: this.forwarded,
      dropped_by_rule: { ...this.droppedByRule },
      field_absent_drops: this.fieldAbsentDrops,
      consecutive_forward_failures: this.failures,
      last_upstream_status: this.lastStatus,
    }
  }
}
