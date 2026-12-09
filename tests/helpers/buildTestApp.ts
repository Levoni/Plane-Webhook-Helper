import type { HandlerConfig } from '../../src/config.js'
import { buildApp, type AppHandles } from '../../src/app.js'
import type { Decision } from '../../src/decision.js'
import { captureLogger, type Captured } from './captureLogger.js'
import { stubFetch, type CapturedRequest, type StubOptions } from './fetchStub.js'
import { testConfig } from './testConfig.js'

export interface TestApp extends AppHandles {
  logger: Captured
  requests: CapturedRequest[]
  config: HandlerConfig
}

export function buildTestApp(
  options: {
    upstream?: StubOptions
    config?: Partial<HandlerConfig>
    decideFn?: (payload: Record<string, unknown>) => Decision
    logLevel?: 'info' | 'debug'
    logBodies?: boolean
  } = {},
): TestApp {
  const config = testConfig(options.config)
  const logger = captureLogger({ logLevel: options.logLevel, logBodies: options.logBodies })
  const { fetchImpl, requests } = stubFetch(options.upstream)
  const handles = buildApp({
    config,
    logger: logger.logger,
    fetchImpl,
    ...(options.decideFn ? { decideFn: options.decideFn } : {}),
  })
  return { ...handles, logger, requests, config }
}
