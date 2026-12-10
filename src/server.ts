import { buildApp } from './app.js'
import { describeConfig, loadConfig } from './config.js'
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

  const { app, tracker } = buildApp({
    config,
    logger,
    // The forwarder reads only status, a flat header map, and text(). A native
    // Response is not assignable to that shape (Headers has no index signature),
    // so the headers are flattened here rather than dropped: the content-length
    // guard in src/forwarder.ts reads them.
    fetchImpl: async (url, init) => {
      const response = await globalThis.fetch(url, init)
      const headers: Record<string, string> = {}
      response.headers.forEach((value, key) => {
        headers[key] = value
      })
      return { status: response.status, headers, text: () => response.text() }
    },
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
