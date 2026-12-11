import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { StubOptions } from './helpers/fetchStub.js'
import { signed } from './helpers/delivery.js'
import { v2 } from './helpers/v2payload.js'
import { buildTestApp } from './helpers/buildTestApp.js'
import {
  TEST_OPENHANDS_SECRET,
  TEST_PLANE_SECRET,
  TEST_UPSTREAM_URL,
} from './helpers/testConfig.js'
import { GUNDLE_PATH, GUNDLE_URL, testLane } from './helpers/testLanes.js'

const LABEL_ID = 'da2906b4-2183-48eb-b0d3-d445673f9940'
const OTHER_ID = '11111111-1111-4111-8111-111111111111'
const FORM = { 'content-type': 'application/x-www-form-urlencoded' }

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'admin-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** The catalog routes answer only when the test asks for a catalog. */
function catalogRoutes(): Record<string, StubOptions> {
  const page = (results: unknown[]) => ({
    status: 200,
    body: JSON.stringify({ results, next: null, total_count: results.length }),
  })
  return {
    'http://plane.test/api/v1/workspaces/acme/projects/p1/labels/?per_page=100': page([
      { id: LABEL_ID, name: 'needs-review' },
    ]),
    'http://plane.test/api/v1/workspaces/acme/projects/p1/states/?per_page=100': page([
      { id: '7f37e150-905d-4800-933b-517a0642203d', name: 'In Progress' },
    ]),
    // The members endpoint has no envelope: it returns a bare array (Task 5).
    'http://plane.test/api/v1/workspaces/acme/members/': {
      status: 200,
      body: JSON.stringify([{ id: '5718884f-b306-4c73-9799-9b4732abdeb7', display_name: 'Levon' }]),
    },
  }
}

function adminApp(options: { seed?: ReturnType<typeof testLane>[]; catalog?: boolean } = {}) {
  return buildTestApp({
    upstream: { status: 200, body: '{"received":true,"matched":1}' },
    upstreamByUrl: options.catalog ? catalogRoutes() : undefined,
    config: {
      laneStorePath: join(dir, 'lanes.json'),
      planeApiUrl: options.catalog ? 'http://plane.test' : null,
      planeApiToken: options.catalog ? 'read-key' : null,
      planeWorkspaceSlug: options.catalog ? 'acme' : null,
      planeProjectIds: options.catalog ? ['p1'] : [],
    },
    lanes: options.seed ?? [],
    admin: true,
  })
}

/** Pulls the one token out of a rendered page. */
function tokenOf(body: string): string {
  const token = /name="token" value="([^"]+)"/.exec(body)?.[1]
  if (token === undefined) throw new Error('no form token in the rendered page')
  return token
}

function get(app: ReturnType<typeof adminApp>, url: string) {
  return app.app.inject({ method: 'GET', url })
}

/**
 * Posts a form the way the screen does: every real submission carries the token
 * that was rendered for it, so the helper fetches one unless the test supplies
 * (or withholds) it deliberately.
 */
async function post(app: ReturnType<typeof adminApp>, url: string, fields: Record<string, string>) {
  const token = fields.token ?? tokenOf((await get(app, formPageFor(url))).body)
  return postRaw(app, url, { ...fields, token })
}

function postRaw(app: ReturnType<typeof adminApp>, url: string, fields: Record<string, string>) {
  return app.app.inject({
    method: 'POST',
    url,
    headers: FORM,
    body: new URLSearchParams(fields).toString(),
  })
}

function formPageFor(url: string): string {
  return url.startsWith('/admin/delete') ? '/admin' : '/admin/new'
}

function laneFields(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    name: 'gundle',
    path: GUNDLE_PATH,
    openhands_url: TEST_UPSTREAM_URL,
    plane_secret: TEST_PLANE_SECRET,
    openhands_secret: TEST_OPENHANDS_SECRET,
    label_ids: '',
    state_ids: '',
    actor_ids: '',
    ...overrides,
  }
}

async function createLane(app: ReturnType<typeof adminApp>, name: string, path: string) {
  return post(app, '/admin/lanes', laneFields({ name, path }))
}

async function editLane(
  app: ReturnType<typeof adminApp>,
  id: string,
  overrides: Record<string, string>,
) {
  return post(
    app,
    `/admin/lanes?id=${id}`,
    laneFields({ ...overrides, plane_secret: '', openhands_secret: '' }),
  )
}

