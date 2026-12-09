import type { JsonObject } from './payload.js'

export interface Decision {
  allow: boolean
  reason?: string
}

/**
 * FR-014: the single seam where AUTOAGENT-3 (label/status filtering, routing) and
 * AUTOAGENT-1 / AUTOAGENT-4 (event_id dedup, quiet-period debounce, per-ticket
 * lock, bot-account filter) will hook in.
 *
 * This function is the ONLY place a delivery may be denied for a business reason.
 * It must stay synchronous, side-effect free, and independent of verification
 * (src/signature.ts) and forwarding (src/forwarder.ts). Today it allows
 * everything; `allow: false` is reachable only through a test-injected seam.
 */
export function decide(_payload: JsonObject): Decision {
  return { allow: true }
}
