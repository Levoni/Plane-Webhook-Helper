import { describe, expect, it } from 'vitest'

import { readDraft, toLane, validateDraft } from '../src/admin/draft.js'
import { testConfig } from './helpers/testConfig.js'
import { GUNDLE_PATH, GUNDLE_URL, OPS_URL, testLane } from './helpers/testLanes.js'

const LABEL_ID = 'da2906b4-2183-48eb-b0d3-d445673f9940'
const STATE_ID = '7f37e150-905d-4800-933b-517a0642203d'
const ACTOR_ID = '11111111-1111-4111-8111-111111111111'

function fields(overrides: Record<string, string> = {}): URLSearchParams {
  return new URLSearchParams({
    name: 'gundle',
    path: GUNDLE_PATH,
    openhands_url: GUNDLE_URL,
    plane_secret: 'plane-secret-value-1234',
    openhands_secret: 'openhands-secret-value-1234',
    ...overrides,
  })
}

describe('readDraft', () => {
  it('reads the three condition kinds from the checkbox groups, in one rule per kind (FR-224)', () => {
    const draft = readDraft(
      fields({ label_ids: LABEL_ID, state_ids: STATE_ID, actor_ids: ACTOR_ID }),
    )
    expect(draft.rules).toEqual([
      { type: 'label', ids: [LABEL_ID] },
      { type: 'state', ids: [STATE_ID] },
      { type: 'actor', ids: [ACTOR_ID] },
    ])
  })

  it('collects every value of a repeated field name, which is how a checkbox group arrives', () => {
    const params = new URLSearchParams()
    params.append('name', 'gundle')
    params.append('path', GUNDLE_PATH)
    params.append('openhands_url', GUNDLE_URL)
    params.append('plane_secret', 'plane-secret-value-1234')
    params.append('openhands_secret', 'openhands-secret-value-1234')
    params.append('label_ids', LABEL_ID)
    params.append('label_ids', ACTOR_ID)
    expect(readDraft(params).rules).toEqual([{ type: 'label', ids: [LABEL_ID, ACTOR_ID] }])
  })

  it('ignores a ticked value that arrived empty', () => {
    const params = fields({ label_ids: '' })
    expect(readDraft(params).rules).toEqual([])
  })

  it('reads empty strings and a null id for fields the form never sent', () => {
    expect(readDraft(new URLSearchParams())).toEqual({
      id: null,
      name: '',
      path: '',
      openHandsUrl: '',
      planeSecret: '',
      openHandsSecret: '',
      rules: [],
    })
  })

  it('produces no rules when no condition is ticked — the lane forwards everything (FR-224, AC-216)', () => {
    expect(readDraft(fields()).rules).toEqual([])
  })
})

