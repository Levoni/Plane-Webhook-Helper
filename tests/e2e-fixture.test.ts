import { createHmac } from 'node:crypto'
import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

import { SIGNATURE_HEADER, signBody } from '../src/signature.js'
import { buildTestApp } from './helpers/buildTestApp.js'
import {
  TEST_OPENHANDS_SECRET,
  TEST_PLANE_SECRET,
  TEST_UPSTREAM_URL,
} from './helpers/testConfig.js'

const fixtureBytes = await readFile(new URL('./fixtures/plane-v2-delivery.json', import.meta.url))
const fixturePayload = JSON.parse(fixtureBytes.toString('utf8')) as Record<string, unknown>

async function deliver() {
  const app = buildTestApp({
    upstream: {
      status: 200,
      body: '{"received":true,"matched":1,"runs_created":["run-1"],"conversations_continued":["conv-1"]}',
    },
  })
  const response = await app.app.inject({
    method: 'POST',
    url: '/plane',
    headers: {
      'content-type': 'application/json',
      'x-plane-signature': signBody(fixtureBytes, TEST_PLANE_SECRET),
      'x-plane-delivery': 'delivery-1',
      'x-plane-event': 'workitem.updated',
    },
    body: fixtureBytes,
  })
  const sent = app.requests[0]
  if (!sent) throw new Error('nothing was forwarded')
  return { app, response, sent }
}

describe('AC-003: the payload arrives at OpenHands unchanged', () => {
  it('the forwarded body is semantically equal to the fixture', async () => {
    const { app, sent } = await deliver()
    expect(JSON.parse(sent.body.toString('utf8'))).toEqual(fixturePayload)
    await app.app.close()
  })

  it('the identity fields Plane and OpenHands key on are still present', async () => {
    const { app, sent } = await deliver()
    const forwarded = JSON.parse(sent.body.toString('utf8')) as Record<string, unknown>
    expect(forwarded.event).toBe('workitem.updated')
    expect(forwarded.event_id).toBe('a9e9befa-dfa7-45af-b786-6156c30dad14')
    expect(forwarded.delivery_id).toBe('033bae2a-52b5-47c0-804c-9c84df926d26')
    expect(forwarded.version).toBe('v2')
    // Plane's own envelope keys, not just the nested data: OpenHands' admission
    // and dedupe rules read these, and the handler is the only thing between them.
    expect(forwarded.entity_id).toBe('709afc6a-4b8a-4b66-9c74-0c05a62ae19c')
    const data = forwarded.data as Record<string, unknown>
    expect(data.updated_by_id).toBe('5718884f-b306-4c73-9799-9b4732abdeb7')
    expect(data.id).toBe('709afc6a-4b8a-4b66-9c74-0c05a62ae19c')
    expect(data.project_id).toBe('36563f2b-b8d0-40dd-9511-ad776f387342')
    expect(data.label_ids).toEqual(['da2906b4-2183-48eb-b0d3-d445673f9940'])
    await app.app.close()
  })

  it('nested objects and arrays survive the decode/re-encode round trip', async () => {
    const { app, sent } = await deliver()
    const forwarded = JSON.parse(sent.body.toString('utf8')) as Record<string, unknown>
    expect(forwarded.previous_attributes).toEqual({
      state_id: 'a744efc0-fc73-446d-bee0-dca96fb3f922',
    })
    expect((forwarded.data as Record<string, unknown>).assignee_ids).toEqual([
      '5718884f-b306-4c73-9799-9b4732abdeb7',
    ])
    expect((forwarded.data as Record<string, unknown>).parent_id).toBeNull()
    expect(Object.keys(forwarded).sort()).toEqual(Object.keys(fixturePayload).sort())
    await app.app.close()
  })
})

describe('AC-014: the outbound signature covers the transmitted bytes', () => {
  it('recomputing HMAC-SHA256 over the captured body matches the header', async () => {
    const { app, sent } = await deliver()
    const recomputed = createHmac('sha256', TEST_OPENHANDS_SECRET).update(sent.body).digest('hex')
    expect(sent.headers[SIGNATURE_HEADER]).toBe(recomputed)
    expect(sent.headers[SIGNATURE_HEADER]).toHaveLength(64)
    await app.app.close()
  })

  it('signs with the OpenHands secret, not the Plane secret it just verified', async () => {
    const { app, sent } = await deliver()
    const withPlaneSecret = createHmac('sha256', TEST_PLANE_SECRET).update(sent.body).digest('hex')
    expect(sent.headers[SIGNATURE_HEADER]).not.toBe(withPlaneSecret)
    expect(sent.url).toBe(TEST_UPSTREAM_URL)
    await app.app.close()
  })
})

describe('AC-017: the outbound header set', () => {
  it('sends content-type, the signature header, and a static user agent, and nothing Plane-scoped', async () => {
    const { app, sent } = await deliver()
    // The handler emits Plane's exact spelling (OpenHands' configured
    // signature_header); HTTP header names are case-insensitive on the wire.
    expect(Object.keys(sent.headers).sort()).toEqual([
      SIGNATURE_HEADER,
      'content-type',
      'user-agent',
    ])
    expect(sent.headers['content-type']).toBe('application/json')
    expect(sent.headers['user-agent']).toBe('plane-webhook-handler-test')
    expect(sent.headers).not.toHaveProperty('x-plane-delivery')
    expect(sent.headers).not.toHaveProperty('x-plane-event')
    await app.app.close()
  })
})

describe('AC-018: one log line per delivery carries every FR-009 field', () => {
  it('names every required field', async () => {
    const { app, response } = await deliver()
    expect(response.statusCode).toBe(202)
    expect(app.logger.deliveries).toHaveLength(1)
    const line = app.logger.lines.find((entry) => entry.message === 'delivery')
    if (!line) throw new Error('no delivery line')
    expect(Object.keys(line).sort()).toEqual(
      [
        'duration_ms',
        'event',
        'event_id',
        'delivery_id',
        'lane',
        'level',
        'message',
        'outcome',
        'plane_delivery_id',
        'project_id',
        'received_at',
        'upstream',
        'upstream_status',
        'work_item_id',
      ].sort(),
    )
    // FR-115 / FR-205: there is one deployment shape, so every delivery line names
    // the lane that answered it.
    expect(line.lane).toBe('default')
    expect(line.level).toBe('info')
    await app.app.close()
  })

  it('does not log the payload body by default', async () => {
    const { app } = await deliver()
    expect(JSON.stringify(app.logger.lines)).not.toContain('connection test')
    await app.app.close()
  })

  it('logs the body when LOG_BODIES is opted in', async () => {
    const app = buildTestApp({ logBodies: true })
    await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: {
        'content-type': 'application/json',
        'x-plane-signature': signBody(fixtureBytes, TEST_PLANE_SECRET),
      },
      body: fixtureBytes,
    })
    expect(JSON.stringify(app.logger.lines)).toContain('connection test')
    await app.app.close()
  })
})
