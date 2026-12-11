import type { HandlerConfig } from './config.js'
import { extractIdentity } from './identity.js'
import type { DeliveryIdentity } from './identity.js'
import { type Logger } from './logging.js'
import type { JsonObject } from './payload.js'

/** FR-114: the closed vocabulary. Nothing outside this list may appear as a reason. */
export const HOLD_REASONS = [
  'unsupported-shape',
  'event-id-unusable',
  'actor-unknown',
  'ticket-unknown',
  'actor-suppressed',
  'duplicate-event',
  'quiet-window',
] as const

export type HoldReason = (typeof HOLD_REASONS)[number]

export interface GuardDecision {
  outcome: 'forward' | 'hold'
  reason?: HoldReason
  /** Set on a `quiet-window` hold so one log line can answer "why not?" (Spec §15). */
  windowExpiresAt?: Date
  triggerEventId?: string
  /** The caller calls this after a 2xx forward. */
  commit: () => void
  /** The caller calls this when the forward fails, so Plane's retry can succeed (FR-105). */
  retract: () => void
}

interface SeenEntry {
  firstSeenAtMs: number
  expiresAtMs: number
  /** `forwarded` or `held:<reason>`. Counters and debugging only, never a decision input (Spec §8). */
  disposition: string
}

interface TicketWindow {
  openedAtMs: number
  expiresAtMs: number
  /** The `event_id` that opened it — for the log line only (Spec §8). */
  triggerEventId: string
}

type Pass = { ok: true; eventId: string; ticketId: string; isCreate: boolean }
type Fail =
  | { ok: false; reason: Exclude<HoldReason, 'quiet-window'> }
  | {
      ok: false
      reason: 'quiet-window'
      windowExpiresAtMs: number
      triggerEventId: string
    }

const NOOP = (): void => {}

/**
 * The eviction line is the only guard log. A guard built without a logger (unit
 * tests, the decision seam in isolation) still behaves identically.
 */
const silentLogger: Logger = {
  debug: NOOP,
  info: NOOP,
  warn: NOOP,
  error: NOOP,
  delivery: NOOP,
  startup: NOOP,
}

export interface GuardSnapshot {
  forwarded: number
  held: Record<HoldReason, number>
  evictions: number
}

/** The zero point of the closed reason vocabulary, shared by the guard and the aggregate. */
const ZERO_HELD: GuardSnapshot['held'] = {
  'unsupported-shape': 0,
  'event-id-unusable': 0,
  'actor-unknown': 0,
  'ticket-unknown': 0,
  'actor-suppressed': 0,
  'duplicate-event': 0,
  'quiet-window': 0,
}

/**
 * FR-120 in a lanes deployment: the top-level `guard` key keeps its shipped shape,
 * summed across lanes, so a single-lane deployment reports exactly what it did before.
 */
export function aggregateGuardSnapshot(lanes: Guard[]): GuardSnapshot {
  let forwarded = 0
  let evictions = 0
  const held = { ...ZERO_HELD }
  for (const lane of lanes) {
    const snapshot = lane.snapshot()
    forwarded += snapshot.forwarded
    evictions += snapshot.evictions
    for (const reason of HOLD_REASONS) {
      held[reason] += snapshot.held[reason]
    }
  }
  return { forwarded, held, evictions }
}

function fail(reason: Exclude<HoldReason, 'quiet-window'>): Fail {
  return { ok: false, reason }
}

/**
 * The decision step (FR-111). Synchronous and free of I/O (FR-118): in a
 * single-threaded process that is what makes FR-112's atomicity true — there is no
 * await between reading a rule and writing its state.
 */
/**
 * FR-118: the seam the app depends on. The shipped `decideFn` seam was a pure
 * function of the payload; this one is state- and clock-aware by design (§17).
 */
export interface Guard {
  evaluate(payload: JsonObject): GuardDecision
  /** FR-120: the nested `guard` object on the health body (Spec §15). */
  snapshot: () => GuardSnapshot
}

export class DeliveryGuard implements Guard {
  private readonly seen = new Map<string, SeenEntry>()
  private readonly windows = new Map<string, TicketWindow>()
  private readonly suppressed: Set<string>
  private forwarded = 0
  private evictions = 0
  private readonly held: GuardSnapshot['held'] = { ...ZERO_HELD }

  constructor(
    private readonly config: HandlerConfig,
    private readonly now: () => Date = () => new Date(),
    private readonly logger: Logger = silentLogger,
    /** Set in a lanes deployment so an operator can tell WHICH lane is losing
     * dedup state — each lane owns a guard, and cap thrashing is per lane.
     */
    private readonly laneLabel?: string,
  ) {
    this.suppressed = new Set(config.suppressedAccountIds)
  }

  /** FR-120: the nested `guard` object on the health body (Spec §15). */
  snapshot(): GuardSnapshot {
    return { forwarded: this.forwarded, held: { ...this.held }, evictions: this.evictions }
  }

  evaluate(payload: JsonObject): GuardDecision {
    const identity = extractIdentity(payload)
    const nowMs = this.now().getTime()
    this.sweepWindows(nowMs)
    const verdict = this.classify(identity, nowMs)
    if (!verdict.ok) return this.hold(verdict, identity, nowMs)
    const { eventId, ticketId } = verdict
    this.seen.set(eventId, {
      firstSeenAtMs: nowMs,
      expiresAtMs: nowMs + this.config.dedupTtlMs,
      disposition: 'forwarded',
    })
    // FR-103 / FR-105 / FR-112: the window opens at the decision instant, not after
    // the forward resolves, so two deliveries of one ticket cannot both pass while
    // one is in flight. A failed forward gives both back.
    this.windows.set(ticketId, {
      openedAtMs: nowMs,
      expiresAtMs: nowMs + this.config.quietWindowMs,
      triggerEventId: eventId,
    })
    this.enforceCap()
    return {
      outcome: 'forward',
      commit: () => {
        this.forwarded += 1
      },
      retract: () => {
        this.seen.delete(eventId)
        const opened = this.windows.get(ticketId)
        if (opened !== undefined && opened.triggerEventId === eventId) {
          this.windows.delete(ticketId)
        }
      },
    }
  }

