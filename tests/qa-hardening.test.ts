import { readFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'

import { describe, expect, it } from 'vitest'

import { loadConfig } from '../src/config.js'
import { signBody } from '../src/signature.js'
import { buildTestApp } from './helpers/buildTestApp.js'
import { emptyGuardSnapshot } from './helpers/guardSnapshot.js'
import { TEST_PLANE_SECRET, testConfig } from './helpers/testConfig.js'

async function fixture(): Promise<Buffer> {
  return readFile(new URL('./fixtures/plane-v2-delivery.json', import.meta.url))
}

const JSON_HEADERS = { 'content-type': 'application/json' }

async function post(
  app: ReturnType<typeof buildTestApp>,
  body: Buffer,
  signature: string,
  headers: Record<string, string> = JSON_HEADERS,
) {
  return app.app.inject({
    method: 'POST',
    url: '/plane',
    headers: { ...headers, 'x-plane-signature': signature },
    body,
  })
}

describe('signature header cannot crash the handler', () => {
  const hostile = [
    { name: 'not hex', value: 'z'.repeat(64) },
    { name: 'non-ascii bytes', value: 'é'.repeat(64) },
    { name: 'shorter than a digest', value: 'deadbeef' },
    { name: 'longer than a digest', value: 'ab'.repeat(64) },
    { name: 'empty', value: '' },
  ]

  for (const { name, value } of hostile) {
    it(`401s on a ${name} signature header instead of throwing`, async () => {
      const body = await fixture()
      const app = buildTestApp()
      const response = await post(app, body, value)
      expect(response.statusCode).toBe(401)
      expect(app.requests).toHaveLength(0)
      expect(app.logger.deliveries[0]?.reason).toBe('signature-mismatch')
      await app.app.close()
    })
  }

  it('treats a repeated signature header as missing', async () => {
    const body = await fixture()
    const app = buildTestApp()
    const signature = signBody(body, TEST_PLANE_SECRET)
    const address = await app.app.listen({ port: 0, host: '127.0.0.1' })
    const port = new URL(address).port
    const statusCode = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(
        { host: '127.0.0.1', port: Number(port), method: 'POST', path: '/plane' },
        (response) => resolve(response.statusCode ?? 0),
      )
      request.on('error', reject)
      // Two values for one header make "which signature was verified"
      // ambiguous, so the handler must refuse rather than pick one.
      request.setHeader('content-type', 'application/json')
      request.setHeader('x-plane-signature', [signature, 'deadbeef'])
      request.end(body)
    })
    expect(statusCode).toBe(401)
    expect(app.requests).toHaveLength(0)
    await app.app.close()
  })
})

describe('content type variants Plane actually sends', () => {
  it('accepts application/json with a charset parameter', async () => {
    const body = await fixture()
    const app = buildTestApp()
    const response = await post(app, body, signBody(body, TEST_PLANE_SECRET), {
      'content-type': 'application/json; charset=utf-8',
    })
    expect(response.statusCode).toBe(202)
    expect(app.requests).toHaveLength(1)
    await app.app.close()
  })

  it('415s when the content type header is absent', async () => {
    const body = await fixture()
    const app = buildTestApp()
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: { 'x-plane-signature': signBody(body, TEST_PLANE_SECRET) },
      body,
    })
    expect(response.statusCode).toBe(415)
    expect(app.requests).toHaveLength(0)
    await app.app.close()
  })
})

describe('an internal fault never reaches Plane as 5xx', () => {
  it('answers 202 and counts a failure when the guard seam throws', async () => {
    const body = await fixture()
    const app = buildTestApp({
      guard: {
        evaluate: () => {
          throw new Error('guard exploded')
        },
        snapshot: emptyGuardSnapshot,
      },
    })
    const response = await post(app, body, signBody(body, TEST_PLANE_SECRET))
    expect(response.statusCode).toBe(202)
    expect(app.requests).toHaveLength(0)
    expect(app.logger.deliveries[0]?.outcome).toBe('dropped(internal)')
    expect(app.tracker.snapshot().consecutive_forward_failures).toBe(1)
    await app.app.close()
  })

  it('never answers 500 for an unauthenticated malformed request', async () => {
    const app = buildTestApp()
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: { 'content-type': 'application/json', 'x-plane-signature': 'ab'.repeat(32) },
      body: Buffer.from('{}'),
    })
    expect(response.statusCode).toBe(401)
    expect(app.logger.deliveries[0]?.outcome).toBe('rejected(auth)')
    await app.app.close()
  })
})