// A shape the guard accepts: a dropped event answers 202 without ever reaching
// OpenHands, which would make the delivery assertions vacuous.
const EVENT_BODY = JSON.stringify(v2({}))

async function deliver(app: ReturnType<typeof adminApp>, url = GUNDLE_PATH) {
  return app.app.inject({
    method: 'POST',
    url,
    // Signed, not pasted: the guard verifies an HMAC over the exact bytes (AC-014).
    headers: { 'content-type': 'application/json', 'x-plane-signature': signed(EVENT_BODY) },
    body: EVENT_BODY,
  })
}

describe('the list screen (FR-206, FR-222)', () => {
  it('says there are no lanes when the store is empty (AC-201)', async () => {
    const app = adminApp()
    const response = await get(app, '/admin')
    expect(response.statusCode).toBe(200)
    expect(response.headers['content-type']).toContain('text/html')
    expect(response.body).toContain('No lanes yet')
    await app.app.close()
  })

  it('names each lane with its path, destination host, and status (FR-206)', async () => {
    const app = adminApp({ seed: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL)] })
    const response = await get(app, '/admin')
    expect(response.body).toContain('gundle')
    expect(response.body).toContain(GUNDLE_PATH)
    expect(response.body).toContain('upstream.test')
    expect(response.body).toContain('ok')
    await app.app.close()
  })

  it('escapes a lane name so it cannot become markup (FR-206, §12)', async () => {
    const app = adminApp({
      seed: [testLane('<script>alert(1)</script>', GUNDLE_PATH, GUNDLE_URL)],
    })
    const response = await get(app, '/admin')
    expect(response.body).not.toContain('<script>alert(1)</script>')
    expect(response.body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    await app.app.close()
  })

  it('offers the condition kinds by name and never a secret (FR-214, §12)', async () => {
    const app = adminApp({ catalog: true })
    const response = await get(app, '/admin/new')
    expect(response.body).toContain('Labels')
    expect(response.body).toContain('needs-review')
    expect(response.body).not.toContain(TEST_PLANE_SECRET)
    expect(response.body).not.toContain(TEST_OPENHANDS_SECRET)
    await app.app.close()
  })

  it('refreshes the catalog when the screen is opened (FR-220)', async () => {
    const app = adminApp({ catalog: true })
    expect(app.catalog.current()).toBeNull()
    await get(app, '/admin')
    expect(app.catalog.current()).not.toBeNull()
    // The picker is where a catalog value becomes visible.
    const page = await get(app, '/admin/new')
    expect(page.body).toContain('needs-review')
    await app.app.close()
  })
})

describe('create (FR-207, AC-202)', () => {
  it('creates a lane that serves the next request without a restart', async () => {
    const app = adminApp()
    const saved = await createLane(app, 'gundle', GUNDLE_PATH)
    expect(saved.statusCode).toBe(200)
    const delivered = await deliver(app)
    expect(delivered.statusCode).toBe(202)
    expect(app.requests).toHaveLength(1)
    await app.app.close()
  })

  it('writes the lane to the store (FR-202)', async () => {
    const app = adminApp()
    await createLane(app, 'gundle', GUNDLE_PATH)
    const raw = JSON.parse(readFileSync(join(dir, 'lanes.json'), 'utf8')) as {
      version: number
      lanes: { name: string; path: string }[]
    }
    expect(raw.version).toBe(1)
    expect(raw.lanes[0]?.name).toBe('gundle')
    await app.app.close()
  })

  it('logs the creation with the lane and the kinds that carry conditions (FR-229)', async () => {
    const app = adminApp()
    await post(app, '/admin/lanes', laneFields({ label_ids: LABEL_ID }))
    const line = app.logger.lines.find((entry) => entry.message === 'lane-changed')
    expect(line).toMatchObject({ kind: 'created', lane: 'gundle', changed: ['label'] })
    await app.app.close()
  })
})

