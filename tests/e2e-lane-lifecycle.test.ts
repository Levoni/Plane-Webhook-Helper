import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { buildTestApp } from './helpers/buildTestApp.js'
import {
  TEST_OPENHANDS_SECRET,
  TEST_PLANE_SECRET,
  TEST_UPSTREAM_URL,
} from './helpers/testConfig.js'
import { LABEL_A, v2 } from './helpers/v2payload.js'
import { JSON_HEADERS, signed } from './helpers/delivery.js'

const LABEL_B = '11111111-1111-4111-8111-111111111111'
const PATH = '/plane/gundle'
const FORM = { 'content-type': 'application/x-www-form-urlencoded' }

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lifecycle-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function tokenOf(body: string): string {
  const match = /name="token" value="([^"]+)"/.exec(body)
  if (match === null || match[1] === undefined) throw new Error('no token in the page')
  return match[1]
}

/**
 * `v2()` fixes `label_ids` and `event_id`, and both matter here: the label set is
 * what the rule is tested against, and a repeated `event_id` would be held by the
 * dedup guard before the rule was ever evaluated — the test would pass for the
 * wrong reason.
 */
function payloadWithLabels(labelIds: string[], eventId: string): Buffer {
  const payload = v2({ event_id: eventId })
  ;(payload.data as Record<string, unknown>).label_ids = labelIds
  return Buffer.from(JSON.stringify(payload))
}

async function deliver(app: ReturnType<typeof buildTestApp>, url: string, bytes: Buffer) {
  return app.app.inject({
    method: 'POST',
    url,
    headers: { ...JSON_HEADERS, 'x-plane-signature': signed(bytes, TEST_PLANE_SECRET) },
    payload: bytes,
  })
}

/** Only the forwards count: the catalog reads go through the same fetch stub. */
function forwards(app: ReturnType<typeof buildTestApp>): number {
  return app.requests.filter((request) => request.url === TEST_UPSTREAM_URL).length
}

function formFields(fields: Record<string, string>): string {
  return new URLSearchParams(fields).toString()
}

describe('lane lifecycle (AC-202, AC-205, AC-206, AC-212)', () => {
  it('creates, routes, re-routes, and deletes a lane in one process', async () => {
    const app = buildTestApp({
      upstream: { status: 200, body: '{"received":true,"matched":1}' },
      // The quiet window would hold the second and third deliveries for the same
      // ticket, which is correct behaviour but not what this test is checking.
      config: { laneStorePath: join(dir, 'lanes.json'), quietWindowMs: 1 },
      lanes: [],
      admin: true,
    })

    // 1. No lanes: Plane's request is refused, and the body names no lane.
    const before = await app.app.inject({
      method: 'POST',
      url: PATH,
      headers: JSON_HEADERS,
      body: '{}',
    })
    expect(before.statusCode).toBe(404)

    // 2. Create a lane from the form.
    const form = await app.app.inject({ method: 'GET', url: '/admin/new' })
    const saved = await app.app.inject({
      method: 'POST',
      url: '/admin/lanes',
      headers: FORM,
      body: formFields({
        token: tokenOf(form.body),
        name: 'gundle',
        path: PATH,
        openhands_url: TEST_UPSTREAM_URL,
        plane_secret: TEST_PLANE_SECRET,
        openhands_secret: TEST_OPENHANDS_SECRET,
        label_ids: LABEL_A,
      }),
    })
    expect(saved.statusCode).toBe(200)
    expect(app.registry.snapshot().lanes).toHaveLength(1)

    // 3. A matching delivery forwards.
    const matching = payloadWithLabels([LABEL_A], 'e1')
    const accepted = await deliver(app, PATH, matching)
    expect(accepted.statusCode).toBe(202)
    expect(forwards(app)).toBe(1)

    // 4. A non-matching delivery is dropped by the rule.
    const other = payloadWithLabels([LABEL_B], 'e2')
    await deliver(app, PATH, other)
    expect(app.logger.deliveries.some((line) => line.reason === 'rule-unsatisfied')).toBe(true)
    expect(forwards(app)).toBe(1)

    // 5. Edit the condition. The next delivery is routed by the NEW rule, in the
    // same process, with no restart.
    const laneId = app.registry.snapshot().lanes[0]?.lane.id ?? ''
    const edit = await app.app.inject({ method: 'GET', url: `/admin/lane?id=${laneId}` })
    const edited = await app.app.inject({
      method: 'POST',
      url: `/admin/lanes?id=${laneId}`,
      headers: FORM,
      body: formFields({
        token: tokenOf(edit.body),
        name: 'gundle',
        path: PATH,
        openhands_url: TEST_UPSTREAM_URL,
        // Blank on purpose: the screen never shows a secret, so blank keeps the
        // stored one (AC-206). A delivery still verifies afterwards, which proves it.
        plane_secret: '',
        openhands_secret: '',
        label_ids: LABEL_B,
      }),
    })
    expect(edited.statusCode).toBe(200)

    const nowOther = await deliver(app, PATH, payloadWithLabels([LABEL_B], 'e3'))
    expect(nowOther.statusCode).toBe(202)
    expect(forwards(app)).toBe(2)

    const nowOriginal = await deliver(app, PATH, payloadWithLabels([LABEL_A], 'e4'))
    // Dropped, not refused: the lane still exists, so the path still answers.
    expect(nowOriginal.statusCode).toBe(202)
    expect(app.logger.deliveries.filter((line) => line.reason === 'rule-unsatisfied').length).toBe(
      2,
    )
    expect(forwards(app)).toBe(2)

    // 6. The store on disk matches what the process is running.
    const raw = JSON.parse(readFileSync(join(dir, 'lanes.json'), 'utf8')) as {
      lanes: { rules: { ids: string[] }[]; planeSecret: string }[]
    }
    expect(raw.lanes[0]?.rules[0]?.ids).toEqual([LABEL_B])
    // AC-206: the blank field kept the stored secret rather than clearing it.
    expect(raw.lanes[0]?.planeSecret).toBe(TEST_PLANE_SECRET)

    // 7. Delete. The path answers 404 with no lane identity.
    const list = await app.app.inject({ method: 'GET', url: '/admin' })
    const removed = await app.app.inject({
      method: 'POST',
      url: `/admin/delete?id=${laneId}`,
      headers: FORM,
      body: formFields({ token: tokenOf(list.body) }),
    })
    expect(removed.statusCode).toBe(200)
    expect(app.registry.snapshot().lanes).toHaveLength(0)

    const gone = await app.app.inject({
      method: 'POST',
      url: PATH,
      headers: JSON_HEADERS,
      body: '{}',
    })
    expect(gone.statusCode).toBe(404)
    expect(gone.body).not.toContain('gundle')
    // The store agrees with the running configuration.
    expect(JSON.parse(readFileSync(join(dir, 'lanes.json'), 'utf8')).lanes).toHaveLength(0)
  })
})
