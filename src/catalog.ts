import type { HandlerConfig } from './config.js'
import type { Logger } from './logging.js'
import type { FetchLike } from './forwarder.js'

export type CatalogKind = 'label' | 'state' | 'actor'
export const CATALOG_KINDS: CatalogKind[] = ['label', 'state', 'actor']

export interface CatalogEntry {
  id: string
  name: string
}

export interface CatalogSnapshot {
  /** FR-217: true only when every collection of every listed project paged out in full. */
  complete: boolean
  fetchedAtMs: number
  /** FR-219: the last COMPLETE refresh, so the screen can say how stale the list is. */
  lastSuccessAtMs: number | null
  entries: Record<CatalogKind, CatalogEntry[]>
  index: Record<CatalogKind, Set<string>>
  names: Record<CatalogKind, Map<string, string>>
  error: string | null
}

/** FR-216: a workspace with a pathological label name must not eat the 128 MB container. */
export const MAX_CATALOG_BYTES = 1_048_576
export const MAX_PAGES = 50
export const PAGE_SIZE = 100

interface Page {
  results: unknown[]
  next_page_results: unknown
  next_cursor: unknown
}

/** One project's labels or states: a URL plus the kind to name it by in a warning. */
interface Collection {
  kind: 'label' | 'state'
  url: string
}

/**
 * Everything a read needs, resolved once per refresh. Resolving it here is what
 * keeps the rest of the file free of `as string` casts: `access()` returning
 * null IS the "not configured" check.
 */
interface CatalogAccess {
  collections: Collection[]
  members: string
  token: string
}

/**
 * Reads the workspace's labels, states, and members so the operator can pick a
 * condition by name (FR-213) and so drift can be detected (FR-217).
 *
 * It never participates in a delivery (FR-221): the delivery path reads only the
 * snapshot this service last published. And it authenticates with the deployment
 * read key, never with a lane secret (AC-215) — a catalog read is not signed,
 * because there is nothing to verify.
 */
export class PlaneCatalog {
  private snapshot: CatalogSnapshot | null = null
  // Every failure path sets this before keepPrevious reads it, so a snapshot
  // always carries a reason rather than a null the operator has to guess about.
  private lastError = 'catalog read failed'

  constructor(
    private readonly config: HandlerConfig,
    private readonly fetchImpl: FetchLike,
    private readonly logger: Logger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  configured(): boolean {
    return this.access() !== null
  }

  current(): CatalogSnapshot | null {
    return this.snapshot
  }

  refresh(): Promise<CatalogSnapshot | null> {
    return this.refreshWith(this.fetchImpl)
  }

  /** The seam the tests use to make one collection fail after a good refresh. */
  async refreshWith(fetchImpl: FetchLike): Promise<CatalogSnapshot | null> {
    const access = this.access()
    if (access === null) return null
    const collected = await this.collect(fetchImpl, access)
    if (collected !== null) {
      this.snapshot = collected
      return collected
    }
    // FR-219: keep matching on the last-known identifiers; never fail closed on a read outage.
    return this.keepPrevious()
  }

  /** FR-219: a failed read replaces only the completeness flag, never the entries. */
  private keepPrevious(): CatalogSnapshot {
    const previous = this.snapshot
    const fetchedAtMs = this.now().getTime()
    const failed: CatalogSnapshot = {
      complete: false,
      fetchedAtMs,
      lastSuccessAtMs: previous === null ? null : previous.lastSuccessAtMs,
      ...this.kept(previous),
      error: this.lastError,
    }
    this.snapshot = failed
    this.logger.warn('catalog-refresh-failed', {
      reason: failed.error,
      snapshot_age_ms: lastSuccessAge(failed, fetchedAtMs),
    })
    return failed
  }

  /** What a failed read keeps: the entries it last read in full, or empty ones. */
  private kept(
    previous: CatalogSnapshot | null,
  ): Pick<CatalogSnapshot, 'entries' | 'index' | 'names'> {
    if (previous === null)
      return { entries: emptyEntries(), index: emptyIndex(), names: emptyNames() }
    return { entries: previous.entries, index: previous.index, names: previous.names }
  }

  private async collect(
    fetchImpl: FetchLike,
    access: CatalogAccess,
  ): Promise<CatalogSnapshot | null> {
    const entries = emptyEntries()
    for (const collection of access.collections) {
      const read = await this.readPages(fetchImpl, access, collection)
      if (read === null) return null
      entries[collection.kind].push(...read)
    }
    const members = await this.readMembers(fetchImpl, access)
    if (members === null) return null
    entries.actor.push(...members)
    const at = this.now().getTime()
    return {
      complete: true,
      fetchedAtMs: at,
      lastSuccessAtMs: at,
      entries,
      index: idsBy(entries),
      names: namesBy(entries),
      error: null,
    }
  }

  /** FR-217: a page that will not end is an incomplete read, not a deleted label. */
  private async readPages(
    fetchImpl: FetchLike,
    access: CatalogAccess,
    collection: Collection,
  ): Promise<CatalogEntry[] | null> {
    const out: CatalogEntry[] = []
    let cursor: string | null = null
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const query =
        cursor === null ? `per_page=${PAGE_SIZE}` : `per_page=${PAGE_SIZE}&cursor=${cursor}`
      const body = await this.get(
        fetchImpl,
        access.token,
        `${collection.url}?${query}`,
        `${collection.kind} page`,
      )
      if (body === null) return null
      const parsed = parsePage(body)
      if (parsed === null) {
        return this.fail(`${collection.kind} response was not a page envelope`)
      }
      out.push(
        ...parsed.results.map(toEntry).filter((entry): entry is CatalogEntry => entry !== null),
      )
      if (parsed.next_page_results !== true) return out
      if (typeof parsed.next_cursor !== 'string' || parsed.next_cursor === '') {
        return this.fail(`${collection.kind} pagination stopped without a cursor`)
      }
      cursor = parsed.next_cursor
    }
    return this.fail(`${collection.kind} exceeded ${MAX_PAGES} pages`)
  }

