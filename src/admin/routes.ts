import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'

import type { CatalogEntry, CatalogKind, PlaneCatalog } from '../catalog.js'
import type { HandlerConfig } from '../config.js'
import { ConfigError } from '../config.js'
import type { LaneRegistry, LaneRuntime } from '../lane-registry.js'
import type { LaneStore } from '../lane-store.js'
import type { Lane, LaneRule, RuleType } from '../lanes.js'
import type { Logger } from '../logging.js'
import type { FormTokens } from './form-token.js'
import { readDraft, toLane, validateDraft } from './draft.js'
import type { CatalogView, FormModel, LaneRow, PageModel } from './render.js'
import { renderForm, renderList } from './render.js'

const HTML = 'text/html; charset=utf-8'

export interface AdminDeps {
  config: HandlerConfig
  logger: Logger
  store: LaneStore
  registry: LaneRegistry
  catalog: PlaneCatalog
  tokens: FormTokens
  now: () => Date
}

/**
 * The configuration surface (FR-206..FR-213). Every route here is a LITERAL
 * path: a lane is named by a query parameter, never by a route parameter, so the
 * admin surface registers no pattern that a lane path could collide with and the
 * delivery routes stay exactly as they are (Spec §7.2).
 */
export function registerAdmin(app: FastifyInstance, deps: AdminDeps): void {
  const base = deps.config.adminPath
  // A route added here must also be added to ADMIN_ROUTE_SUFFIXES in
  // `src/admin/paths.js`, or a lane could be created on that path and silently
  // shadow it (Fastify prefers the static route over the lane wildcard).
  app.get(base, async (req, reply) => listScreen(deps, reply, null))
  app.get(`${base}/new`, async (req, reply) => formScreen(deps, reply, null))
  app.get(`${base}/lane`, async (req, reply) => editScreen(deps, req, reply))
  app.post(`${base}/lanes`, async (req, reply) => saveLane(deps, req, reply))
  app.post(`${base}/delete`, async (req, reply) => deleteLane(deps, req, reply))
}

/** FR-220: opening a screen refreshes the catalog, so a deleted label shows up. */
async function refreshOnOpen(deps: AdminDeps): Promise<void> {
  if (!deps.catalog.configured()) return
  await deps.catalog.refresh()
  deps.registry.applyStatuses()
}

const EMPTY_ENTRIES: Record<CatalogKind, CatalogEntry[]> = { label: [], state: [], actor: [] }

function catalogView(deps: AdminDeps): CatalogView {
  const snapshot = deps.catalog.current()
  const configured = deps.catalog.configured()
  const message = messageOf(configured, snapshot)
  return {
    configured,
    message,
    projects: deps.config.planeProjectIds,
    entries: snapshot?.entries ?? EMPTY_ENTRIES,
  }
}

function messageOf(
  configured: boolean,
  snapshot: { complete: boolean; error: string | null } | null,
): string | null {
  if (!configured) {
    return 'Plane API access is not configured, so the condition pickers are unavailable. A lane with no conditions can still be created.'
  }
  if (snapshot === null) return 'The workspace list has not been read yet.'
  // FR-219: an incomplete read keeps matching on saved identifiers, but the
  // pickers cannot be trusted, and the screen says so (§5.7).
  return snapshot.complete
    ? null
    : `The workspace list is incomplete: ${snapshot.error ?? 'read failed'}`
}

