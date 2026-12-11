import net from 'node:net'

import { describe, expect, it } from 'vitest'

import { buildApp } from '../src/app.js'
import { captureLogger } from './helpers/captureLogger.js'
import { stubFetch } from './helpers/fetchStub.js'
import { testConfig } from './helpers/testConfig.js'
import { DEFAULT_LANE_PATH, defaultTestLane } from './helpers/testLanes.js'
import { testRegistry } from './helpers/testRegistry.js'

const CHUNK_BYTES = 65536
const MAX_CHUNKS = 2
const CHUNK_GAP_MS = 20

interface EarlyReject {
  statusCode: number
  bytesWritten: number
}

function probeEarlyReject(port: number, path: string): Promise<EarlyReject> {
  return new Promise((resolve, reject) => {
    let bytesWritten = 0
    let settled = false
    let stopWriting = false
    const socket = net.connect(port, '127.0.0.1')

    const finish = (value: EarlyReject): void => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(value)
    }

    socket.on('error', (error: NodeJS.ErrnoException) => {
      // The handler hangs up as soon as the body passes the cap, so writes that
      // are still in flight fail. That reset IS the behaviour under test.
      if (error.code === 'ECONNRESET' || error.code === 'EPIPE') {
        stopWriting = true
        return
      }
      if (!settled) {
        settled = true
        socket.destroy()
        reject(error)
      }
    })
    socket.on('data', (data: Buffer) => {
      const statusLine = data.toString('latin1').split('\r\n')[0] ?? ''
      const statusCode = Number.parseInt(statusLine.split(' ')[1] ?? '0', 10)
      finish({ statusCode, bytesWritten })
    })
    socket.on('close', () => {
      if (settled) return
      settled = true
      reject(new Error('connection closed without a response'))
    })

    socket.on('connect', () => {
      const headers = Buffer.from(
        `POST ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\ncontent-type: application/json\r\ntransfer-encoding: chunked\r\n\r\n`,
        'latin1',
      )
      bytesWritten += headers.length
      const frame = Buffer.concat([
        Buffer.from(`${CHUNK_BYTES.toString(16)}\r\n`, 'latin1'),
        Buffer.alloc(CHUNK_BYTES, 0x78),
        Buffer.from('\r\n', 'latin1'),
      ])
      socket.cork()
      socket.write(headers)
      // One chunk already exceeds the 1 KB cap. A short gap between chunks keeps
      // the connection readable long enough to observe the reply, which is what
      // proves the handler refused the body instead of buffering it.
      const pump = (remaining: number): void => {
        if (settled || stopWriting || remaining <= 0) return
        bytesWritten += frame.length
        socket.write(frame)
        setTimeout(() => pump(remaining - 1), CHUNK_GAP_MS)
      }
      pump(MAX_CHUNKS)
      socket.uncork()
    })
  })
}

describe('AC-005b: an oversized chunked body is refused without reading the whole stream', () => {
  it('answers 413 after only a small fraction of the body was accepted', async () => {
    const config = testConfig({ maxBodyBytes: 1024 })
    const logger = captureLogger()
    const { fetchImpl, requests } = stubFetch()
    const { app } = buildApp({
      config,
      logger: logger.logger,
      fetchImpl,
      registry: testRegistry([defaultTestLane()], config, logger.logger),
    })
    await app.listen({ port: 0, host: '127.0.0.1' })
    const address = app.server.address()
    if (address === null || typeof address === 'string') throw new Error('expected a TCP port')

    const result = await probeEarlyReject(address.port, DEFAULT_LANE_PATH)
    await app.close()

    expect(result.statusCode).toBe(413)
    expect(result.bytesWritten).toBeLessThanOrEqual(2 * CHUNK_BYTES + 512)
    expect(requests).toHaveLength(0)
    expect(logger.deliveries[0]).toMatchObject({
      outcome: 'rejected(body)',
      reason: 'body-too-large',
    })
  })
})
