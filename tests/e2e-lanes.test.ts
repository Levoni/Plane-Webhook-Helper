import { readFile } from 'node:fs/promises'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { SIGNATURE_HEADER, signBody, verifyPlaneSignature } from '../src/signature.js'
import { buildTestApp } from './helpers/buildTestApp.js'
import { GUNDLE_PATH, GUNDLE_URL, OPS_PATH, OPS_URL, testLane } from './helpers/testLanes.js'
import { TEST_PLANE_SECRET } from './helpers/testConfig.js'

const LABEL_ID = 'da2906b4-2183-48eb-b0d3-d445673f9940'
const STATE_ID = '7f37e150-905d-4800-933b-517a0642203d'

const issueBytes = await readFile(new URL('./fixtures/plane-v2-delivery.json', import.meta.url))
const labelBytes = await readFile(
  new URL('./fixtures/plane-v2-label-delivery.json', import.meta.url),
)

const UPSTREAM_OK = {
  status: 200,
  body: '{"received":true,"matched":1,"runs_created":["run-1"],"conversations_continued":[]}',
}

type TwoLaneApp = ReturnType<typeof buildTwoLaneApp>

function buildTwoLaneApp() {
  return buildTestApp({
    lanes: [
      testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [LABEL_ID] }]),
      testLane('ops', OPS_PATH, OPS_URL, [{ type: 'state', ids: [STATE_ID] }]),
    ],
    upstreamByUrl: { [GUNDLE_URL]: UPSTREAM_OK, [OPS_URL]: UPSTREAM_OK },
  })
}

async function deliver(app: TwoLaneApp, path: string, bytes: Buffer) {
  return app.app.inject({
    method: 'POST',
    url: path,
    headers: {
      'content-type': 'application/json',
      [SIGNATURE_HEADER]: signBody(bytes, TEST_PLANE_SECRET),
    },
    body: bytes,
  })
}

function forwardedUrls(app: TwoLaneApp) {
  return app.requests.map((request) => request.url)
}

function lastDelivery(app: TwoLaneApp, outcome: string) {
  const matches = app.logger.deliveries.filter((line) => line.outcome === outcome)
  const last = matches[matches.length - 1]
  if (!last) throw new Error(`no ${outcome} delivery line`)
  return last
}

async function health(app: TwoLaneApp) {
  return (await app.app.inject({ method: 'GET', url: '/healthz' })).json()
}

