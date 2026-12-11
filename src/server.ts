import { buildApp } from './app.js'
import { describeConfig, loadConfig } from './config.js'
import { createFetchAdapter } from './fetch-adapter.js'
import { describeLane, loadLanes } from './lanes.js'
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

  // null means LANES_FILE is unset, and the deployment stays the shipped
  // single-lane handler. describeLane keeps the pairing out of the log line: a
  // lane carries two secrets, and neither may reach stdout (FR-125).
  const lanes = loadLanes(process.env)
  if (lanes !== null) {
    logger.info('lanes-loaded', { count: lanes.length, lanes: lanes.map(describeLane) })
  }

  const { app, tracker } = buildApp({
    config,
    logger,
    fetchImpl: createFetchAdapter(),
    ...(lanes === null ? {} : { lanes }),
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
