import type { HandlerConfig } from '../../src/config.js'
import { PlaneCatalog, type CatalogSnapshot } from '../../src/catalog.js'
import { LaneStore } from '../../src/lane-store.js'
import { FormTokens } from '../../src/admin/form-token.js'
import { registerAdmin } from '../../src/admin/routes.js'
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
  store: LaneStore
  catalog: PlaneCatalog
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
    /** Register the configuration surface (FR-206). Off by default: delivery tests do not need it. */
    admin?: boolean
  } = {},
): TestApp {
  const config = testConfig(options.config)
  const logger = captureLogger({ logLevel: options.logLevel, logBodies: options.logBodies })
  const { fetchImpl, requests } =
    options.upstreamByUrl === undefined
      ? stubFetch(options.upstream)
      : stubFetchByUrl(options.upstreamByUrl)
  const now = options.now ?? (() => new Date())
  const catalog = new PlaneCatalog(config, fetchImpl, logger.logger, now)
  const registry = testRegistry(
    // No `lanes:` option means the default single lane, which is what the shipped
    // tests post to. An explicit `lanes: []` means a deployment with no lanes yet
    // (FR-203), where every lane path answers 404.
    options.lanes ?? [defaultTestLane()],
    config,
    logger.logger,
    now,
    options.catalog ?? catalog,
  )
  const handles = buildApp({ config, logger: logger.logger, fetchImpl, now, registry })
  const store = new LaneStore(config.laneStorePath, config)
  if (options.admin === true) {
    registerAdmin(handles.app, {
      config,
      logger: logger.logger,
      store,
      registry,
      catalog,
      tokens: new FormTokens(),
      now,
    })
  }
  return { ...handles, logger, requests, config, store, catalog }
}