  /**
   * FR-117 / AC-115: the seen map is capped, evicting the oldest `first_seen_at`
   * first. Insertion order is *not* that order — an entry deleted as expired is
   * re-inserted at the tail with its original stamp — so the victims are picked by
   * sorting. The cap is at most 100000 and eviction is rare, so the sort is cheap
   * next to the I/O the delivery is already doing. Windows are not capped here:
   * `sweepWindows` reclaims those.
   */
  private enforceCap(): void {
    const excess = this.seen.size - this.config.guardMaxEntries
    if (excess <= 0) return
    const victims = [...this.seen.entries()]
      .sort((a, b) => a[1].firstSeenAtMs - b[1].firstSeenAtMs)
      .slice(0, excess)
    for (const [eventId] of victims) this.seen.delete(eventId)
    this.evictions += victims.length
    // Spec §15: losing an entry means a redelivery can be forwarded again, so the
    // eviction is worth a line even though the delivery being served is unaffected.
    this.logger.warn('guard-eviction', {
      evicted_count: victims.length,
      cap: this.config.guardMaxEntries,
      ...(this.laneLabel === undefined ? {} : { lane: this.laneLabel }),
    })
  }

  /**
   * FR-117 / Spec §13: memory stays bounded between deliveries. A window is only
   * useful while it is open, so an expired one — or a future-dated one after a
   * backward clock step (FR-125) — is reclaimed on every evaluation instead of
   * waiting for that ticket's next delivery. Without this the map converges on one
   * entry per ticket ever touched, which Spec §13 does not allow.
   */
  private sweepWindows(nowMs: number): void {
    for (const [ticketId, opened] of this.windows) {
      if (opened.openedAtMs > nowMs || opened.expiresAtMs <= nowMs) {
        this.windows.delete(ticketId)
      }
    }
  }

  /**
   * FR-111 / Spec §7. Steps 1-4 are identity preconditions: an unidentifiable
   * delivery cannot be evaluated by the rules after them, and a spike in
   * `actor-unknown` must stay visible even when a window happens to be open (§15).
   * Steps 5-7 are the order the operator confirmed.
   */
  private classify(identity: DeliveryIdentity, nowMs: number): Pass | Fail {
    if (!identity.shapeOk) return fail('unsupported-shape')
    if (identity.eventId === null) return fail('event-id-unusable')
    if (identity.actorId === null) return fail('actor-unknown')
    if (identity.ticketId === null) return fail('ticket-unknown')
    if (this.suppressed.has(identity.actorId)) return fail('actor-suppressed')
    if (this.isDuplicate(identity.eventId, nowMs)) return fail('duplicate-event')
    const ticketId = identity.ticketId
    const opened = this.windowFor(ticketId)
    if (opened !== null) {
      return {
        ok: false,
        reason: 'quiet-window',
        windowExpiresAtMs: opened.expiresAtMs,
        triggerEventId: opened.triggerEventId,
      }
    }
    return { ok: true, eventId: identity.eventId, ticketId, isCreate: identity.isCreate }
  }

  /**
   * The open window for a ticket, if any. `sweepWindows` runs first on every
   * evaluation, so anything still in the map is open: expired windows and the
   * future-dated ones a backward clock step produces (FR-125) are already gone.
   */
  private windowFor(ticketId: string): TicketWindow | null {
    return this.windows.get(ticketId) ?? null
  }

  private isDuplicate(eventId: string, nowMs: number): boolean {
    const entry = this.seen.get(eventId)
    if (entry === undefined) return false
    // FR-125: an entry stamped in the future (backward NTP step) counts as expired,
    // so a clock jump backwards cannot leave a permanently-seen event.
    if (entry.firstSeenAtMs > nowMs || entry.expiresAtMs <= nowMs) {
      this.seen.delete(eventId)
      return false
    }
    return true
  }

  private hold(verdict: Fail, identity: DeliveryIdentity, nowMs: number): GuardDecision {
    this.held[verdict.reason] += 1
    // FR-102(a) / Spec §7 steps 3-5 and 7: record the event identity so a
    // redelivery is answered from the record. Steps 1-2 write nothing (nothing is
    // identifiable) and step 6 writes nothing (already recorded, and a duplicate
    // must not extend it — AC-107).
    if (verdict.reason !== 'duplicate-event' && identity.eventId !== null) {
      this.seen.set(identity.eventId, {
        firstSeenAtMs: nowMs,
        expiresAtMs: nowMs + this.config.dedupTtlMs,
        disposition: `held:${verdict.reason}`,
      })
      this.enforceCap()
    }
    if (verdict.reason !== 'quiet-window') {
      return { outcome: 'hold', reason: verdict.reason, commit: NOOP, retract: NOOP }
    }
    return {
      outcome: 'hold',
      reason: verdict.reason,
      windowExpiresAt: new Date(verdict.windowExpiresAtMs),
      triggerEventId: verdict.triggerEventId,
      commit: NOOP,
      retract: NOOP,
    }
  }

  /** Counters and debugging only (Spec §8). Never read by `evaluate`. */
  debugEntry(eventId: string): SeenEntry | undefined {
    return this.seen.get(eventId)
  }

  /** Counters and debugging only (Spec §8): the tickets holding an open window. */
  debugWindows(): string[] {
    return [...this.windows.keys()]
  }
}
