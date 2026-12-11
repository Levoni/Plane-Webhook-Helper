import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ADMIN_ROUTE_SUFFIXES, adminRoutePaths, reservedLanePaths } from '../src/admin/paths.js'
import { LaneStore } from '../src/lane-store.js'
import { testConfig, TEST_OPENHANDS_SECRET, TEST_PLANE_SECRET } from './helpers/testConfig.js'
import { GUNDLE_URL, testLane } from './helpers/testLanes.js'
import { buildTestApp } from './helpers/buildTestApp.js'
import { JSON_HEADERS } from './helpers/delivery.js'
import { v2 } from './helpers/v2payload.js'

const FORM = { 'content-type': 'application/x-www-form-urlencoded' }

let dir: string
let storePath: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'reserved-'))
  storePath = join(dir, 'lanes.json')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function tokenOf(body: string): string {
  const match = /name="token" value="([^"]+)"/.exec(body)
  if (match === null || match[1] === undefined) throw new Error('no token in the page')
  return match[1]
}

function fieldsFor(path: string): string {
  return new URLSearchParams({
    name: 'shadow',
    path,
    openhands_url: GUNDLE_URL,
    plane_secret: TEST_PLANE_SECRET,
    openhands_secret: TEST_OPENHANDS_SECRET,
  }).toString()
}

describe('a lane may not take a path the admin surface answers on (FR-210)', () => {
  it.each(ADMIN_ROUTE_SUFFIXES.map((suffix) => [`/admin${suffix}`]))(
    'refuses %s as a lane path, naming the field',
    async (path) => {
      const app = buildTestApp({ lanes: [], admin: true, config: { laneStorePath: storePath } })
      const page = await app.app.inject({ method: 'GET', url: '/admin/new' })
      const saved = await app.app.inject({
        method: 'POST',
        url: '/admin/lanes',
        headers: FORM,
        body: `${fieldsFor(path)}&token=${tokenOf(page.body)}`,
      })
      expect(saved.statusCode).toBe(400)
      expect(saved.body).toContain('path')
      // Nothing was written: not to the store, not to the running configuration.
      expect(app.registry.snapshot().lanes).toHaveLength(0)
      expect(new LaneStore(storePath, testConfig()).load()).toHaveLength(0)
      await app.app.close()
    },
  )

  it('refuses a hand-edited store that puts a lane on an admin subpath', () => {
    const lane = { ...testLane('shadow', '/admin/lanes', GUNDLE_URL) }
    const store = new LaneStore(storePath, testConfig())
    // Write the document behind the store's back, the way an operator editing the
    // file by hand would.
    writeFileSync(
      storePath,
      JSON.stringify({
        version: 1,
        lanes: [
          {
            id: lane.id,
            name: lane.name,
            path: lane.path,
            openhandsUrl: lane.openHandsUrl,
            openhandsSecret: lane.openHandsSecret,
            planeSecret: lane.planeSecret,
            rules: [],
          },
        ],
      }),
    )
    expect(() => store.load()).toThrow(/path/)
  })

  it('the reserved set is exactly the paths the admin surface registers', async () => {
    const app = buildTestApp({ lanes: [], admin: true, config: { laneStorePath: storePath } })
    // Every reserved path is answered by the admin surface, so the constant in
    // src/admin/paths.ts cannot drift from the registrations in src/admin/routes.ts.
    for (const path of adminRoutePaths('/admin')) {
      const asGet = await app.app.inject({ method: 'GET', url: path })
      const asPost = await app.app.inject({
        method: 'POST',
        url: path,
        headers: FORM,
        body: 'name=x',
      })
      // The lane wildcard answers an unknown path with JSON `{ error: 'unknown-path' }`.
      // Every reserved path must be answered by the admin surface on at least one
      // verb, or the constant in src/admin/paths.ts no longer describes what
      // src/admin/routes.ts registers.
      const answered = [asGet, asPost].some(
        (response) => !(response.headers['content-type'] ?? '').includes('application/json'),
      )
      expect(answered, path).toBe(true)
    }
    expect(reservedLanePaths('/healthz', '/admin')).toEqual([
      '/healthz',
      '/admin',
      '/admin/new',
      '/admin/lane',
      '/admin/lanes',
      '/admin/delete',
    ])
    await app.app.close()
  })

  it('writes the store owner-read/write only', () => {
    // Windows reports POSIX mode bits unreliably; CI runs this on Linux.
    if (process.platform === 'win32') return
    const store = new LaneStore(storePath, testConfig())
    store.save([testLane('gundle', '/plane/gundle', GUNDLE_URL)])
    expect(statSync(storePath).mode & 0o777).toBe(0o600)
  })
})

describe('the health body carries no secret (AC-212)', () => {
  it('names the lane and its destination host, and neither signing secret', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', '/plane/gundle', GUNDLE_URL)],
      upstream: { status: 200, body: '{}' },
    })
    await app.app.inject({
      method: 'POST',
      url: '/plane/gundle',
      headers: JSON_HEADERS,
      payload: Buffer.from(JSON.stringify(v2({ event_id: 'health-1' }))),
    })
    const health = await app.app.inject({ method: 'GET', url: '/healthz' })
    expect(health.statusCode).toBe(200)
    expect(health.body).toContain('gundle')
    expect(health.body).not.toContain(TEST_PLANE_SECRET)
    expect(health.body).not.toContain(TEST_OPENHANDS_SECRET)
    await app.app.close()
  })
})
