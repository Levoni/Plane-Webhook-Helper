import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { Lane } from '../src/lanes.js'
import { laneToJson } from '../src/lanes.js'
import { ConfigError } from '../src/config.js'
import { LaneStore, STORE_VERSION, nodeStoreIo } from '../src/lane-store.js'
import type { HandlerConfig } from '../src/config.js'
import { GUNDLE_PATH, GUNDLE_URL, OPS_PATH, OPS_URL, testLane } from './helpers/testLanes.js'
import { testConfig } from './helpers/testConfig.js'

let dir: string
let path: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lane-store-'))
  path = join(dir, 'lanes.json')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** The store stamps this column, so it is excluded from round-trip equality. */
function withoutChangedAt(lane: Lane): Lane {
  return { ...lane, changedAt: null }
}

function store(overrides: Partial<HandlerConfig> = {}) {
  return new LaneStore(
    path,
    testConfig({ adminPath: '/admin', healthPath: '/healthz', ...overrides }),
  )
}

describe('changedAt (FR-216)', () => {
  /** A store whose clock the test sets, so the stamp is an exact value. */
  function clocked(at: string) {
    return new LaneStore(path, testConfig(), { ...nodeStoreIo, now: () => new Date(at) })
  }

  it('stamps the moment a lane is saved', () => {
    clocked('2026-03-01T10:00:00.000Z').save([testLane('gundle', GUNDLE_PATH, GUNDLE_URL)])
    expect(store().load()[0]?.changedAt).toBe('2026-03-01T10:00:00.000Z')
  })

  it('keeps the stamp while the lane is unchanged and refreshes it when it is not', () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    clocked('2026-03-01T10:00:00.000Z').save([lane])
    // A save that changes nothing — a catalog refresh, a sibling edit — must not
    // make the operator think this lane was edited.
    clocked('2026-04-01T10:00:00.000Z').save(store().load())
    expect(store().load()[0]?.changedAt).toBe('2026-03-01T10:00:00.000Z')
    clocked('2026-05-01T10:00:00.000Z').save([{ ...lane, name: 'renamed' }])
    expect(store().load()[0]?.changedAt).toBe('2026-05-01T10:00:00.000Z')
  })

  it('still writes when the previous document cannot be read (FR-225)', () => {
    // A store this process cannot parse must not block the fix: the write is what
    // the operator is trying to make, and its error is the one they need to see.
    writeFileSync(path, '{ not json')
    clocked('2026-06-01T10:00:00.000Z').save([testLane('gundle', GUNDLE_PATH, GUNDLE_URL)])
    expect(store().load()[0]?.changedAt).toBe('2026-06-01T10:00:00.000Z')
  })

  it('reads a hand-written lane with no stamp as null', () => {
    const { changedAt: _changedAt, ...bare } = laneToJson(
      testLane('gundle', GUNDLE_PATH, GUNDLE_URL),
    )
    writeFileSync(path, JSON.stringify({ version: STORE_VERSION, lanes: [bare] }))
    expect(store().load()[0]?.changedAt).toBeNull()
  })
})

describe('load (FR-202, FR-203)', () => {
  it('treats a missing file as an empty store and starts', () => {
    expect(store().load()).toEqual([])
  })

  it('reads back what it wrote, including the secrets', () => {
    const lanes = [
      testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [], 'plane-secret-value-1234'),
      testLane('ops', OPS_PATH, OPS_URL),
    ]
    store().save(lanes)
    // The store owns changedAt (FR-216), so the round trip is checked without it.
    expect(store().load().map(withoutChangedAt)).toEqual(lanes.map(withoutChangedAt))
  })

  it('fills starveAfter from the deployment, not the file (FR-234)', () => {
    const lanes = [testLane('gundle', GUNDLE_PATH, GUNDLE_URL)]
    store({ starveAfter: 7 }).save(lanes)
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { lanes: Record<string, unknown>[] }
    expect(raw.lanes[0]).not.toHaveProperty('starveAfter')
    expect(store({ starveAfter: 7 }).load()[0]?.starveAfter).toBe(7)
  })

  it.each([
    ['not JSON', '{ not json'],
    ['an array, not a document', '[]'],
    ['a version this build cannot read', JSON.stringify({ version: 99, lanes: [] })],
    ['a lane missing its id', JSON.stringify({ version: STORE_VERSION, lanes: [{ name: 'x' }] })],
    [
      'a duplicate path',
      JSON.stringify({ version: STORE_VERSION, lanes: [laneJson(), laneJson({ name: 'other' })] }),
    ],
  ])('refuses to start on a store that is %s (AC-217)', (_why, raw) => {
    writeFileSync(path, raw)
    expect(() => store().load()).toThrow(ConfigError)
    expect(() => store().load()).toThrow(path)
  })

  it('names the path when the file cannot be read at all', () => {
    mkdirSync(path)
    expect(() => store().load()).toThrow(`Lane store could not be read: ${path}`)
  })
})

describe('save (FR-211, §8 atomicity)', () => {
  it('writes a versioned document', () => {
    store().save([testLane('gundle', GUNDLE_PATH, GUNDLE_URL)])
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { version: number; lanes: unknown[] }
    expect(raw.version).toBe(STORE_VERSION)
    expect(raw.lanes).toHaveLength(1)
  })

  it('leaves the previous store untouched when the new one is invalid (FR-211)', () => {
    const good = [testLane('gundle', GUNDLE_PATH, GUNDLE_URL)]
    store().save(good)
    const before = readFileSync(path, 'utf8')
    const broken = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    broken.planeSecret = 'short'
    expect(() => store().save([broken])).toThrow('planeSecret: must be at least 16 characters')
    expect(readFileSync(path, 'utf8')).toBe(before)
    expect(store().load().map(withoutChangedAt)).toEqual(good.map(withoutChangedAt))
  })

  it('refuses a lane path that collides with the admin path (FR-210)', () => {
    expect(() => store().save([testLane('gundle', '/admin', GUNDLE_URL)])).toThrow(
      'must not collide with the health or admin path',
    )
  })

  it('leaves no temporary file behind', () => {
    store().save([testLane('gundle', GUNDLE_PATH, GUNDLE_URL)])
    expect(readFileSync(path, 'utf8')).toContain('gundle')
    // The rename is what makes the write atomic, so a leftover .tmp means the
    // swap never happened.
    expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([])
  })

  it('reports a write failure as a store error, not a crash (§14)', () => {
    mkdirSync(join(dir, 'lanes.json'))
    expect(() => store().save([testLane('gundle', GUNDLE_PATH, GUNDLE_URL)])).toThrow(
      `Lane store could not be written: ${path}`,
    )
  })
})

function laneJson(overrides: Record<string, unknown> = {}) {
  return {
    id: '4f1c9a2e-6b7d-4c3a-9f2b-1d8e5a7c0b34',
    name: 'gundle',
    path: GUNDLE_PATH,
    planeSecret: 'plane-secret-value-1234',
    openHandsUrl: GUNDLE_URL,
    openHandsSecret: 'openhands-secret-value-1234',
    rules: [],
    ...overrides,
  }
}
