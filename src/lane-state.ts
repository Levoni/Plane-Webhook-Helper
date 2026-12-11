import type { LaneRule, RuleType } from './lanes.js'
import type { Lane } from './lanes.js'
import type { RuleDecision } from './rules.js'
import type { ForwardResult } from './forwarder.js'

export type LaneState = 'ok' | 'degraded' | 'stale' | 'unsatisfiable'

export interface LaneSignals {
  name: string
  state: LaneState
  deliveries_seen: number
  forwarded: number
  dropped_by_rule: Record<RuleType, number>
  field_absent_drops: number
  rule_signals: RuleSignal[]
  consecutive_forward_failures: number
  last_upstream_status: number | null
}

/** Per-rule evidence behind the starvation verdict (FR-116). */
export interface RuleSignal {
  type: RuleType
  ids_seen: number
  matched: number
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
    private lane: Lane,
    private readonly threshold: number,
  ) {}

  /**
   * FR-208: a saved edit changes the definition while the counters keep their
   * totals, because they describe the traffic this lane has seen, not the form
   * currently on screen. The next `observe` and the next `snapshot` read the new
   * rules, so an edited lane's starvation signals follow the new conditions
   * (AC-223).
   */
  updateLane(lane: Lane): void {
    this.lane = lane
  }

  /** Called once for every authenticated delivery that reached the rules. */
  observe(decision: RuleDecision): void {
    this.seen += 1
    // FR-116: a delivery whose envelope the rules could not read — a comment,
    // an attachment, anything the shipped guard would hold as `unsupported-shape`
    // — is not evidence about a rule. Counting it as a match would bury both
    // starvation signals under a stream of such events, which is the normal case
    // in production, not a corner case.
    if (decision.unreadable === true) return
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

  /**
   * FR-116 signal 1: a rule whose ids appear in none of the deliveries that
   * carried the field. A field that never appears at all is evidence of
   * `field_absent_drops`, not of a stale rule, so a rule whose field was always
   * absent is deliberately not called stale.
   */
  private staleRules(): RuleType[] {
    if (this.seen < this.lane.starveAfter) return []
    return this.lane.rules
      .filter((rule) => this.matched[rule.type] === 0 && this.idsSeen[rule.type] > 0)
      .map((rule) => rule.type)
  }

  /**
   * FR-116 signal 2: every rule has matched at least once on its own, yet no
   * delivery ever satisfied all of them. A lane whose rules merely match
   * rarely is not flagged — each rule still has evidence it can match.
   */
  private unsatisfiable(): boolean {
    if (this.lane.rules.length === 0 || this.allSatisfied > 0) return false
    if (this.seen < this.lane.starveAfter) return false
    return this.lane.rules.every((rule) => this.matched[rule.type] > 0)
  }

  /** `degraded` outranks the rule signals: an upstream fault is the louder one. */
  private laneState(): LaneState {
    if (this.failures >= this.threshold) return 'degraded'
    if (this.staleRules().length > 0) return 'stale'
    if (this.unsatisfiable()) return 'unsatisfiable'
    return 'ok'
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
      state: this.laneState(),
      deliveries_seen: this.seen,
      forwarded: this.forwarded,
      dropped_by_rule: { ...this.droppedByRule },
      field_absent_drops: this.fieldAbsentDrops,
      rule_signals: this.lane.rules.map((rule) => ({
        type: rule.type,
        ids_seen: this.idsSeen[rule.type],
        matched: this.matched[rule.type],
      })),
      consecutive_forward_failures: this.failures,
      last_upstream_status: this.lastStatus,
    }
  }
}
