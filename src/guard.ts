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

/** For test doubles of the `Guard` seam: the health body shape never changes (Spec §15). */
export function emptyGuardSnapshot(): GuardSnapshot {
  return {
    forwarded: 0,
    held: Object.fromEntries(HOLD_REASONS.map((reason) => [reason, 0])) as Record<
      HoldReason,
      number
    >,
    evictions: 0,
  }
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
  private readonly held: Record<HoldReason, number> = {
    'unsupported-shape': 0,
    'event-id-unusable': 0,
    'actor-unknown': 0,
    'ticket-unknown': 0,
    'actor-suppressed': 0,
    'duplicate-event': 0,
    'quiet-window': 0,
  }

  constructor(
    private readonly config: HandlerConfig,
    private readonly now: () => Date = () => new Date(),
    private readonly logger: Logger = silentLogger,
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
   * FR-117: the seen map is capped, evicting the oldest `first_seen_at` first. Map
   * insertion order is `first_seen_at` order because an existing key is never
   * rewritten (a duplicate writes nothing), so the first key is the oldest entry.
   * Windows are not capped: an unexpired window is never evicted.
   */
  private enforceCap(): void {
    const excess = this.seen.size - this.config.guardMaxEntries
    if (excess <= 0) return
    let evicted = 0
    for (const eventId of this.seen.keys()) {
      if (evicted >= excess) break
      this.seen.delete(eventId)
      evicted += 1
    }
    this.evictions += evicted
    // Spec §15: losing an entry means a redelivery can be forwarded again, so the
    // eviction is worth a line even though the delivery being served is unaffected.
    this.logger.warn('guard-eviction', {
      evicted_count: evicted,
      cap: this.config.guardMaxEntries,
    })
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
    const opened = this.windowFor(ticketId, nowMs)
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

  private windowFor(ticketId: string, nowMs: number): TicketWindow | null {
    const opened = this.windows.get(ticketId)
    if (opened === undefined) return null
    // FR-117: windows are checked on every delivery, so an expired one is dropped
    // without a sweep. FR-125: a future-dated window (backward clock step) is closed.
    if (opened.openedAtMs > nowMs || opened.expiresAtMs <= nowMs) {
      this.windows.delete(ticketId)
      return null
    }
    return opened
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
}
