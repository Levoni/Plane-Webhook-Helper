import { describe, expect, it } from 'vitest'

import { type HandlerConfig } from '../src/config.js'
import { MAX_CATALOG_BYTES, MAX_PAGES, PlaneCatalog } from '../src/catalog.js'
import type { FetchLike, UpstreamRequest, UpstreamResponse } from '../src/forwarder.js'
import { captureLogger } from './helpers/captureLogger.js'
import { testConfig } from './helpers/testConfig.js'

const BASE = 'http://plane.test'
const LABELS = '/api/v1/workspaces/acme/projects/p1/labels/'
const STATES = '/api/v1/workspaces/acme/projects/p1/states/'
const MEMBERS = '/api/v1/workspaces/acme/members/'

const LABEL_ID = 'da2906b4-2183-48eb-b0d3-d445673f9940'
const STATE_ID = '7f37e150-905d-4800-933b-517a0642203d'
const USER_ID = '5718884f-b306-4c73-9799-9b4732abdeb7'

interface Stubbed {
  fetchImpl: FetchLike
  urls: string[]
  headers: Record<string, string>[]
  methods: string[]
  bodies: (unknown | undefined)[]
  signals: AbortSignal[]
}

/**
 * Routes by URL. A key without a query serves any query on that path, so a test
 * can name a collection once and only spell out the query when pagination is the
 * point. A value of `null` means "the connection fails". A URL no key covers is a
 * test bug, so it throws loudly instead of serving an empty body.
 */
function routeFor(routes: Record<string, unknown | null>, url: string): unknown | null | undefined {
  const path = url.replace(BASE, '')
  if (path in routes) return routes[path]
  const bare = path.split('?')[0] ?? path
  return routes[bare]
}

function stubCatalog(
  routes: Record<string, unknown | null>,
  statusErrors: Record<string, number> = {},
): Stubbed {
  const urls: string[] = []
  const headers: Record<string, string>[] = []
  const methods: string[] = []
  const bodies: (unknown | undefined)[] = []
  const signals: AbortSignal[] = []
  const fetchImpl: FetchLike = async (url, init: UpstreamRequest) => {
    urls.push(url)
    headers.push(init.headers)
    methods.push(init.method)
    bodies.push('body' in init ? init.body : undefined)
    signals.push(init.signal)
    const route = routeFor(routes, url)
    if (route === null) throw new Error('ECONNREFUSED')
    if (route === undefined) throw new Error(`no stub route for ${url}`)
    const bare = url.replace(BASE, '').split('?')[0] ?? url
    const status = statusErrors[bare]
    if (status !== undefined) {
      return { status, text: async () => '' }
    }
    const body = typeof route === 'string' ? route : JSON.stringify(route)
    const response: UpstreamResponse = { status: 200, text: async () => body }
    return response
  }
  return { fetchImpl, urls, headers, methods, bodies, signals }
}

function catalogFor(
  routes: Record<string, unknown | null>,
  overrides: Partial<HandlerConfig> = {},
) {
  const stub = stubCatalog(routes)
  const logger = captureLogger()
  const catalog = new PlaneCatalog(
    testConfig({
      planeApiUrl: BASE,
      planeApiToken: 'read-key',
      planeWorkspaceSlug: 'acme',
      planeProjectIds: ['p1'],
      ...overrides,
    }),
    stub.fetchImpl,
    logger.logger,
    () => new Date(1_700_000_000_000),
  )
  return { catalog, stub, logger }
}

const completeRoutes = {
  [LABELS]: { results: [{ id: LABEL_ID, name: 'needs-review' }], next_page_results: false },
  [STATES]: { results: [{ id: STATE_ID, name: 'In Progress' }], next_page_results: false },
  [MEMBERS]: [{ id: USER_ID, display_name: 'Levon', email: 'levon@test' }],
}

