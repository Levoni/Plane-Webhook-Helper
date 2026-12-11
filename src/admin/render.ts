import type { CatalogEntry, CatalogKind } from '../catalog.js'
import type { LaneStatus, MissingCondition } from '../lane-status.js'

/**
 * §12: lane names and Plane display names are operator- and workspace-supplied
 * text. A label named `<img src=x onerror=...>` must not execute in the
 * operator's browser, so every interpolation goes through here.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export interface LaneRow {
  id: string
  name: string
  path: string
  openhandsHost: string
  conditions: { kind: string; summary: string }[]
  planeSecretSet: boolean
  openHandsSecretSet: boolean
  status: LaneStatus
  missing: MissingCondition[]
  pending: MissingCondition[]
  changedAt: string | null
}

export interface CatalogView {
  configured: boolean
  /** FR-219 / §5.7: what the operator is told when the pickers cannot be trusted. */
  message: string | null
  projects: string[]
  entries: Record<CatalogKind, CatalogEntry[]>
}

export interface PageModel {
  adminPath: string
  token: string
  catalog: CatalogView
  notice: string | null
  error: string | null
  lanes: LaneRow[]
}

export interface FormModel extends Omit<PageModel, 'lanes'> {
  lane: { name: string; path: string; openHandsUrl: string; id?: string } | null
  selected: Record<CatalogKind, string[]>
  secrets?: { planeSecretSet: boolean; openHandsSecretSet: boolean }
}

const KINDS: CatalogKind[] = ['label', 'state', 'actor']

/** The picker legend an operator reads, not the internal kind name. */
const KIND_LABEL: Record<CatalogKind, string> = {
  label: 'Labels',
  state: 'States',
  actor: 'Actors',
}

function layout(title: string, body: string): string {
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>` +
    `<style>body{font:14px/1.5 system-ui,sans-serif;margin:2rem auto;max-width:60rem;padding:0 1rem}` +
    `table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:.4rem .6rem;text-align:left}` +
    `.notice{background:#e8f5e9;padding:.6rem}.error{background:#fdecea;padding:.6rem}` +
    `.needs-attention{background:#fff3cd}.unverified{background:#eef}</style></head><body>${body}</body></html>`
  )
}

/** What a banner needs. Both page models carry these three, and neither has to expose the rest. */
interface BannerModel {
  notice: string | null
  error: string | null
  catalog: CatalogView
}

function banner(model: BannerModel): string {
  const notice = model.notice === null ? '' : `<p class="notice">${escapeHtml(model.notice)}</p>`
  const error = model.error === null ? '' : `<p class="error">${escapeHtml(model.error)}</p>`
  const catalog =
    model.catalog.message === null
      ? ''
      : `<p class="error">${escapeHtml(model.catalog.message)}</p>`
  return `${notice}${error}${catalog}`
}

function conditionCell(row: LaneRow): string {
  if (row.conditions.length === 0) return 'everything (no conditions)'
  return row.conditions.map((c) => `${escapeHtml(c.kind)}: ${escapeHtml(c.summary)}`).join('<br>')
}

function detailOf(list: MissingCondition[]): string {
  return list.map((entry) => `${entry.kind}: ${entry.ids.map(escapeHtml).join(', ')}`).join('; ')
}

function statusCell(row: LaneRow): string {
  if (row.status === 'needs-attention') {
    return `<span class="needs-attention">needs attention — ${detailOf(row.missing)}</span>`
  }
  if (row.status === 'unverified') {
    return '<span class="unverified">unverified — the workspace list could not be read</span>'
  }
  if (row.pending.length > 0) {
    return `ok — not in the latest list (1 of 2): ${detailOf(row.pending)}`
  }
  return 'ok'
}

/** FR-232 and AC-210: the values the operator must copy into Plane and OpenHands. */
function setupCell(row: LaneRow): string {
  return (
    `Plane webhook URL: <code>http://&lt;this host&gt;${escapeHtml(row.path)}</code><br>` +
    `Forwards to: <code>${escapeHtml(row.openhandsHost)}</code><br>` +
    '<small>The Plane webhook needs its own secret, and the OpenHands source row needs its own.</small>'
  )
}