describe('refused saves (FR-209, FR-211, AC-203, AC-211)', () => {
  it('refuses a duplicate path, keeps what was typed, and writes nothing', async () => {
    const app = adminApp({ seed: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL)] })
    const response = await createLane(app, 'other', GUNDLE_PATH)
    expect(response.statusCode).toBe(400)
    expect(response.body).toContain('duplicate lane path')
    expect(response.body).toContain('value="other"')
    // Nothing reached disk, and the running process is untouched.
    expect(existsSync(join(dir, 'lanes.json'))).toBe(false)
    expect(app.registry.snapshot().lanes.map((entry) => entry.lane.name)).toEqual(['gundle'])
    await app.app.close()
  })

  it('refuses a path that collides with the admin path (FR-210)', async () => {
    const app = adminApp()
    const response = await createLane(app, 'squatter', '/admin')
    expect(response.statusCode).toBe(400)
    expect(response.body).toContain('collide')
    await app.app.close()
  })

  it('refuses a secret shorter than 16 characters (FR-211)', async () => {
    const app = adminApp()
    const response = await post(app, '/admin/lanes', laneFields({ plane_secret: 'short' }))
    expect(response.statusCode).toBe(400)
    expect(response.body).toContain('at least 16 characters')
    await app.app.close()
  })

  it('refuses a destination that is not an events endpoint', async () => {
    const app = adminApp()
    const response = await post(
      app,
      '/admin/lanes',
      laneFields({ openhands_url: 'http://upstream.test/webhooks/other' }),
    )
    expect(response.statusCode).toBe(400)
    expect(response.body).toContain('events endpoint')
    await app.app.close()
  })

  it('refuses a submission with no form token (AC-224)', async () => {
    const app = adminApp()
    const response = await postRaw(app, '/admin/lanes', laneFields())
    expect(response.statusCode).toBe(403)
    expect(app.registry.snapshot().lanes).toHaveLength(0)
    await app.app.close()
  })

  it('refuses a submission that is not the form content type (FR-236)', async () => {
    const app = adminApp()
    const response = await app.app.inject({
      method: 'POST',
      url: '/admin/lanes',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'gundle', path: GUNDLE_PATH }),
    })
    expect(response.statusCode).toBe(415)
    await app.app.close()
  })

  it('refuses the same token twice — a stale tab is redrawn, not applied (FR-236)', async () => {
    const app = adminApp()
    const page = await get(app, '/admin/new')
    const token = tokenOf(page.body)
    await post(app, '/admin/lanes', laneFields({ name: 'first', path: '/plane/first', token }))
    const second = await post(
      app,
      '/admin/lanes',
      laneFields({ name: 'second', path: '/plane/second', token }),
    )
    expect(second.statusCode).toBe(403)
    expect(second.body).toContain('open when this action ran')
    expect(app.registry.snapshot().lanes.map((entry) => entry.lane.name)).toEqual(['first'])
    await app.app.close()
  })
})

