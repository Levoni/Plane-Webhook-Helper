import { HOLD_REASONS, type GuardSnapshot, type HoldReason } from '../../src/guard.js'

/**
 * Test double for the `Guard` seam: the health body shape never changes (Spec §15),
 * so a stub guard still reports every reason key. Lives in the test tree because
 * production always builds its counters in `DeliveryGuard`.
 */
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
