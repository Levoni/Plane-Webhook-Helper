import type { HandlerConfig } from '../config.js'
import { ConfigError } from '../config.js'
import { reservedLanePaths } from './paths.js'
import type { Lane, LaneRule, RuleType } from '../lanes.js'
import { laneToJson, newLaneId, parseLanes } from '../lanes.js'

/** What the form sent, before any of it is trusted. */
export interface LaneDraft {
  id: string | null
  name: string
  path: string
  openHandsUrl: string
  planeSecret: string
  openHandsSecret: string
  rules: LaneRule[]
}

const RULE_FIELDS: [RuleType, string][] = [
  ['label', 'label_ids'],
  ['state', 'state_ids'],
  ['actor', 'actor_ids'],
]

/** Every value of a repeated field name — how an HTML checkbox group arrives. */
function all(params: URLSearchParams, name: string): string[] {
  const out: string[] = []
  for (const [key, value] of params.entries()) {
    if (key === name && value !== '') out.push(value)
  }
  return [...new Set(out)]
}

function rulesOf(params: URLSearchParams): LaneRule[] {
  const rules: LaneRule[] = []
  for (const [type, field] of RULE_FIELDS) {
    const ids = all(params, field)
    if (ids.length > 0) rules.push({ type, ids })
  }
  return rules
}

export function readDraft(params: URLSearchParams): LaneDraft {
  return {
    id: params.get('id'),
    name: params.get('name') ?? '',
    path: params.get('path') ?? '',
    openHandsUrl: params.get('openhands_url') ?? '',
    planeSecret: params.get('plane_secret') ?? '',
    openHandsSecret: params.get('openhands_secret') ?? '',
    rules: rulesOf(params),
  }
}

/**
 * FR-227: a blank secret field means "keep what is there", never "clear it" — the
 * screen cannot show the stored value, so it cannot ask for it again. On a new
 * lane a blank stays blank, and validation refuses it.
 * FR-233: the id is minted here and never changes afterwards.
 */
/**
 * A blank secret field means "keep what is stored" (§5.5, AC-206): the form never
 * shows a secret, so an operator editing a lane has nothing to retype.
 */
function secretOr(
  typed: string,
  existing: Lane | null,
  field: 'planeSecret' | 'openHandsSecret',
): string {
  return typed === '' ? (existing?.[field] ?? '') : typed
}

export function toLane(draft: LaneDraft, existing: Lane | null, config: HandlerConfig): Lane {
  return {
    id: draft.id ?? existing?.id ?? newLaneId(),
    name: draft.name,
    path: draft.path,
    planeSecret: secretOr(draft.planeSecret, existing, 'planeSecret'),
    openHandsUrl: draft.openHandsUrl,
    openHandsSecret: secretOr(draft.openHandsSecret, existing, 'openHandsSecret'),
    rules: draft.rules,
    // FR-234: deployment-wide, never a form field.
    starveAfter: config.starveAfter,
    // FR-216: the store re-stamps a lane whose content changed; carrying the old
    // value through here is what lets an unchanged save keep it.
    changedAt: existing?.changedAt ?? null,
  }
}

export type DraftResult = { ok: true; lane: Lane } | { ok: false; message: string }

/**
 * FR-210: the save-time rules are the startup rules, so there is one validator.
 * `others` is every OTHER lane — the lane being edited is not in it, or it would
 * collide with its own name, path, and destination — which is what makes the
 * uniqueness checks mean something. `reserved` is what stops a lane shadowing
 * health or the admin screen.
 */
export function validateDraft(candidate: Lane, others: Lane[], config: HandlerConfig): DraftResult {
  // Serialised through laneToJson, the same writer the store uses, so what a save
  // validates here is exactly what a restart would read back from disk.
  const document = JSON.stringify({ lanes: [...others, candidate].map(laneToJson) })
  try {
    const parsed = parseLanes(document, reservedLanePaths(config.healthPath, config.adminPath))
    const saved = parsed[parsed.length - 1]
    if (saved === undefined) return { ok: false, message: 'lane record was dropped by validation' }
    return { ok: true, lane: { ...saved, starveAfter: config.starveAfter } }
  } catch (error: unknown) {
    // FR-211: the message names the field and the reason, and nothing was written.
    return { ok: false, message: error instanceof ConfigError ? error.message : String(error) }
  }
}
