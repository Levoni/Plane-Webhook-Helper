import type { HandlerConfig } from '../../src/config.js'
import type { CatalogSnapshot } from '../../src/catalog.js'
import { type AppHandles, buildApp } from '../../src/app.js'
import type { Lane } from '../../src/lanes.js'
import { type Captured, captureLogger } from './captureLogger.js'
import { type CapturedRequest, type StubOptions, stubFetch, stubFetchByUrl } from './fetchStub.js'
import { testConfig } from './testConfig.js'
import { defaultTestLane } from './testLanes.js'
import { testRegistry } from './testRegistry.js'

export interface TestApp extends AppHandles {
  logger: Captured
  requests: CapturedRequest[]
  config: HandlerConfig
}

/**
 * Builds the registry here so a lane test keeps its existing `lanes: [...]`
 * shape while the app itself only ever sees a registry (FR-204).
 */
export function buildTestApp(
  options: {
    upstream?: StubOptions
    upstreamByUrl?: Record<string, StubOptions>
    config?: Partial<HandlerConfig>
    now?: () => Date
    logLevel?: 'info' | 'debug'
    logBodies?: boolean
    lanes?: Lane[]
    /** The catalog the registry should see. Null means "never read" (A3). */
    catalog?: CatalogSnapshot | null
  } = {},
): TestApp {
  const config = testConfig(options.config)
  const logger = captureLogger({ logLevel: options.logLevel, logBodies: options.logBodies })
  const { fetchImpl, requests } =
    options.upstreamByUrl === undefined
      ? stubFetch(options.upstream)
      : stubFetchByUrl(options.upstreamByUrl)
  const now = options.now ?? (() => new Date())
  const registry = testRegistry(
    // No `lanes:` option means the default single lane, which is what the shipped
    // tests post to. An explicit `lanes: []` means a deployment with no lanes yet
    // (FR-203), where every lane path answers 404.
    options.lanes ?? [defaultTestLane()],
    config,
    logger.logger,
    now,
    options.catalog ?? null,
  )
  const handles = buildApp({ config, logger: logger.logger, fetchImpl, now, registry })
  return { ...handles, logger, requests, config }
}
