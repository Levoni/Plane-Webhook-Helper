import { extractIdentity } from './identity.js'
import type { JsonObject } from './payload.js'
import type { LaneRule, RuleType } from './lanes.js'

export interface RuleDecision {
  allow: boolean
  /** Rule types whose values were present but did not match. */
  unsatisfied: RuleType[]
  /** Rule types whose payload field the delivery did not carry (FR-109, FR-119). */
  fieldAbsent: RuleType[]
  /**
   * Set only on the defer path, where the envelope is one the rules cannot read
   * (`identity.shapeOk === false`). Such a delivery is allowed here and left to
   * the shipped guard, and it is NOT evidence about any rule: counting it as a
   * match would bury both FR-116 starvation signals under a stream of comment
   * events. Absent means the rules did read the payload.
   */
  unreadable?: boolean
}

/** The payload field each rule type reads (Spec §8). A lookup object, not a conditional chain. */
const RULE_FIELD: Record<RuleType, string> = {
  label: 'label_ids',
  state: 'state_id',
  actor: 'updated_by_id',
}

function anyIdMatches(ids: string[], raw: unknown): boolean {
  if (typeof raw === 'string') return ids.includes(raw)
  if (!Array.isArray(raw)) return false
  return raw.some((value) => typeof value === 'string' && ids.includes(value))
}

/**
 * The field a rule reads. The actor comes from `extractIdentity` so the rule step
 * and the guard can never disagree about who acted (FR-107: `data.updated_by_id`,
 * with `data.created_by_id` only for `workitem.created`).
 */
function fieldOf(payload: JsonObject, field: string, actorId: string | null): unknown {
  if (field === 'updated_by_id') return actorId
  const data =
    typeof payload.data === 'object' && payload.data !== null ? (payload.data as JsonObject) : {}
  return data[field] ?? payload[field]
}

/**
 * FR-105…FR-109: any-of inside one rule, all-of across a lane's rules, fail-closed
 * when a field is missing. Synchronous and side-effect free.
 *
 * A delivery the guard would call `unsupported-shape` is allowed here and left to
 * the guard, so the shipped reason for a malformed envelope is unchanged.
 */
export function evaluateRules(rules: LaneRule[], payload: JsonObject): RuleDecision {
  const identity = extractIdentity(payload)
  if (!identity.shapeOk) return { allow: true, unsatisfied: [], fieldAbsent: [], unreadable: true }

  const unsatisfied: RuleType[] = []
  const fieldAbsent: RuleType[] = []
  for (const rule of rules) {
    const raw = fieldOf(payload, RULE_FIELD[rule.type], identity.actorId)
    if (raw === undefined || raw === null) {
      fieldAbsent.push(rule.type)
      continue
    }
    if (!anyIdMatches(rule.ids, raw)) unsatisfied.push(rule.type)
  }
  return {
    allow: unsatisfied.length === 0 && fieldAbsent.length === 0,
    unsatisfied,
    fieldAbsent,
  }
}
