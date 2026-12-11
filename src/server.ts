import { buildApp } from './app.js'
import { describeConfig, loadConfig } from './config.js'
import { createFetchAdapter } from './fetch-adapter.js'
import { LaneRegistry } from './lane-registry.js'
import { LaneStore } from './lane-store.js'
import { describeLane } from './lanes.js'
import { DriftTracker } from './lane-status.js'
import { createLogger } from './logging.js'

function main(): void {
  const config = loadConfig(process.env)
  const logger = createLogger(
    (line) => {
      process.stdout.write(`${line}\n`)
    },
    { logLevel: config.logLevel, logBodies: config.logBodies },
  )
  logger.startup(describeConfig(config))

  // A lane carries two secrets, and neither may reach stdout (FR-125), which is
  // why describeLane — destination and shape, never a secret — does the pairing.
  // No store file is not an error: it is an empty deployment (FR-203), and the
  // operator's first act is to open the screen and create the first lane.
  const store = new LaneStore(config.laneStorePath, config)
  const lanes = store.load()
  logger.info('lanes-loaded', { count: lanes.length, lanes: lanes.map(describeLane) })

  // One clock for the whole pipeline: the guard's quiet-window arithmetic and the
  // log timestamps have to agree.
  const now = () => new Date()
  // Task 14 replaces this reader with the real PlaneCatalog. Until then no
  // catalog has ever been read, so a lane with conditions reports `unverified` and
  // keeps forwarding — the documented behaviour for an unread catalog (§7.1, A3).
  const registry = new LaneRegistry({ config, logger, now }, new DriftTracker(), {
    current: () => null,
  })
  registry.apply(lanes)

  const { app, tracker } = buildApp({
    config,
    logger,
    fetchImpl: createFetchAdapter(),
    now,
    registry,
  })

  app
    .listen({ port: config.port, host: config.host })
    .then(() => {
      logger.info('listening', { port: config.port, host: config.host })
    })
    .catch((error: unknown) => {
      logger.error('listen-failed', {
        message: error instanceof Error ? error.message : String(error),
      })
      process.exitCode = 1
    })

  // Stop accepting connections, let in-flight forwards finish, then exit. The
  // counter is logged because a restart resets it, and a crash loop would
  // otherwise look healthy on /healthz.
  const shutdown = (signal: string): void => {
    logger.info('shutdown', { signal, ...tracker.snapshot() })
    const deadline = setTimeout(() => process.exit(1), 10_000)
    deadline.unref()
    app
      .close()
      .then(() => process.exit(0))
      .catch((error: unknown) => {
        logger.error('shutdown-failed', {
          message: error instanceof Error ? error.message : String(error),
        })
        process.exit(1)
      })
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
}

try {
  main()
} catch (error: unknown) {
  // Config errors happen before the logger exists, so they go to stderr: the
  // container exits non-zero and the message is visible in `docker compose logs`.
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
}
