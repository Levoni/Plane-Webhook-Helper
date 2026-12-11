import type { HandlerConfig } from '../../src/config.js'
import { buildApp, type AppHandles } from '../../src/app.js'
import type { Guard } from '../../src/guard.js'
import type { Lane } from '../../src/lanes.js'
import { captureLogger, type Captured } from './captureLogger.js'
import { stubFetch, stubFetchByUrl, type CapturedRequest, type StubOptions } from './fetchStub.js'
import { testConfig } from './testConfig.js'
import { defaultTestLane } from './testLanes.js'

export interface TestApp extends AppHandles {
  logger: Captured
  requests: CapturedRequest[]
  config: HandlerConfig
}

export function buildTestApp(
  options: {
    upstream?: StubOptions
    /** Per-URL upstream responses, for the two-lane cases one StubOptions cannot express. */
    upstreamByUrl?: Record<string, StubOptions>
    config?: Partial<HandlerConfig>
    guard?: Guard
    now?: () => Date
    logLevel?: 'info' | 'debug'
    logBodies?: boolean
    lanes?: Lane[]
  } = {},
): TestApp {
  const config = testConfig(options.config)
  const logger = captureLogger({ logLevel: options.logLevel, logBodies: options.logBodies })
  const { fetchImpl, requests } =
    options.upstreamByUrl === undefined
      ? stubFetch(options.upstream)
      : stubFetchByUrl(options.upstreamByUrl)
  const handles = buildApp({
    config,
    logger: logger.logger,
    fetchImpl,
    // FR-205: the config no longer carries a path or secrets, so a test app always
    // names its lanes. The default is the single lane the shipped fixtures used.
    lanes: options.lanes ?? [defaultTestLane()],
    ...(options.guard ? { guard: options.guard } : {}),
    ...(options.now ? { now: options.now } : {}),
  })
  return { ...handles, logger, requests, config }
}
