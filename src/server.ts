import { buildApp } from './app.js'
import { registerAdmin } from './admin/routes.js'
import { FormTokens } from './admin/form-token.js'
import { PlaneCatalog } from './catalog.js'
import { describeConfig, loadConfig } from './config.js'
import { createFetchAdapter } from './fetch-adapter.js'
import { LaneRegistry } from './lane-registry.js'
import { LaneStore } from './lane-store.js'
import { DriftTracker } from './lane-status.js'
import { createLogger } from './logging.js'
import { describeLane } from './lanes.js'
import type { AppHandles } from './app.js'
import type { HandlerConfig } from './config.js'
import type { Lane } from './lanes.js'
import type { Logger } from './logging.js'

type Write = (line: string) => void

/**
 * The composition root. Order matters: the store is read and validated BEFORE the
 * listener binds, so a half-read configuration never serves a delivery (§14).
 *
 * `main` never calls `process.exit` — it reports through `hooks.onExit` — which is
 * what lets the startup tests observe the exit path without killing the runner.
 */
export async function main(
  env: NodeJS.ProcessEnv = process.env,
  write: Write = (line) => process.stdout.write(`${line}\n`),
  hooks: { onExit?: (code: number) => void } = {},
): Promise<AppHandles | null> {
  const config = configured(env, write, hooks)
  if (config === null) return null

  const logger = createLogger(write, { logLevel: config.logLevel, logBodies: config.logBodies })
  logger.startup(describeConfig(config))

  // One clock for the whole pipeline: the guard's quiet-window arithmetic, the
  // drift tracker, and the log timestamps have to agree.
  const now = () => new Date()
  const store = new LaneStore(config.laneStorePath, config)
  const lanes = loaded(store, config, logger, hooks)
  if (lanes === null) return null

  const fetchImpl = createFetchAdapter()
  const catalog = new PlaneCatalog(config, fetchImpl, logger, now)
  const registry = new LaneRegistry({ config, logger, now }, new DriftTracker(), catalog)
  registry.apply(lanes)

  const handles = buildApp({ config, logger, fetchImpl, now, registry })
  registerAdmin(handles.app, {
    config,
    logger,
    store,
    registry,
    catalog,
    tokens: new FormTokens(),
    now,
  })
  watching(handles, config, logger, catalog, registry)

  try {
    await handles.app.listen({ port: config.port, host: config.host })
    logger.info('listening', { port: config.port, host: config.host })
  } catch (error: unknown) {
    logger.error('listen-failed', { error: message(error) })
    hooks.onExit?.(1)
  }
  return handles
}

/** A bad environment is fatal before a logger exists, so it goes to the sink raw. */
function configured(
  env: NodeJS.ProcessEnv,
  write: Write,
  hooks: { onExit?: (code: number) => void },
): HandlerConfig | null {
  try {
    return loadConfig(env)
  } catch (error: unknown) {
    write(message(error))
    hooks.onExit?.(1)
    return null
  }
}

/**
 * FR-203: no store file is not an error — it is an empty deployment, and the
 * operator's first act is to open the screen and create the first lane.
 * AC-217: a store that IS present and IS invalid is fatal, and the message names
 * the path, because that is the file the operator has to fix by hand.
 */
function loaded(
  store: LaneStore,
  config: HandlerConfig,
  logger: Logger,
  hooks: { onExit?: (code: number) => void },
): Lane[] | null {
  try {
    const lanes = store.load()
    // FR-230: the count and the shape of what was loaded. describeLane reports the
    // destination and rules, never a secret (FR-125).
    logger.info('lanes-loaded', {
      count: lanes.length,
      lanes: lanes.map(describeLane),
    })
    return lanes
  } catch (error: unknown) {
    logger.error('lane-store-failed', { error: message(error), path: config.laneStorePath })
    hooks.onExit?.(1)
    return null
  }
}

/**
 * FR-219: an unreachable Plane is a degraded screen, not a failed start — no lane
 * stops forwarding because a read failed. FR-230: every refresh that is not a
 * success is logged, which `PlaneCatalog` does itself.
 */
function watching(
  handles: AppHandles,
  config: HandlerConfig,
  logger: Logger,
  catalog: PlaneCatalog,
  registry: LaneRegistry,
): void {
  const timer = setInterval(() => {
    void catalog.refresh().then(() => registry.applyStatuses())
  }, config.catalogRefreshMs)
  // unref: the interval must not by itself keep the process alive.
  timer.unref()
  void catalog.refresh().then(() => registry.applyStatuses())

  // Stop accepting connections, let in-flight forwards finish, then exit. The
  // counter is logged because a restart resets it, and a crash loop would
  // otherwise look healthy on the health path.
  const shutdown = (signal: string): void => {
    clearInterval(timer)
    logger.info('shutdown', { signal, ...handles.tracker.snapshot() })
    void handles.app.close()
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

if (process.argv[1] !== undefined && process.argv[1].endsWith('server.js')) {
  main().catch((error: unknown) => {
    // Config errors happen before the logger exists, so they go to stderr: the
    // container exits non-zero and the message is visible in `docker compose logs`.
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