function laneRow(model: PageModel, row: LaneRow): string {
  const edit = `${escapeHtml(model.adminPath)}/lane?id=${encodeURIComponent(row.id)}`
  return (
    `<tr class="${row.status}">` +
    `<td>${escapeHtml(row.name)}</td>` +
    `<td><code>${escapeHtml(row.path)}</code></td>` +
    `<td>${setupCell(row)}</td>` +
    `<td>${conditionCell(row)}</td>` +
    `<td>Plane webhook secret: ${row.planeSecretSet ? 'set' : 'not set'}<br>` +
    `OpenHands secret: ${row.openHandsSecretSet ? 'set' : 'not set'}</td>` +
    `<td>${statusCell(row)}</td>` +
    `<td>${row.changedAt === null ? '' : escapeHtml(row.changedAt)}</td>` +
    `<td><a href="${edit}">Edit</a>` +
    `<form method="post" action="${escapeHtml(model.adminPath)}/delete" ` +
    `onsubmit="return confirm('Delete this lane? Its address stops answering, and you must remove the matching Plane webhook.')" ` +
    'style="display:inline">' +
    `<input type="hidden" name="token" value="${escapeHtml(model.token)}">` +
    `<input type="hidden" name="id" value="${escapeHtml(row.id)}">` +
    '<button type="submit">Delete</button></form></td></tr>'
  )
}

export function renderList(model: PageModel): string {
  if (model.lanes.length === 0) {
    return layout(
      'Lanes',
      `${banner(model)}<h1>Lanes</h1><p>No lanes yet. Nothing is forwarded until you add one.</p>` +
        `<p><a href="${escapeHtml(model.adminPath)}/new">Add the first lane</a></p>`,
    )
  }
  const rows = model.lanes.map((row) => laneRow(model, row)).join('')
  const projects =
    model.catalog.projects.length === 0 ? 'none' : model.catalog.projects.map(escapeHtml).join(', ')
  return layout(
    'Lanes',
    `${banner(model)}<h1>Lanes</h1>` +
      `<p><a href="${escapeHtml(model.adminPath)}/new">Add a lane</a></p>` +
      '<table><thead><tr><th>Name</th><th>Plane webhook path</th><th>Setup</th><th>Conditions</th>' +
      `<th>Secrets</th><th>Status</th><th>Last changed</th><th></th></tr></thead><tbody>${rows}</tbody></table>` +
      `<p>Projects catalogued: ${projects}</p>`,
  )
}

function picker(
  kind: CatalogKind,
  entries: CatalogEntry[],
  selectedIds: string[],
  disabled: boolean,
): string {
  if (disabled) {
    // Said before the empty case: "no values" would blame the workspace for what
    // is actually a read that failed (§5.7).
    return `<fieldset><legend>${KIND_LABEL[kind]}</legend><p>Pickers are unavailable — the workspace list could not be read.</p></fieldset>`
  }
  if (entries.length === 0) {
    return `<p>No ${kind} values available.</p>`
  }
  const options = entries
    .map(
      (entry) =>
        `<label><input type="checkbox" name="${kind}_ids" value="${escapeHtml(entry.id)}"` +
        `${selectedIds.includes(entry.id) ? ' checked' : ''}> ${escapeHtml(entry.name)}</label><br>`,
    )
    .join('')
  return `<fieldset><legend>${KIND_LABEL[kind]}</legend>${options}</fieldset>`
}

function field(name: string, label: string, value: string, size: number): string {
  return `<p><label>${label}<br><input name="${name}" size="${size}" value="${escapeHtml(value)}"></label></p>`
}

/** FR-227: a stored secret is never echoed back into the form, so these are always blank. */
function secretField(name: string, label: string): string {
  return `<p><label>${label}<br><input name="${name}" type="password" size="40" value=""></label></p>`
}

function laneFields(lane: FormModel['lane']): string {
  return (
    field('name', 'Name', lane?.name ?? '', 40) +
    field('path', 'Plane webhook path', lane?.path ?? '', 40) +
    field('openhands_url', 'OpenHands events URL', lane?.openHandsUrl ?? '', 60)
  )
}

export function renderForm(model: FormModel): string {
  const disabled = !model.catalog.configured || model.catalog.message !== null
  const lane = model.lane
  const keepSecrets =
    model.secrets?.planeSecretSet === true || model.secrets?.openHandsSecretSet === true
  const heading = lane?.id === undefined ? 'Add a lane' : 'Edit a lane'
  const idField =
    lane?.id === undefined ? '' : `<input type="hidden" name="id" value="${escapeHtml(lane.id)}">`
  const pickers = KINDS.map((kind) =>
    picker(kind, model.catalog.entries[kind], model.selected[kind], disabled),
  ).join('')
  const secretHint = keepSecrets
    ? '<p>Leave blank to keep the current value.</p>'
    : '<p>At least 16 characters.</p>'
  return layout(
    heading,
    `${banner(model)}<h1>${heading}</h1>` +
      `<form method="post" action="${escapeHtml(model.adminPath)}/lanes">` +
      `<input type="hidden" name="token" value="${escapeHtml(model.token)}">${idField}` +
      laneFields(lane) +
      secretField('plane_secret', 'Plane webhook secret') +
      secretHint +
      secretField('openhands_secret', 'OpenHands signing secret') +
      pickers +
      `<p><button type="submit">Save lane</button> <a href="${escapeHtml(model.adminPath)}">Cancel</a></p>` +
      '</form>',
  )
}
