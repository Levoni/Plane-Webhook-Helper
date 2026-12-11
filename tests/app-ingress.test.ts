import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

import { buildApp } from '../src/app.js'
import { signBody } from '../src/signature.js'
import { buildTestApp } from './helpers/buildTestApp.js'
import { captureLogger } from './helpers/captureLogger.js'
import { stubFetch } from './helpers/fetchStub.js'
import { TEST_PLANE_SECRET, TEST_UPSTREAM_URL, testConfig } from './helpers/testConfig.js'
import { defaultTestLane } from './helpers/testLanes.js'
import { testRegistry } from './helpers/testRegistry.js'

async function fixture(name: string): Promise<Buffer> {
  return readFile(new URL(`./fixtures/${name}`, import.meta.url))
}

const JSON_HEADERS = { 'content-type': 'application/json' }

describe('AC-001: a valid delivery is forwarded', () => {
  it('returns 202, forwards once, and logs one forwarded line', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp({
      upstream: {
        status: 200,
        body: '{"received":true,"matched":1,"runs_created":["run-1"],"conversations_continued":[]}',
      },
    })
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(body, TEST_PLANE_SECRET) },
      body,
    })
    expect(response.statusCode).toBe(202)
    expect(app.requests).toHaveLength(1)
    expect(app.logger.deliveries).toHaveLength(1)
    expect(app.logger.deliveries[0]?.outcome).toBe('forwarded')
    expect(app.logger.warnLines).toHaveLength(0)
    await app.app.close()
  })

  it('accepts the sha256= prefixed signature form', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp()
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: {
        ...JSON_HEADERS,
        'x-plane-signature': `sha256=${signBody(body, TEST_PLANE_SECRET)}`,
      },
      body,
    })
    expect(response.statusCode).toBe(202)
    await app.app.close()
  })
})

describe('AC-004: unauthenticated deliveries are rejected', () => {
  it('401s and does not forward when the signature header is missing', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp()
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: JSON_HEADERS,
      body,
    })
    expect(response.statusCode).toBe(401)
    expect(app.requests).toHaveLength(0)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'rejected(auth)',
      reason: 'missing-signature',
    })
    await app.app.close()
  })

  it('401s when the body was tampered with after signing', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp()
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(body, TEST_PLANE_SECRET) },
      body: Buffer.from(
        body.toString('utf8').replace('workitem.updated', 'workitem.created'),
        'utf8',
      ),
    })
    expect(response.statusCode).toBe(401)
    expect(app.requests).toHaveLength(0)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'rejected(auth)',
      reason: 'signature-mismatch',
    })
    await app.app.close()
  })

  it('401s when signed with the wrong secret', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp()
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(body, 'wrong-secret') },
      body,
    })
    expect(response.statusCode).toBe(401)
    expect(app.requests).toHaveLength(0)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'rejected(auth)',
      reason: 'signature-mismatch',
    })
    await app.app.close()
  })
})