describe('refresh (FR-213)', () => {
  it('reads labels, states, and members and indexes them by id', async () => {
    const { catalog } = catalogFor(completeRoutes)
    const snapshot = await catalog.refresh()
    expect(snapshot?.complete).toBe(true)
    expect(snapshot?.names.label.get(LABEL_ID)).toBe('needs-review')
    expect(snapshot?.names.state.get(STATE_ID)).toBe('In Progress')
    expect(snapshot?.names.actor.get(USER_ID)).toBe('Levon')
    expect(snapshot?.index.label.has(LABEL_ID)).toBe(true)
    expect(snapshot?.error).toBeNull()
  })

  it('keeps the snapshot readable between refreshes', async () => {
    const { catalog } = catalogFor(completeRoutes)
    await catalog.refresh()
    expect(catalog.current()?.entries.label).toEqual([{ id: LABEL_ID, name: 'needs-review' }])
  })

  it('sends the read key as a GET, with no signature and no body (AC-215)', async () => {
    const { catalog, stub } = catalogFor(completeRoutes)
    await catalog.refresh()
    expect(stub.headers[0]?.['X-API-Key']).toBe('read-key')
    // A catalog read is not a delivery: it carries no lane secret and no signature.
    expect(Object.keys(stub.headers[0] ?? {}).sort()).toEqual(['X-API-Key', 'accept'])
    expect(stub.methods).toEqual(['GET', 'GET', 'GET'])
    expect(stub.bodies).toEqual([undefined, undefined, undefined])
  })

  it('follows next_cursor until next_page_results is false (FR-217)', async () => {
    const { catalog, stub } = catalogFor({
      [`${LABELS}?per_page=100`]: {
        results: [{ id: LABEL_ID, name: 'needs-review' }],
        next_page_results: true,
        next_cursor: '2',
      },
      [`${LABELS}?per_page=100&cursor=2`]: {
        results: [{ id: '11111111-1111-4111-8111-111111111111', name: 'bug' }],
        next_page_results: false,
      },
      [STATES]: { results: [], next_page_results: false },
      [MEMBERS]: [],
    })
    const snapshot = await catalog.refresh()
    expect(snapshot?.names.label.size).toBe(2)
    expect(stub.urls.filter((url) => url.includes(LABELS))).toHaveLength(2)
  })

  it('unions labels and states across every listed project (D18)', async () => {
    const { catalog } = catalogFor(
      {
        [LABELS]: { results: [{ id: LABEL_ID, name: 'needs-review' }], next_page_results: false },
        '/api/v1/workspaces/acme/projects/p2/labels/': {
          results: [{ id: '22222222-2222-4222-8222-222222222222', name: 'ops' }],
          next_page_results: false,
        },
        [STATES]: { results: [], next_page_results: false },
        '/api/v1/workspaces/acme/projects/p2/states/': { results: [], next_page_results: false },
        [MEMBERS]: [],
      },
      { planeProjectIds: ['p1', 'p2'] },
    )
    expect((await catalog.refresh())?.names.label.size).toBe(2)
  })

  it('requests a bounded page size and passes a timeout signal (FR-216)', async () => {
    const { catalog, stub } = catalogFor(completeRoutes, { catalogTimeoutMs: 250 })
    await catalog.refresh()
    expect(stub.urls[0]).toContain('per_page=100')
    expect(stub.signals[0]).toBeInstanceOf(AbortSignal)
    expect(stub.signals[0]?.aborted).toBe(false)
  })
})