describe('two lanes, the shipped fixtures, one destination each', () => {
  let app: TwoLaneApp

  beforeAll(() => {
    app = buildTwoLaneApp()
  })

  afterAll(async () => {
    await app.app.close()
  })

  it('forwards the label fixture to the lane whose label rule matches (FR-113)', async () => {
    const response = await deliver(app, GUNDLE_PATH, labelBytes)
    expect(response.statusCode).toBe(202)
    expect(JSON.parse(response.body)).toEqual({ accepted: true })
    expect(forwardedUrls(app)).toEqual([GUNDLE_URL])
  })

  it('forwards the issue fixture to the lane whose state rule matches (FR-113, FR-118)', async () => {
    const response = await deliver(app, OPS_PATH, issueBytes)
    expect(response.statusCode).toBe(202)
    expect(forwardedUrls(app)).toEqual([GUNDLE_URL, OPS_URL])
  })

  it('drops the label fixture in the lane whose rule field is absent (FR-119)', async () => {
    await deliver(app, OPS_PATH, labelBytes)
    const line = lastDelivery(app, 'dropped(rule)')
    expect(line).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'rule-field-absent',
      field_absent: ['state'],
      lane: 'ops',
    })
    expect(forwardedUrls(app)).toEqual([GUNDLE_URL, OPS_URL])
  })

  it('holds the follow-on delivery for the same work item inside that lane (FR-112)', async () => {
    // Both fixtures describe work item 709afc6a: the label fixture is the
    // follow-on activity the quiet window exists to suppress. A guard hold is
    // logged as `dropped(rule)` with the guard reason, which is the shipped
    // outcome vocabulary (src/app.ts:176 on main).
    await deliver(app, GUNDLE_PATH, issueBytes)
    const line = lastDelivery(app, 'dropped(rule)')
    expect(line).toMatchObject({ outcome: 'dropped(rule)', reason: 'quiet-window', lane: 'gundle' })
    expect(forwardedUrls(app)).toEqual([GUNDLE_URL, OPS_URL])
  })

  it('reports both lanes, both destinations, and one aggregate on /healthz (FR-115)', async () => {
    const body = await health(app)
    expect(body.lanes).toHaveLength(2)
    expect(body.lanes[0].name).toBe('gundle')
    expect(body.lanes[1].name).toBe('ops')
    expect(body.lanes[0].openhands_host).toBe(new URL(GUNDLE_URL).host)
    expect(body.lanes[1].openhands_host).toBe(new URL(OPS_URL).host)
    expect(body.guard.forwarded).toBe(2)
    expect(body.guard.held['quiet-window']).toBe(1)
  })

  it('holds a re-delivery in the lane that saw it while the other lane is untouched (Spec §9)', async () => {
    const before = (await health(app)).lanes[0].deliveries_seen
    await deliver(app, OPS_PATH, issueBytes)
    const line = lastDelivery(app, 'dropped(rule)')
    expect(line).toMatchObject({ outcome: 'dropped(rule)', reason: 'duplicate-event', lane: 'ops' })
    expect(forwardedUrls(app)).toEqual([GUNDLE_URL, OPS_URL])
    const after = (await health(app)).lanes[0]
    expect(after.deliveries_seen).toBe(before)
    expect(after.guard.held['duplicate-event']).toBe(0)
  })
})

// FR-111: a lane's OpenHands secret is its own. One shared secret would let a
// delivery meant for one organisation be accepted by another lane's destination,
// which is the whole point of per-lane credentials. The stub records the exact
// bytes and headers, so the signature is checked against what was transmitted.
describe('each lane signs its forward with its own OpenHands secret (FR-111)', () => {
  const gundleOpenHandsSecret = 'gundle-openhands-secret-00000000000000'
  const opsOpenHandsSecret = 'ops-openhands-secret-00000000000000000000'

  let app: TwoLaneApp

  beforeAll(() => {
    app = buildTestApp({
      lanes: [
        testLane(
          'gundle',
          GUNDLE_PATH,
          GUNDLE_URL,
          [{ type: 'label', ids: [LABEL_ID] }],
          TEST_PLANE_SECRET,
          gundleOpenHandsSecret,
        ),
        testLane(
          'ops',
          OPS_PATH,
          OPS_URL,
          [{ type: 'state', ids: [STATE_ID] }],
          TEST_PLANE_SECRET,
          opsOpenHandsSecret,
        ),
      ],
      upstreamByUrl: { [GUNDLE_URL]: UPSTREAM_OK, [OPS_URL]: UPSTREAM_OK },
    })
  })

  afterAll(async () => {
    await app.app.close()
  })

  it('signs the transmitted bytes with that lane secret, and no other (FR-111)', async () => {
    await deliver(app, GUNDLE_PATH, labelBytes)
    await deliver(app, OPS_PATH, issueBytes)

    const sent = app.requests.filter((request) => request.headers[SIGNATURE_HEADER] !== undefined)
    expect(sent.map((request) => request.url)).toEqual([GUNDLE_URL, OPS_URL])

    for (const request of sent) {
      const signature = request.headers[SIGNATURE_HEADER]
      const ownSecret = request.url === GUNDLE_URL ? gundleOpenHandsSecret : opsOpenHandsSecret
      const otherSecret = request.url === GUNDLE_URL ? opsOpenHandsSecret : gundleOpenHandsSecret
      expect(signature).toMatch(/^[0-9a-f]{64}$/)
      expect(verifyPlaneSignature(request.body, signature, ownSecret)).toBe(true)
      // The other lane's credential must not verify this lane's forward.
      expect(verifyPlaneSignature(request.body, signature, otherSecret)).toBe(false)
    }
  })
})