describe('edit (FR-208, AC-205)', () => {
  it('applies a condition change to the next delivery and keeps the stored secrets', async () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [LABEL_ID] }])
    const app = adminApp({ seed: [lane] })
    const saved = await editLane(app, lane.id, { label_ids: OTHER_ID })
    expect(saved.statusCode).toBe(200)
    const [entry] = app.registry.snapshot().lanes
    expect(entry?.lane.rules).toEqual([{ type: 'label', ids: [OTHER_ID] }])
    // Blank secret fields keep the stored values (§5.5, AC-206).
    expect(entry?.lane.planeSecret).toBe(TEST_PLANE_SECRET)
    expect(entry?.lane.openHandsSecret).toBe(TEST_OPENHANDS_SECRET)
    await app.app.close()
  })

  it('keeps the lane id across a rename (FR-233, AC-221)', async () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const app = adminApp({ seed: [lane] })
    await editLane(app, lane.id, { name: 'renamed' })
    expect(app.registry.snapshot().lanes[0]?.lane).toMatchObject({ id: lane.id, name: 'renamed' })
    await app.app.close()
  })

  it('prefills the edit form with the lane, but never with a secret (FR-227, AC-206)', async () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [LABEL_ID] }])
    // The picker can only prefill a ticked value it can name, which needs a catalog.
    const app = adminApp({ seed: [lane], catalog: true })
    const page = await get(app, `/admin/lane?id=${lane.id}`)
    expect(page.body).toContain('value="/plane/gundle"')
    expect(page.body).toContain(`value="${LABEL_ID}"`)
    expect(page.body).toContain('checked')
    expect(page.body).not.toContain(TEST_PLANE_SECRET)
    await app.app.close()
  })

  it('logs a path change as a warning the operator has to act on (§5.3)', async () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const app = adminApp({ seed: [lane] })
    await editLane(app, lane.id, { path: '/plane/gundle-v2' })
    expect(app.logger.warnLines.some((line) => line.message === 'lane-path-changed')).toBe(true)
    await app.app.close()
  })

  it('re-shows the new address and says Plane must be repointed (FR-235, AC-222)', async () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const app = adminApp({ seed: [lane] })
    const saved = await editLane(app, lane.id, { path: '/plane/gundle-v2' })
    expect(saved.body).toContain('/plane/gundle-v2')
    expect(saved.body).toContain('webhook at that address')
    await app.app.close()
  })

  it('names what changed in kind and never logs a secret value (FR-229)', async () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const app = adminApp({ seed: [lane] })
    const page = await get(app, `/admin/lane?id=${lane.id}`)
    await post(app, `/admin/lanes?id=${lane.id}`, {
      ...laneFields({
        token: tokenOf(page.body),
        path: '/plane/gundle-v2',
        openhands_url: 'http://other.test/api/automation/v1/events/org/other',
        plane_secret: 'a-different-secret-value',
      }),
    })
    const line = app.logger.lines.find((entry) => entry.message === 'lane-changed')
    expect(line).toMatchObject({
      kind: 'edited',
      lane: 'gundle',
      changed: ['path', 'destination', 'plane-secret-replaced'],
    })
    expect(JSON.stringify(line)).not.toContain('a-different-secret-value')
    expect(JSON.stringify(line)).not.toContain(TEST_PLANE_SECRET)
    await app.app.close()
  })

  it('refuses an unworkable definition naming the field and the reason (AC-207)', async () => {
    const app = adminApp()
    const response = await createLane(app, 'n'.repeat(81), GUNDLE_PATH)
    expect(response.statusCode).toBe(400)
    expect(response.body).toContain('name')
    expect(response.body).toContain('80 characters')
    await app.app.close()
  })

  it('reports a form for a lane that is gone as not found', async () => {
    const app = adminApp()
    const response = await get(app, `/admin/lane?id=${OTHER_ID}`)
    expect(response.statusCode).toBe(404)
    expect(response.body).toContain('deleted while this form was open')
    await app.app.close()
  })
})

describe('delete (FR-209, AC-203)', () => {
  it('deletes the lane, and the path answers 404 with no lane identity in the response', async () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const app = adminApp({ seed: [lane] })
    const page = await get(app, '/admin')
    const deleted = await post(app, `/admin/delete?id=${lane.id}`, { token: tokenOf(page.body) })
    expect(deleted.statusCode).toBe(200)
    expect(app.registry.snapshot().lanes).toHaveLength(0)
    const response = await app.app.inject({
      method: 'POST',
      url: GUNDLE_PATH,
      headers: FORM,
      body: '{}',
    })
    expect(response.statusCode).toBe(404)
    expect(response.body).not.toContain('gundle')
    await app.app.close()
  })

  it('reports a second delete as already gone rather than failing (FR-209)', async () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    // A second lane keeps the list non-empty, so the page still carries a form to post.
    const app = adminApp({ seed: [lane, testLane('other', '/plane/other', GUNDLE_URL)] })
    const first = await get(app, '/admin')
    await post(app, `/admin/delete?id=${lane.id}`, { token: tokenOf(first.body) })
    const second = await get(app, '/admin')
    const again = await post(app, `/admin/delete?id=${lane.id}`, { token: tokenOf(second.body) })
    expect(again.statusCode).toBe(200)
    expect(again.body).toContain('already deleted')
    await app.app.close()
  })
})

describe('the store and the delivery path are independent (FR-225)', () => {
  it('keeps delivering when the store cannot be written', async () => {
    const app = adminApp({ seed: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL)] })
    await createLane(app, 'other', '/plane/other')
    rmSync(join(dir, 'lanes.json'))
    mkdirSync(join(dir, 'lanes.json')) // a directory where the store wants a file: every write fails
    const failed = await post(app, '/admin/delete', {
      token: tokenOf((await get(app, '/admin')).body),
      id: app.registry.snapshot().lanes[0]?.lane.id ?? '',
    })
    expect(failed.statusCode).toBe(500)
    expect(failed.body).toContain('could not be written')
    // The running configuration is untouched — both lanes are still live, and
    // deliveries keep flowing even though the store could not be written.
    expect(app.registry.snapshot().lanes).toHaveLength(2)
    expect((await deliver(app)).statusCode).toBe(202)
    await app.app.close()
  })
})
