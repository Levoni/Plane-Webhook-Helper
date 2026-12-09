export interface HealthSnapshot {
  status: 'ok' | 'degraded'
  consecutive_forward_failures: number
  last_upstream_status: number | null
}

/**
 * FR-016: counts consecutive forward failures (non-2xx, timeout, or connection
 * failure) and reports degraded health once the threshold is reached. A 2xx from
 * OpenHands always clears the counter, including `200 / matched = 0`, which is a
 * normal accepted delivery (Doc/plane-webhook-ingestion.md §3 step 5).
 *
 * In-memory only (FR-012). A process restart resets it, which is why the health
 * endpoint must never answer non-2xx for `degraded` (FR-010).
 */
export class FailureTracker {
  private failures = 0
  private lastStatus: number | null = null

  constructor(private readonly threshold: number) {}

  recordSuccess(status: number): void {
    this.failures = 0
    this.lastStatus = status
  }

  recordFailure(status: number | null): void {
    this.failures += 1
    this.lastStatus = status
  }

  snapshot(): HealthSnapshot {
    return {
      status: this.failures >= this.threshold ? 'degraded' : 'ok',
      consecutive_forward_failures: this.failures,
      last_upstream_status: this.lastStatus,
    }
  }
}