function rowOf(deps: AdminDeps, entry: LaneRuntime): LaneRow {
  const lane = entry.lane
  const snapshot = deps.catalog.current()
  return {
    id: lane.id,
    name: lane.name,
    path: lane.path,
    openhandsHost: hostOf(lane.openHandsUrl),
    conditions: lane.rules.map((rule) => ({
      kind: rule.type,
      summary: rule.ids.map((id) => snapshot?.names[rule.type].get(id) ?? id).join(', '),
    })),
    // §12: presence only. A stored secret is never rendered.
    planeSecretSet: lane.planeSecret !== '',
    openHandsSecretSet: lane.openHandsSecret !== '',
    status: entry.status,
    missing: entry.missing,
    pending: entry.pending,
    changedAt: lane.changedAt,
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

function pageModel(deps: AdminDeps, notice: string | null, error: string | null): PageModel {
  return {
    adminPath: deps.config.adminPath,
    token: deps.tokens.issue(),
    catalog: catalogView(deps),
    notice,
    error,
    lanes: deps.registry.snapshot().lanes.map((entry) => rowOf(deps, entry)),
  }
}

async function listScreen(deps: AdminDeps, reply: FastifyReply, notice: string | null) {
  await refreshOnOpen(deps)
  return reply.type(HTML).send(renderList(pageModel(deps, notice, null)))
}

function formModel(
  deps: AdminDeps,
  lane: FormModel['lane'],
  selected: Record<CatalogKind, string[]>,
  error: string | null,
  secrets?: FormModel['secrets'],
): FormModel {
  const { lanes: _lanes, ...rest } = pageModel(deps, null, error)
  return { ...rest, lane, selected, secrets }
}

const NO_SELECTION: Record<CatalogKind, string[]> = { label: [], state: [], actor: [] }

function selectedOf(rules: LaneRule[]): Record<CatalogKind, string[]> {
  const selected: Record<CatalogKind, string[]> = { label: [], state: [], actor: [] }
  for (const rule of rules) selected[rule.type].push(...rule.ids)
  return selected
}

async function formScreen(deps: AdminDeps, reply: FastifyReply, error: string | null) {
  await refreshOnOpen(deps)
  return reply.type(HTML).send(renderForm(formModel(deps, null, NO_SELECTION, error)))
}

/** FR-236: a form for a lane that is gone is a 404, not a blank form. */
async function editScreen(deps: AdminDeps, req: FastifyRequest, reply: FastifyReply) {
  await refreshOnOpen(deps)
  const id = queryId(req)
  const entry = entryOf(deps, id)
  if (entry === undefined) {
    return reply
      .code(404)
      .type(HTML)
      .send(renderList(pageModel(deps, null, 'That lane was deleted while this form was open.')))
  }
  return reply.type(HTML).send(
    renderForm(
      formModel(
        deps,
        {
          name: entry.lane.name,
          path: entry.lane.path,
          openHandsUrl: entry.lane.openHandsUrl,
          id: entry.lane.id,
        },
        selectedOf(entry.lane.rules),
        null,
        { planeSecretSet: true, openHandsSecretSet: true },
      ),
    ),
  )
}

function queryId(req: FastifyRequest): string | null {
  const query = req.query as Record<string, unknown>
  const value = query.id
  return typeof value === 'string' && value !== '' ? value : null
}

function entryOf(deps: AdminDeps, id: string | null) {
  if (id === null) return undefined
  return deps.registry.snapshot().lanes.find((entry) => entry.lane.id === id)
}

/**
 * Fastify's urlencoded parser turns a repeated key into an array, which is what a
 * checkbox group is. Rebuilt as URLSearchParams so `readDraft` sees the same shape
 * a browser sent.
 */
/**
 * The app registers a catch-all content-type parser that hands every body through
 * as a Buffer, because the delivery path needs the raw bytes to verify the Plane
 * signature (src/app.ts). So a form body arrives unparsed, and reading it is this
 * function's job rather than Fastify's.
 */
function paramsOf(body: unknown): URLSearchParams {
  if (typeof body === 'string') return new URLSearchParams(body)
  if (Buffer.isBuffer(body)) return new URLSearchParams(body.toString('utf8'))
  const params = new URLSearchParams()
  if (body === null || typeof body !== 'object') return params
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item === 'string') params.append(key, item)
    }
  }
  return params
}

function formGuard(deps: AdminDeps, req: FastifyRequest, reply: FastifyReply) {
  const type = req.headers['content-type'] ?? ''
  // FR-236: the screen posts one content type. Anything else is not this form.
  if (!type.startsWith('application/x-www-form-urlencoded')) {
    return reply
      .code(415)
      .type(HTML)
      .send(renderList(pageModel(deps, null, 'This screen posts urlencoded forms only.')))
  }
  const params = paramsOf(req.body)
  if (!deps.tokens.accept(params.get('token'))) {
    // FR-236: a tab that is not the one this action came from is redrawn with a
    // fresh token rather than applied.
    return reply
      .code(403)
      .type(HTML)
      .send(
        renderList(
          pageModel(
            deps,
            null,
            'That form was open when this action ran. Copy your entries and try again.',
          ),
        ),
      )
  }
  return null
}

/**
 * FR-211: a refused save names the field and the reason, keeps what was typed, and
 * writes nothing.
 */
function refusedSave(
  deps: AdminDeps,
  _req: FastifyRequest,
  reply: FastifyReply,
  draft: ReturnType<typeof readDraft>,
  existing: Lane | null,
  message: string,
) {
  const id = existing === null ? null : existing.id
  return reply
    .code(400)
    .type(HTML)
    .send(
      renderForm(
        formModel(
          deps,
          {
            name: draft.name,
            path: draft.path,
            openHandsUrl: draft.openHandsUrl,
            ...(id === null ? {} : { id }),
          },
          selectedOf(draft.rules),
          message,
          existing === null ? undefined : { planeSecretSet: true, openHandsSecretSet: true },
        ),
      ),
    )
}

function currentLanes(deps: AdminDeps): Lane[] {
  return deps.registry.snapshot().lanes.map((entry) => entry.lane)
}