describe('toLane', () => {
  it('mints a new id for a lane that has none (FR-233)', () => {
    const lane = toLane(readDraft(fields()), null, testConfig())
    expect(lane.id).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('keeps the existing id on an edit, so live state survives (FR-233, AC-221)', () => {
    const existing = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const draft = readDraft(fields({ id: existing.id }))
    expect(toLane(draft, existing, testConfig()).id).toBe(existing.id)
  })

  it('keeps the stored id when the form did not carry one (FR-233)', () => {
    const existing = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const draft = readDraft(fields())
    expect(toLane(draft, existing, testConfig()).id).toBe(existing.id)
  })

  it('a blank secret keeps the stored one (FR-227, AC-206)', () => {
    const existing = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const draft = readDraft(fields({ id: existing.id, plane_secret: '', openhands_secret: '' }))
    const lane = toLane(draft, existing, testConfig())
    expect(lane.planeSecret).toBe(existing.planeSecret)
    expect(lane.openHandsSecret).toBe(existing.openHandsSecret)
  })

  it('a supplied secret replaces the stored one (AC-206)', () => {
    const existing = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const draft = readDraft(fields({ id: existing.id, plane_secret: 'a-different-secret-value' }))
    expect(toLane(draft, existing, testConfig()).planeSecret).toBe('a-different-secret-value')
  })

  it('a blank secret on a NEW lane stays blank, so validation refuses it', () => {
    const lane = toLane(readDraft(fields({ plane_secret: '' })), null, testConfig())
    expect(lane.planeSecret).toBe('')
  })

  it('applies the deployment starve threshold, not a form field (FR-234)', () => {
    const lane = toLane(readDraft(fields()), null, testConfig({ starveAfter: 9 }))
    expect(lane.starveAfter).toBe(9)
  })
})

describe('validateDraft (FR-210, FR-211)', () => {
  const config = testConfig()

  it('accepts a workable lane', () => {
    const lane = toLane(readDraft(fields()), null, config)
    const result = validateDraft(lane, [], config)
    expect(result.ok).toBe(true)
  })

  it('returns the lane validation read back, not the one it was handed', () => {
    const lane = toLane(readDraft(fields()), null, config)
    const result = validateDraft(lane, [], config)
    if (!result.ok) throw new Error('should have been accepted')
    expect(result.lane).toEqual(lane)
  })

  it('refuses a path another lane already uses, naming the field', () => {
    const other = testLane('ops', GUNDLE_PATH, OPS_URL)
    const result = validateDraft(toLane(readDraft(fields()), null, config), [other], config)
    expect(result).toEqual({ ok: false, message: 'lane "gundle" — path: duplicate lane path' })
  })

  it('lets a lane keep its own path when it is the lane being edited', () => {
    const existing = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const edited = toLane(
      readDraft(fields({ id: existing.id, name: 'gundle-renamed' })),
      existing,
      config,
    )
    const result = validateDraft(edited, [], config)
    // `others` excludes the lane being edited, or every edit would collide with itself.
    expect(result.ok).toBe(true)
  })

  it('refuses a destination another lane already uses (§5.2)', () => {
    const other = testLane('ops', '/plane/ops', GUNDLE_URL)
    const result = validateDraft(toLane(readDraft(fields()), null, config), [other], config)
    expect(result.ok).toBe(false)
    if (!result.ok)
      expect(result.message).toContain('two lanes may not share one OpenHands destination')
  })

  it('refuses the health path and the admin path (FR-210)', () => {
    const health = validateDraft(
      toLane(readDraft(fields({ path: '/healthz' })), null, config),
      [],
      config,
    )
    const admin = validateDraft(
      toLane(readDraft(fields({ path: '/admin' })), null, config),
      [],
      config,
    )
    expect(health.ok).toBe(false)
    expect(admin.ok).toBe(false)
  })

  it('refuses a secret that is too short, naming the field and the reason (FR-211, §5.2)', () => {
    const result = validateDraft(
      toLane(readDraft(fields({ plane_secret: 'short' })), null, config),
      [],
      config,
    )
    expect(result).toEqual({
      ok: false,
      message: 'lane "gundle" — planeSecret: must be at least 16 characters',
    })
  })

  it('refuses a destination that is not an OpenHands events endpoint', () => {
    const result = validateDraft(
      toLane(readDraft(fields({ openhands_url: 'http://openhands.test/webhooks' })), null, config),
      [],
      config,
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('must point at an OpenHands events endpoint')
  })

  it('refuses a path with Fastify route syntax (§12 abuse surface)', () => {
    const result = validateDraft(
      toLane(readDraft(fields({ path: '/plane/:who' })), null, config),
      [],
      config,
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('route syntax')
  })

  it('refuses more than one rule of a kind (FR-210)', () => {
    const lane = toLane(readDraft(fields()), null, config)
    const result = validateDraft(
      {
        ...lane,
        rules: [
          { type: 'label', ids: [LABEL_ID] },
          { type: 'label', ids: [ACTOR_ID] },
        ],
      },
      [],
      config,
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('at most one rule per type')
  })
})
