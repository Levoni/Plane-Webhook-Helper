import { readFileSync } from 'node:fs'

import { buildApp } from './app.js'
import { type HandlerConfig, ConfigError, describeConfig, loadConfig } from './config.js'
import { createFetchAdapter } from './fetch-adapter.js'
import { type Lane, describeLane, parseLanes } from './lanes.js'
import { createLogger } from './logging.js'

/**
 * Reads the lane store. Task 5 replaces this with the store module, which owns
 * the atomic write path; until then the startup read stays here so the process
 * still refuses to start on a store it cannot trust.
 */
function readLanes(config: HandlerConfig): Lane[] {
  let raw: string
  try {
    raw = readFileSync(config.laneStorePath, 'utf8')
  } catch {
    throw new ConfigError(`Lane store could not be read: ${config.laneStorePath}`)
  }
  // The caller owns the routes, so it knows which paths a lane may not take.
  return parseLanes(raw, [config.healthPath, config.adminPath])
}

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
  const lanes = readLanes(config)
  logger.info('lanes-loaded', { count: lanes.length, lanes: lanes.map(describeLane) })

  const { app, tracker } = buildApp({
    config,
    logger,
    fetchImpl: createFetchAdapter(),
    lanes,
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