async function saveLane(deps: AdminDeps, req: FastifyRequest, reply: FastifyReply) {
  await refreshOnOpen(deps)
  const guard = formGuard(deps, req, reply)
  if (guard !== null) return guard

  const params = paramsOf(req.body)
  const id = queryId(req) ?? params.get('id')
  const current = currentLanes(deps)
  const existing = id === null ? undefined : current.find((lane) => lane.id === id)
  const draft = readDraft(params)
  const candidate = toLane(draft, existing ?? null, deps.config)
  // The lane being edited is excluded from the uniqueness set, or it would
  // collide with its own name, path, and destination.
  const others = current.filter((lane) => lane.id !== candidate.id)
  const result = validateDraft(candidate, others, deps.config)
  if (!result.ok) return refusedSave(deps, req, reply, draft, existing ?? null, result.message)

  const next = [...others, result.lane]
  const stored = persist(deps, next, reply)
  if (stored === null) return stored
  deps.registry.apply(next)
  logChange(deps, existing ?? null, result.lane)
  return listScreen(deps, reply, noticeOf(existing ?? null, result.lane))
}

/** FR-225: a store write failure is reported, and the running process is untouched. */
function persist(deps: AdminDeps, next: Lane[], reply: FastifyReply): 'ok' | null {
  try {
    deps.store.save(next)
    return 'ok'
  } catch (error: unknown) {
    const reason =
      error instanceof ConfigError ? error.message : 'the lane store could not be written'
    deps.logger.error('lane-store-failed', { error: reason })
    reply
      .code(500)
      .type(HTML)
      .send(renderList(pageModel(deps, null, reason)))
    return null
  }
}

function noticeOf(existing: Lane | null, lane: Lane): string {
  if (existing !== null && existing.path !== lane.path) {
    // FR-235/AC-222: the operator has to go repoint the webhook in Plane.
    return `Saved ${lane.name} at ${lane.path}. Point Plane's webhook at that address — ${existing.path} now answers 404.`
  }
  return `Saved ${lane.name} at ${lane.path}. The next delivery uses it.`
}

async function deleteLane(deps: AdminDeps, req: FastifyRequest, reply: FastifyReply) {
  await refreshOnOpen(deps)
  const guard = formGuard(deps, req, reply)
  if (guard !== null) return guard

  const params = paramsOf(req.body)
  const id = queryId(req) ?? params.get('id')
  const current = currentLanes(deps)
  const victim = id === null ? undefined : current.find((lane) => lane.id === id)
  if (victim === undefined) {
    // FR-209: two tabs, one lane. The second delete is a no-op the operator is
    // told about, not an error.
    return listScreen(deps, reply, 'That lane was already deleted.')
  }
  const next = current.filter((lane) => lane.id !== victim.id)
  const stored = persist(deps, next, reply)
  if (stored === null) return stored
  deps.registry.apply(next)
  // FR-229: what changed, never a secret value.
  deps.logger.info('lane-changed', {
    kind: 'deleted',
    lane: victim.name,
    lane_id: victim.id,
    path: victim.path,
    changed: [],
  })
  return listScreen(deps, reply, `Deleted ${victim.name}. Remove the matching webhook in Plane.`)
}

const SECRET_CHANGES = ['plane-secret-replaced', 'openhands-secret-replaced'] as const

/**
 * FR-229: the log names the lane and the KINDS that changed. A secret change is
 * reported as having happened — the value never appears in a log line.
 */
function changedKinds(before: Lane | null, after: Lane): string[] {
  if (before === null) {
    return after.rules.filter((rule) => rule.ids.length > 0).map((rule) => rule.type)
  }
  const changed: string[] = []
  for (const kind of ['label', 'state', 'actor'] as RuleType[]) {
    const was = ruleIds(before.rules, kind)
    const now = ruleIds(after.rules, kind)
    if (was.join(',') !== now.join(',')) changed.push(kind)
  }
  if (before.path !== after.path) changed.push('path')
  if (before.openHandsUrl !== after.openHandsUrl) changed.push('destination')
  if (before.planeSecret !== after.planeSecret) changed.push(SECRET_CHANGES[0])
  if (before.openHandsSecret !== after.openHandsSecret) changed.push(SECRET_CHANGES[1])
  return changed
}

function ruleIds(rules: LaneRule[], kind: RuleType): string[] {
  return rules.find((rule) => rule.type === kind)?.ids ?? []
}

function logChange(deps: AdminDeps, before: Lane | null, after: Lane): void {
  const changed = changedKinds(before, after)
  deps.logger.info('lane-changed', {
    kind: before === null ? 'created' : 'edited',
    lane: after.name,
    lane_id: after.id,
    path: after.path,
    changed,
  })
  if (before !== null && before.path !== after.path) {
    // §5.3: the old address starts answering 404, and only Plane can repoint it.
    deps.logger.warn('lane-path-changed', {
      lane: after.name,
      old_path: before.path,
      new_path: after.path,
      note: "update the webhook URL in Plane's automation rules",
    })
  }
}
