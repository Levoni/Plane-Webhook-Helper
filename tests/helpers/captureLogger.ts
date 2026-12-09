import { createLogger, type DeliveryRecord } from '../../src/logging.js'

export interface Captured {
  logger: ReturnType<typeof createLogger>
  lines: Record<string, unknown>[]
  deliveries: DeliveryRecord[]
  warnLines: Record<string, unknown>[]
}

/**
 * Wraps the real logger so app tests assert on the exact lines the operator
 * would see, instead of on a fake logger that could drift from src/logging.ts.
 */
export function captureLogger(options?: {
  logLevel?: 'info' | 'debug'
  logBodies?: boolean
}): Captured {
  const lines: Record<string, unknown>[] = []
  const logger = createLogger(
    (line) => {
      lines.push(JSON.parse(line) as Record<string, unknown>)
    },
    {
      logLevel: options?.logLevel ?? 'info',
      logBodies: options?.logBodies ?? false,
    },
  )
  return {
    logger,
    lines,
    get deliveries() {
      return lines.filter((line) => line.message === 'delivery') as unknown as DeliveryRecord[]
    },
    get warnLines() {
      return lines.filter((line) => line.level === 'warn')
    },
  }
}
