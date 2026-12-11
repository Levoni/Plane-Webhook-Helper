import type { SafeConfig } from './config.js'
import type { ForwardOutcome } from './forwarder.js'

/**
 * The terminal outcome vocabulary of Spec §7, plus `dropped(rule)`, which is
 * reserved for the FR-014 decision seam and unreachable until a rule exists.
 */
export type Outcome = 'rejected(auth)' | 'rejected(body)' | 'dropped(rule)' | ForwardOutcome

export interface UpstreamSummary {
  received?: boolean
  matched?: number | null
  runs_created?: number
  conversations_continued?: number
}

export interface DeliveryRecord {
  outcome: Outcome
  plane_delivery_id: string | null
  event: string | null
  event_id: string | null
  delivery_id: string | null
  work_item_id: string | null
  project_id: string | null
  received_at: string
  duration_ms: number
  reason?: string
  warnings?: string[]
  upstream_status?: number | null
  upstream?: UpstreamSummary
  /**
   * Set only on a `quiet-window` line (FR-111 / Spec §15): the window that answered
   * the delivery and the event that opened it. Absent, not null, on every other
   * outcome, so the shipped 13-key delivery assertion keeps holding.
   */
  window_expires_at?: string
  trigger_event_id?: string
  /** Lanes mode only: which lane answered, and why its rules rejected the delivery.
   * Absent in legacy mode so the shipped 13-key line (tests/e2e-fixture.test.ts:123-139)
   * still holds. */
  lane?: string
  rules_unsatisfied?: string[]
  field_absent?: string[]
  /**
   * Set only on a `condition-unresolved` line (FR-218): which condition kinds
   * stopped resolving in Plane. Absent on every other outcome, so the shipped
   * key-count assertions keep holding.
   */
  unresolved_conditions?: { kind: string; ids: string[] }[]
  body?: unknown
}

type Level = 'debug' | 'info' | 'warn' | 'error'

export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void
  info(message: string, fields?: Record<string, unknown>): void
  warn(message: string, fields?: Record<string, unknown>): void
  error(message: string, fields?: Record<string, unknown>): void
  delivery(record: DeliveryRecord): void
  startup(config: SafeConfig): void
}

export function createLogger(
  write: (line: string) => void,
  options: { logLevel: 'info' | 'debug'; logBodies: boolean },
): Logger {
  const emit = (level: Level, message: string, fields: Record<string, unknown> = {}): void => {
    if (level === 'debug' && options.logLevel !== 'debug') return
    write(JSON.stringify({ level, message, ...fields }))
  }

  return {
    debug: (message, fields) => emit('debug', message, fields),
    info: (message, fields) => emit('info', message, fields),
    warn: (message, fields) => emit('warn', message, fields),
    error: (message, fields) => emit('error', message, fields),
    delivery: (record) => {
      const level: Level = record.outcome === 'forwarded' ? 'info' : 'warn'
      const fields = { ...record } as Record<string, unknown>
      if (!options.logBodies) delete fields.body
      emit(level, 'delivery', fields)
    },
    startup: (config) => emit('info', 'startup', { config }),
  }
}