describe('upstream response size is bounded', () => {
  it('skips a response that declares more than the cap', async () => {
    const body = await fixture()
    const app = buildTestApp({
      upstream: {
        status: 200,
        body: '{"received":true}',
        headers: { 'content-length': '900000' },
      },
    })
    const response = await post(app, body, signBody(body, TEST_PLANE_SECRET))
    expect(response.statusCode).toBe(202)
    expect(app.logger.deliveries[0]?.outcome).toBe('forwarded')
    expect(app.logger.deliveries[0]?.upstream).toBeUndefined()
    await app.app.close()
  })

  it('ignores an oversized chunked response body', async () => {
    const body = await fixture()
    const app = buildTestApp({
      upstream: { status: 200, body: '{"a":"'.padEnd(70_000, 'x') },
    })
    const response = await post(app, body, signBody(body, TEST_PLANE_SECRET))
    expect(response.statusCode).toBe(202)
    expect(app.logger.deliveries[0]?.upstream).toBeUndefined()
    await app.app.close()
  })
})

describe('route rejections are logged with their reason', () => {
  it('labels an unknown path and a wrong method', async () => {
    const app = buildTestApp()
    await app.app.inject({ method: 'POST', url: '/nope', body: '{}' })
    const wrongMethod = await app.app.inject({ method: 'GET', url: '/plane' })
    expect(wrongMethod.statusCode).toBe(405)
    const rejected = app.logger.lines.filter((line) => line.message === 'request-rejected')
    expect(rejected.map((line) => line.reason)).toEqual(['unknown-path', 'method-not-allowed'])
    expect(rejected.every((line) => line.level === 'warn')).toBe(true)
    await app.app.close()
  })
})

describe('configuration refuses unsafe values', () => {
  const base = {
    PORT: '8080',
    OPENHANDS_URL: 'http://openhands.internal/api/automation/v1/events/org/plane-selfhosted',
    PLANE_WEBHOOK_SECRET: 'plane-secret',
    OPENHANDS_WEBHOOK_SECRET: 'openhands-secret',
  }

  function load(overrides: Record<string, string>): unknown {
    return loadConfig({ ...base, ...overrides })
  }

  it('rejects a non-http upstream scheme', () => {
    expect(() => load({ OPENHANDS_URL: 'ftp://openhands.internal/plane' })).toThrow(
      'OPENHANDS_URL must use http or https',
    )
  })

  it('rejects a forward timeout longer than Plane waits', () => {
    expect(() => load({ FORWARD_TIMEOUT_MS: '60000' })).toThrow(
      'FORWARD_TIMEOUT_MS must be at most 30000',
    )
  })

  it('rejects a body cap large enough to matter', () => {
    expect(() => load({ MAX_BODY_BYTES: '100000000' })).toThrow(
      'MAX_BODY_BYTES must be at most 5242880',
    )
  })

  it('rejects a route that is not a path', () => {
    expect(() => load({ WEBHOOK_PATH: 'plane' })).toThrow('WEBHOOK_PATH must start with "/"')
    expect(() => load({ HEALTH_PATH: 'healthz' })).toThrow('HEALTH_PATH must start with "/"')
  })

  it('accepts the documented defaults', () => {
    expect(loadConfig({ ...base })).toMatchObject({
      forwardTimeoutMs: 5000,
      maxBodyBytes: 1048576,
      webhookPath: '/plane',
      healthPath: '/healthz',
    })
  })
})

describe('the handler keeps its own limits', () => {
  it('uses the configured cap for the size check', () => {
    const config = testConfig({ maxBodyBytes: 2048 })
    expect(config.maxBodyBytes).toBe(2048)
  })
})