  /** Members is a bare array in Plane v1 — not paginated (Spec §16). */
  private async readMembers(
    fetchImpl: FetchLike,
    access: CatalogAccess,
  ): Promise<CatalogEntry[] | null> {
    const body = await this.get(fetchImpl, access.token, access.members, 'members')
    if (body === null) return null
    let parsed: unknown
    try {
      parsed = JSON.parse(body)
    } catch {
      return this.fail('members response was not JSON')
    }
    if (!Array.isArray(parsed)) {
      return this.fail('members response was not an array')
    }
    return parsed.map(toMemberEntry).filter((entry): entry is CatalogEntry => entry !== null)
  }

  /** FR-216: bounded by timeout and by size, and a failure is a string, never a throw. */
  private async get(
    fetchImpl: FetchLike,
    token: string,
    url: string,
    what: string,
  ): Promise<string | null> {
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        headers: { 'X-API-Key': token, accept: 'application/json' },
        signal: AbortSignal.timeout(this.config.catalogTimeoutMs),
      })
      if (response.status < 200 || response.status >= 300) {
        return this.fail(`${what} returned HTTP ${response.status}`)
      }
      const text = await response.text()
      if (text.length > MAX_CATALOG_BYTES) {
        return this.fail(`${what} exceeded ${MAX_CATALOG_BYTES} bytes`)
      }
      return text
    } catch (error: unknown) {
      return this.fail(`${what} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Records why this refresh is incomplete, then reports failure. */
  private fail(reason: string): null {
    this.lastError = reason
    return null
  }

  /** Null means the deployment gave this service no way to read Plane. */
  private access(): CatalogAccess | null {
    const { planeApiUrl, planeApiToken, planeWorkspaceSlug, planeProjectIds } = this.config
    if (planeApiUrl === null || planeApiToken === null || planeWorkspaceSlug === null) return null
    if (planeProjectIds.length === 0) return null
    const workspace = `${planeApiUrl}/api/v1/workspaces/${encodeURIComponent(planeWorkspaceSlug)}`
    const projects = planeProjectIds.map((id) => `${workspace}/projects/${encodeURIComponent(id)}`)
    return {
      // D18: a lane's conditions are matched across every project the deployment lists.
      collections: [
        ...projects.map((project) => ({ kind: 'label' as const, url: `${project}/labels/` })),
        ...projects.map((project) => ({ kind: 'state' as const, url: `${project}/states/` })),
      ],
      members: `${workspace}/members/`,
      token: planeApiToken,
    }
  }
}

function parsePage(body: string): Page | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  if (!Array.isArray(record.results)) return null
  return {
    results: record.results,
    next_page_results: record.next_page_results,
    next_cursor: record.next_cursor,
  }
}

function toEntry(value: unknown): CatalogEntry | null {
  if (value === null || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || record.id === '') return null
  const name = typeof record.name === 'string' ? record.name : ''
  return { id: record.id, name: name === '' ? record.id : name }
}

function toMemberEntry(value: unknown): CatalogEntry | null {
  if (value === null || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || record.id === '') return null
  const display = typeof record.display_name === 'string' ? record.display_name : ''
  const email = typeof record.email === 'string' ? record.email : ''
  return { id: record.id, name: display === '' ? (email === '' ? record.id : email) : display }
}

function emptyEntries(): Record<CatalogKind, CatalogEntry[]> {
  return { label: [], state: [], actor: [] }
}

function emptyIndex(): Record<CatalogKind, Set<string>> {
  return { label: new Set(), state: new Set(), actor: new Set() }
}

function emptyNames(): Record<CatalogKind, Map<string, string>> {
  return { label: new Map(), state: new Map(), actor: new Map() }
}

/** How stale the snapshot a failed read kept actually is, or null if it never succeeded. */
function lastSuccessAge(snapshot: CatalogSnapshot, fetchedAtMs: number): number | null {
  return snapshot.lastSuccessAtMs === null ? null : fetchedAtMs - snapshot.lastSuccessAtMs
}

function idsBy(entries: Record<CatalogKind, CatalogEntry[]>): Record<CatalogKind, Set<string>> {
  const out = emptyIndex()
  for (const kind of CATALOG_KINDS) for (const entry of entries[kind]) out[kind].add(entry.id)
  return out
}

function namesBy(
  entries: Record<CatalogKind, CatalogEntry[]>,
): Record<CatalogKind, Map<string, string>> {
  const out = emptyNames()
  for (const kind of CATALOG_KINDS)
    for (const entry of entries[kind]) out[kind].set(entry.id, entry.name)
  return out
}