describe('completeness and retention (FR-217, FR-219, AC-219)', () => {
  it('marks the refresh incomplete when a collection fails, and keeps the old entries', async () => {
    const { catalog } = catalogFor(completeRoutes)
    await catalog.refresh()
    const broken = stubCatalog({ ...completeRoutes, [STATES]: null })
    const snapshot = await catalog.refreshWith(broken.fetchImpl)
    expect(snapshot?.complete).toBe(false)
    expect(snapshot?.error).toContain('state')
    expect(snapshot?.names.label.get(LABEL_ID)).toBe('needs-review')
    expect(snapshot?.lastSuccessAtMs).toBe(1_700_000_000_000)
  })

  it('warns once per failed refresh with the age of the snapshot it kept', async () => {
    const first = catalogFor(completeRoutes)
    await first.catalog.refresh()
    const second = catalogFor({ ...completeRoutes, [MEMBERS]: null })
    // A second instance sharing nothing has no snapshot to keep: the warning
    // says the age is unknown rather than inventing one.
    await second.catalog.refresh()
    const warns = second.logger.warnLines.filter(
      (line) => line.message === 'catalog-refresh-failed',
    )
    expect(warns).toHaveLength(1)
    expect(warns[0]?.snapshot_age_ms).toBeNull()
  })

  it('treats a page that will not end as incomplete, not as a deleted label', async () => {
    const { catalog } = catalogFor({
      ...completeRoutes,
      [LABELS]: {
        results: [{ id: LABEL_ID, name: 'needs-review' }],
        next_page_results: true,
        next_cursor: 'never-ending',
      },
    })
    const snapshot = await catalog.refresh()
    expect(snapshot?.complete).toBe(false)
    expect(snapshot?.error).toContain('pages')
  })

  it('treats a page envelope it cannot read as incomplete', async () => {
    const { catalog } = catalogFor({
      ...completeRoutes,
      [LABELS]: '<html>502 Bad Gateway</html>',
    })
    const snapshot = await catalog.refresh()
    expect(snapshot?.complete).toBe(false)
    expect(snapshot?.error).toContain('page envelope')
  })

  it('treats an oversized response as incomplete (FR-216)', async () => {
    const { catalog } = catalogFor({
      ...completeRoutes,
      [LABELS]: JSON.stringify({
        results: [{ id: LABEL_ID, name: 'n'.repeat(MAX_CATALOG_BYTES) }],
        next_page_results: false,
      }),
    })
    const snapshot = await catalog.refresh()
    expect(snapshot?.complete).toBe(false)
    expect(snapshot?.error).toContain('bytes')
  })

  it('reports an unconfigured catalog without making any call', async () => {
    const { catalog, stub } = catalogFor(completeRoutes, { planeApiToken: null })
    expect(await catalog.refresh()).toBeNull()
    expect(catalog.configured()).toBe(false)
    expect(stub.urls).toHaveLength(0)
  })

  it.each([
    ['no API URL', { planeApiUrl: null }],
    ['no read key', { planeApiToken: null }],
    ['no workspace', { planeWorkspaceSlug: null }],
    ['no projects', { planeProjectIds: [] }],
  ])('is unconfigured when there is %s', async (_why, overrides) => {
    const { catalog, stub } = catalogFor(completeRoutes, overrides)
    expect(await catalog.refresh()).toBeNull()
    expect(stub.urls).toHaveLength(0)
  })

  it('treats a page that promises more but gives no cursor as incomplete', async () => {
    const { catalog } = catalogFor({
      ...completeRoutes,
      [LABELS]: { results: [{ id: LABEL_ID }], next_page_results: true },
    })
    const snapshot = await catalog.refresh()
    expect(snapshot?.complete).toBe(false)
    expect(snapshot?.error).toContain('pagination stopped without a cursor')
  })

  it('falls back to the id when a label has no name, and drops entries with no id at all', async () => {
    const { catalog } = catalogFor({
      ...completeRoutes,
      [LABELS]: {
        results: [{ id: LABEL_ID }, { id: 'no-name-label', name: '' }, { name: 'idless' }, null],
        next_page_results: false,
      },
    })
    const snapshot = await catalog.refresh()
    expect(snapshot?.names.label.get(LABEL_ID)).toBe(LABEL_ID)
    expect(snapshot?.names.label.get('no-name-label')).toBe('no-name-label')
    expect(snapshot?.entries.label).toHaveLength(2)
  })

  it('names a member by email when there is no display name, and by id when there is neither', async () => {
    const { catalog } = catalogFor({
      ...completeRoutes,
      [MEMBERS]: [{ id: USER_ID, email: 'levon@test' }, { id: 'ghost-1' }],
    })
    const snapshot = await catalog.refresh()
    expect(snapshot?.names.actor.get(USER_ID)).toBe('levon@test')
    expect(snapshot?.names.actor.get('ghost-1')).toBe('ghost-1')
  })

  it('treats a members response that is not an array as incomplete', async () => {
    const { catalog } = catalogFor({ ...completeRoutes, [MEMBERS]: '{ not json' })
    const snapshot = await catalog.refresh()
    expect(snapshot?.complete).toBe(false)
    expect(snapshot?.error).toContain('members response was not JSON')
  })

  it('treats a members envelope that is an object, not an array, as incomplete', async () => {
    const { catalog } = catalogFor({ ...completeRoutes, [MEMBERS]: { results: [] } })
    const snapshot = await catalog.refresh()
    expect(snapshot?.complete).toBe(false)
    expect(snapshot?.error).toContain('members response was not an array')
  })

  it('treats a page envelope that is JSON but not an object as incomplete', async () => {
    const { catalog } = catalogFor({ ...completeRoutes, [LABELS]: 'null' })
    const snapshot = await catalog.refresh()
    expect(snapshot?.complete).toBe(false)
    expect(snapshot?.error).toContain('page envelope')
  })

  it('reports a non-2xx read as incomplete, with the status (AC-219)', async () => {
    const stub = stubCatalog(completeRoutes, { [LABELS]: 403 })
    const catalog = new PlaneCatalog(
      testConfig({
        planeApiUrl: BASE,
        planeApiToken: 'read-key',
        planeWorkspaceSlug: 'acme',
        planeProjectIds: ['p1'],
      }),
      stub.fetchImpl,
      captureLogger().logger,
    )
    const snapshot = await catalog.refresh()
    expect(snapshot?.complete).toBe(false)
    expect(snapshot?.error).toContain('label page returned HTTP 403')
  })

  it('turns a thrown non-Error into a string, never a crash (§14)', async () => {
    const { catalog } = catalogFor(completeRoutes)
    const snapshot = await catalog.refreshWith(async () => {
      throw 'plain string failure'
    })
    expect(snapshot?.complete).toBe(false)
    expect(snapshot?.error).toContain('plain string failure')
  })

  it('keeps MAX_PAGES as the bound it claims to be', async () => {
    const { catalog, stub } = catalogFor({
      ...completeRoutes,
      [LABELS]: {
        results: [{ id: LABEL_ID, name: 'needs-review' }],
        next_page_results: true,
        next_cursor: 'again',
      },
    })
    await catalog.refresh()
    // The loop stops at the bound instead of paging forever.
    expect(stub.urls.filter((url) => url.includes(LABELS))).toHaveLength(MAX_PAGES)
  })
})