describe('AC-005: malformed and oversized requests are rejected before forwarding', () => {
  it('rejects an empty body with 400', async () => {
    const app = buildTestApp()
    const body = Buffer.alloc(0)
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(body, TEST_PLANE_SECRET) },
      body,
    })
    expect(response.statusCode).toBe(400)
    expect(app.logger.deliveries[0]).toMatchObject({ outcome: 'rejected(body)', reason: 'empty' })
    await app.app.close()
  })

  it('rejects non-JSON with 400', async () => {
    const app = buildTestApp()
    const body = Buffer.from('this is not json', 'utf8')
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(body, TEST_PLANE_SECRET) },
      body,
    })
    expect(response.statusCode).toBe(400)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'rejected(body)',
      reason: 'invalid-json',
    })
    await app.app.close()
  })

  it('rejects JSON that is not an object with 400', async () => {
    const app = buildTestApp()
    const body = Buffer.from('[1,2,3]', 'utf8')
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(body, TEST_PLANE_SECRET) },
      body,
    })
    expect(response.statusCode).toBe(400)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'rejected(body)',
      reason: 'not-an-object',
    })
    await app.app.close()
  })

  it('rejects a body over the cap with 413 before checking the signature', async () => {
    const app = buildTestApp({ config: { maxBodyBytes: 1024 } })
    const body = Buffer.from('x'.repeat(1025), 'utf8')
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: JSON_HEADERS,
      body,
    })
    expect(response.statusCode).toBe(413)
    expect(app.requests).toHaveLength(0)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'rejected(body)',
      reason: 'body-too-large',
    })
    await app.app.close()
  })

  it('a body of exactly the cap is not 413, and is then rejected by authentication', async () => {
    const app = buildTestApp({ config: { maxBodyBytes: 1024 } })
    const body = Buffer.from('x'.repeat(1024), 'utf8')
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: { 'content-type': 'application/json' },
      body,
    })
    expect(response.statusCode).toBe(401)
    await app.app.close()
  })

  it('rejects a non-JSON content type with 415', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp()
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: {
        'content-type': 'text/plain',
        'x-plane-signature': signBody(body, TEST_PLANE_SECRET),
      },
      body,
    })
    expect(response.statusCode).toBe(415)
    expect(app.requests).toHaveLength(0)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'rejected(body)',
      reason: 'unsupported-media-type',
    })
    await app.app.close()
  })

  it('404s an unknown path and 405s a GET on the webhook path', async () => {
    const app = buildTestApp()
    const missing = await app.app.inject({ method: 'POST', url: '/nope' })
    const wrongMethod = await app.app.inject({ method: 'GET', url: '/plane' })
    expect(missing.statusCode).toBe(404)
    expect(wrongMethod.statusCode).toBe(405)
    expect(app.requests).toHaveLength(0)
    expect(app.logger.lines.filter((line) => line.message === 'request-rejected')).toHaveLength(2)
    await app.app.close()
  })

  it('never forwards a rejected request (AC-015)', async () => {
    const app = buildTestApp()
    for (const body of [Buffer.alloc(0), Buffer.from('nope', 'utf8'), Buffer.from('[]', 'utf8')]) {
      await app.app.inject({
        method: 'POST',
        url: '/plane',
        headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(body, TEST_PLANE_SECRET) },
        body,
      })
    }
    expect(app.requests).toHaveLength(0)
    await app.app.close()
  })
})

describe('raw body capture', () => {
  it('verifies the exact bytes Plane sent and re-serializes on the way out', async () => {
    // Whitespace here is deliberate: it makes the inbound bytes differ from the
    // outbound ones, which is why the outbound signature must be computed over
    // the buffer that is actually transmitted (AC-014). The envelope fields the
    // guard needs (FR-122) are present so this delivery stays eligible: a delivery
    // the guard holds back is never forwarded, and this test needs the bytes on
    // the way out.
    const raw = Buffer.from(
      '{\n  "event": "workitem.created",\n  "entity_type": "issue",\n  "event_id": "e1",\n  "data": { "id": "i1", "updated_by_id": "u1" }\n}\n',
      'utf8',
    )
    const captured = captureLogger()
    const { fetchImpl, requests } = stubFetch()
    const config = testConfig()
    const app = buildApp({
      config,
      logger: captured.logger,
      fetchImpl,
      registry: testRegistry([defaultTestLane()], config, captured.logger),
    })
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(raw, TEST_PLANE_SECRET) },
      body: raw,
    })
    expect(response.statusCode).toBe(202)
    const sent = requests[0]
    if (!sent) throw new Error('nothing was forwarded')
    expect(sent.body.toString('utf8')).not.toBe(raw.toString('utf8'))
    expect(JSON.parse(sent.body.toString('utf8'))).toEqual(JSON.parse(raw.toString('utf8')))
    await app.app.close()
  })
})

it('the outbound URL is the configured one', async () => {
  const body = await fixture('plane-v2-delivery.json')
  const app = buildTestApp()
  await app.app.inject({
    method: 'POST',
    url: '/plane',
    headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(body, TEST_PLANE_SECRET) },
    body,
  })
  expect(app.requests[0]?.url).toBe(TEST_UPSTREAM_URL)
  await app.app.close()
})
