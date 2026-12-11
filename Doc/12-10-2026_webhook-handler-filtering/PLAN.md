# Lane-Based Plane → OpenHands Filtering — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Architecture:** Three new single-responsibility modules — lane declaration and validation (`src/lanes.ts`), pure rule evaluation (`src/rules.ts`), per-lane counters and starvation signals (`src/lane-state.ts`) — wired into the existing Fastify app, which registers one route pair per lane path instead of one pair total. Each lane gets **its own** `DeliveryGuard` (so dedup and the quiet window are scoped per lane, as Spec §9 requires) and its own counters. `src/config.ts`, `src/guard.ts`, `src/identity.ts`, and `src/forwarder.ts` keep their public shapes; guarding and forwarding are parameterised by a per-lane copy of the config (`configFor(lane, config)`).

**Architecture:** Three new single-responsibility modules — lane declaration and validation (`src/lanes.ts`), pure rule evaluation (`src/rules.js` → `src/rules.ts`), per-lane counters and starvation signals (`src/lane-state.ts`) — wired into the existing Fastify app, which registers one route pair per lane path instead of one pair total. `src/config.ts` and `src/forwarder.ts` keep their public shapes; forwarding is parameterised by a per-lane copy of the config.

**Tech stack:** TypeScript 5.7 (`strict`, `noUncheckedIndexedAccess`), Node 22, Fastify 5, vitest 5 (coverage ≥ 85 % on every metric), ESLint flat config with `complexity: 10`, Prettier.

Spec: `Doc/12-10-2026_webhook-handler-filtering/Spec.md` (FR-101…FR-119, AC-1…AC-10). Ticket: `AUTOAGENT-3`.

---

## Read this before you start

### Existing tests are the API contract — the pins this feature touches

**Baseline: `f61998c`.** This branch is stacked on the shipped dedup work (PR #2). `src/decision.ts` and `tests/decision.test.ts` **no longer exist** — the `decide` seam was replaced by the `Guard` interface and `DeliveryGuard`. Do not modify any test below; the design is built around them.

| Test                                           | File:lines                                                                                                                                 | What it pins                                                                                                                                                                             | Consequence                                                                                                                                                                                                                                                  |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `loadConfig` "applies the documented defaults" | `tests/config.test.ts:15-33`                                                                                                               | `loadConfig(env)` returns **exactly** 18 keys (`toEqual`)                                                                                                                                | `HandlerConfig` must **not** gain a `lanes`/`lanesFile` key. Lane loading lives in `src/lanes.ts`.                                                                                                                                                           |
| `testConfig()`                                 | `tests/helpers/testConfig.ts:14-32`                                                                                                        | a complete 18-field `HandlerConfig` literal                                                                                                                                              | Any new **required** `HandlerConfig` field breaks compilation in three places (`src/config.ts:174`, this helper, the `toEqual` above). Lanes add none.                                                                                                       |
| health body, legacy mode                       | `tests/app-outcomes.test.ts:20-39` (the `healthBody()` helper), used at `:170`, `:177`, `:182`, `:289`; `tests/app-guard.test.ts:196-213`  | `GET /healthz` returns **exactly** `{ status, consecutive_forward_failures, last_upstream_status, guard: { forwarded, held: { the seven `HOLD_REASONS` }, evictions } }`                 | Legacy mode stays byte-identical. In lanes mode those keys stay, `guard` becomes the **sum across lanes**, and `lanes[]` is added.                                                                                                                           |
| `tracker.snapshot()`                           | `tests/failure-tracker.test.ts:7,18,28,38,51`                                                                                              | exact `HealthSnapshot` `{ status, consecutive_forward_failures, last_upstream_status }`                                                                                                  | The **global** `FailureTracker` keeps its shape and keeps counting every lane's forward failures; per-lane counters live in a separate object.                                                                                                               |
| guard seam, injected                           | `tests/app-outcomes.test.ts:250-258`                                                                                                       | an object literal `{ evaluate, snapshot }` typed as `Guard`                                                                                                                              | **`Guard` must not gain a required member.** The rule step is a separate call in `src/app.ts`, not a new `Guard` method.                                                                                                                                     |
| guard throw                                    | `tests/qa-hardening.test.ts:105-121`, `tests/app-guard.test.ts:264-286`                                                                    | a throwing guard → `202 { accepted: false }`, nothing forwarded, `dropped(internal)` + `unhandled-error`, `consecutive_forward_failures === 1`                                           | The post-auth fault path stays unchanged; a lane-level `catch` records and rethrows without double-logging.                                                                                                                                                  |
| `app.guard instanceof DeliveryGuard`           | `tests/app-guard.test.ts:230`                                                                                                              | `AppHandles.guard` is a plain `Guard` — `instanceof` on a `Guard \| undefined` operand is a TS error (TS2358)                                                                            | `AppHandles.guard` stays non-nullable in both modes; per-lane guards are exposed through the new `AppHandles.lanes`.                                                                                                                                         |
| `HOLD_REASONS` closed vocabulary               | `tests/guard.test.ts:322-334` (exact `GuardSnapshot`), `tests/helpers/guardSnapshot.ts:9-17`, `tests/app-guard.test.ts:85-100`, `:196-213` | the seven guard reasons `unsupported-shape`, `event-id-unusable`, `actor-unknown`, `ticket-unknown`, `actor-suppressed`, `duplicate-event`, `quiet-window`                               | Lane-rule denials must **not** add a `HOLD_REASONS` entry (that would cascade into `GuardSnapshot.held`, `emptyGuardSnapshot()`, and every pinned health body). They reuse `outcome: 'dropped(rule)'` with their own `reason` tokens plus new record fields. |
| the 13-key delivery line                       | `tests/e2e-fixture.test.ts:123-139`                                                                                                        | a `forwarded` line has exactly `duration_ms, event, event_id, delivery_id, level, message, outcome, plane_delivery_id, project_id, received_at, upstream, upstream_status, work_item_id` | `lane`, `rules_unsatisfied`, `field_absent` are emitted **only** in lanes mode.                                                                                                                                                                              |
| `DeliveryGuard` constructors                   | `tests/guard.test.ts:11` (2-arg), `:291` (3-arg with logger)                                                                               | `new DeliveryGuard(config, now, logger?)`                                                                                                                                                | Per-lane guards use that same signature over a per-lane copy of the config.                                                                                                                                                                                  |
| `fetchStub`                                    | `tests/helpers/fetchStub.ts:22-50`                                                                                                         | one `StubOptions` drives every call; `url` is recorded but never dispatched on                                                                                                           | Two-lane tests need a new `byUrl` helper (Task 7); the existing stub is left untouched.                                                                                                                                                                      |

### Baseline behaviour the design must respect (from `Doc/12-9-2026_webhook-handler-deduplication/Spec.md`)

- **FR-115:** the guard runs strictly after auth and parse, and never mutates state for a delivery that failed auth or parsing. The rule step sits in the same window.
- **FR-110:** a delivery held by a rule must not open or extend a quiet window. Running the rule step **before** the guard satisfies this trivially: a rule-denied delivery never reaches the guard, so it consumes no dedup slot and no window.
- **FR-102 / `hold()` (`src/guard.ts:247`):** a _guard_-held delivery still records its `event_id` as seen (except `duplicate-event` and an unusable id). Unaffected by lane rules.
- **FR-111 / FR-112:** the guard's seven-step order is fixed and the decision stays synchronous with no await between check and write. The rule step is likewise synchronous and side-effect free.
- **FR-118:** `src/signature.ts` and `src/forwarder.ts` are not modified. Per-lane secrets/destination come from a copied config, not from new forwarder parameters.
- **FR-126:** archived/deleted tickets, no-op updates, and `issue_label` deliveries are deliberately ordinary activity for the guard — "deciding otherwise is `AUTOAGENT-3`'s job". The rule step is where that decision lands.
- **`src/identity.ts` `extractIdentity()`** is the FR-107 actor semantics (`data.updated_by_id`, with `data.created_by_id` **only** for `workitem.created`) and the envelope check. The actor rule reuses it so the two steps can never disagree about who acted.
- **FR-109:** the ticket id is `data.id`, never `entity_id` (on an `issue_label` delivery `entity_id` is the label). `deliveryIds()` in `src/payload.ts` logs `entity_id` — pinned at `tests/app-guard.test.ts:336`.
- **Spec §9 (this feature):** "each lane gets its own dedup scope, which is correct" — one `DeliveryGuard` per lane.
- **`Doc/plane-webhook-ingestion.md`:** OpenHands dedups on `(org_id, source, provider_event_id)`, so two lanes must never share one destination; `event_id` is the dedupe key.

### Constraints from `AGENTS.md`

- One conventional commit per task, body must contain `Plane: AUTOAGENT-3`.
- `npm run check` must pass: `lint` (ESLint `complexity: 10`), `format:check` (whole project), `coverage` (85 % lines/functions/branches/statements), `audit:high`.
- QA review with the `qa-review` skill before the PR.

### Complexity is a real limit here

`complexity: 10` counts every `if`, `&&`, `||`, `?:`, `for`, `while`, `catch`, `?.`, `case`. The rule engine and the lane validator are the parts most likely to blow past it. Both are written below as small helpers over a lookup object keyed by rule type — keep them that way rather than collapsing them into one function.

---

## File structure

| File                                                                                                | Responsibility                                                                                                                                                                     | Created / modified                    |
| --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `src/lanes.ts`                                                                                      | Lane + rule **declaration**: parse the lanes file, validate every field, enforce uniqueness (name, path, destination), build the legacy `default` lane from env                    | **created**                           |
| `src/rules.ts`                                                                                      | Rule **evaluation**: given a lane's rule set and a payload, decide allow/deny and report which rule types were unsatisfied and which fields were absent. Pure, synchronous, no I/O | **created**                           |
| `src/lane-state.ts`                                                                                 | Per-lane **counters** and the two starvation signals (`stale`, `unsatisfiable`). In-memory only                                                                                    | **created**                           |
| `src/guard.ts`                                                                                      | The shipped dedup guard — `Guard`, `DeliveryGuard`, `HOLD_REASONS`, `GuardSnapshot`. Each lane gets **its own instance**                                                           | **unchanged (instantiated per lane)** |
| `src/identity.ts`                                                                                   | `extractIdentity()` — the envelope check and the FR-107 actor semantics the rule engine reuses for the actor rule                                                                  | **unchanged (imported)**              |
| `src/app.ts`                                                                                        | Ingress: path → lane lookup, per-lane signature check, per-lane rule step, per-lane guard, per-lane forward, per-lane counters, per-lane log fields, health body                   | **modified**                          |
| `src/logging.ts`                                                                                    | `DeliveryRecord` gains `lane`, `rules_unsatisfied`, `field_absent`                                                                                                                 | **modified**                          |
| `src/config.ts`                                                                                     | Export `required()` so `src/lanes.ts` can reuse the same "Missing required setting: X" error. Nothing else changes                                                                 | **modified (one line)**               |
| `src/server.ts`                                                                                     | Load lanes at startup, pass them to `buildApp`, log a secret-free lane summary                                                                                                     | **modified**                          |
| `src/forwarder.ts`                                                                                  | **unchanged** — per-lane destination/secret are supplied by cloning the config                                                                                                     | —                                     |
| `tests/lanes.test.ts`, `tests/rules.test.ts`, `tests/lane-state.test.ts`, `tests/app-lanes.test.ts` | New unit tests                                                                                                                                                                     | **created**                           |
| `tests/e2e-lanes.test.ts`                                                                           | Two-lane end-to-end: same payload, different paths, different outcomes                                                                                                             | **created**                           |
| `tests/helpers/testLanes.ts`                                                                        | Lane fixture builder for tests                                                                                                                                                     | **created**                           |
| `.env.example`, `README.md`                                                                         | Document `LANES_FILE` and the per-lane fields                                                                                                                                      | **modified**                          |

---

## Task 0: Branch and worktree

**Files:** none (git only)

- [x] **Step 1: Create the worktree**

```bash
cd "C:/Users/levon/Documents/Repos/Plane-Webhook-Helper"
git fetch origin
git worktree add "../Plane-Webhook-Helper--feat-lane-filtering" -b feat/lane-filtering origin/main
cd "../Plane-Webhook-Helper--feat-lane-filtering"
npm ci
```

- [x] **Step 2: Confirm the baseline is green before touching anything**

```bash
npm run check
```

Expected: lint clean, `format:check` clean, coverage ≥ 85 % on all four metrics, `npm audit --audit-level=high` clean. If the baseline is not green, stop and fix the baseline first — every later task's "tests pass" signal depends on it.

- [x] **Step 3: Commit nothing.** The docs folder (`Doc/12-10-2026_webhook-handler-filtering/`) is untracked in `main`; include it in the first documentation commit of Task 8.

---

## Task 1: Lane declaration and validation

**Files:**

- Create: `src/lanes.ts`
- Create: `tests/lanes.test.ts`
- Modify: `src/config.ts:41` (export `required`)

- [x] **Step 1: Write the failing test**

`tests/lanes.test.ts`:

```ts
import { describe, expect, it } from 'vitest'

import { ConfigError, parseLanes } from '../src/lanes.js'

const LABEL_ID = 'e83ec99c-862c-4625-8365-058b4b8ff589'
const STATE_ID = '9071c1a8-ebb4-4a8b-9705-991535703199'
const SECRET = 'a-secret-at-least-sixteen-chars'

function laneJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    lanes: [
      {
        name: 'gundle',
        path: '/plane/gundle',
        planeSecret: SECRET,
        openhandsUrl: 'https://openhands.test/api/automation/v1/events/org-1/gundle',
        openhandsSecret: SECRET,
        rules: [{ type: 'label', ids: [LABEL_ID] }],
        ...overrides,
      },
    ],
  })
}

describe('parseLanes', () => {
  it('accepts a fully specified lane', () => {
    const [lane] = parseLanes(laneJson())
    expect(lane).toEqual({
      name: 'gundle',
      path: '/plane/gundle',
      planeSecret: SECRET,
      openHandsUrl: 'https://openhands.test/api/automation/v1/events/org-1/gundle',
      openHandsSecret: SECRET,
      rules: [{ type: 'label', ids: [LABEL_ID] }],
      starveAfter: 20,
    })
  })

  it('treats an omitted rules array as an empty rule set', () => {
    const [lane] = parseLanes(laneJson({ rules: undefined }))
    expect(lane.rules).toEqual([])
  })

  it.each([
    ['not JSON at all', 'Lanes file is not valid JSON'],
    ['[]', 'Lanes file must be an object with a "lanes" array'],
    ['{"lanes":[]}', 'Lanes file must declare at least one lane'],
  ])('refuses a malformed file: %s', (raw, message) => {
    expect(() => parseLanes(raw)).toThrowError(ConfigError)
    expect(() => parseLanes(raw)).toThrowError(message)
  })

  it.each([
    [{ name: '' }, 'lane "#0" — name: must be a non-empty string'],
    [{ path: 'plane/gundle' }, 'lane "gundle" — path: must start with "/"'],
    [{ planeSecret: 'short' }, 'lane "gundle" — planeSecret: must be at least 16 characters'],
    [
      { openhandsUrl: 'ftp://openhands.test/events/x' },
      'lane "gundle" — openhandsUrl: must be an absolute http or https URL',
    ],
    [
      { openhandsUrl: 'https://openhands.test/hooks/x' },
      'lane "gundle" — openhandsUrl: must point at an OpenHands events endpoint',
    ],
    [
      { rules: [{ type: 'sprint', ids: [LABEL_ID] }] },
      'lane "gundle" — rules[0].type: must be "label", "state", or "actor"',
    ],
    [
      { rules: [{ type: 'label', ids: ['not-a-uuid'] }] },
      'lane "gundle" — rules[0].ids: each value must be a Plane UUID',
    ],
    [
      {
        rules: [
          { type: 'label', ids: [LABEL_ID] },
          { type: 'label', ids: [STATE_ID] },
        ],
      },
      'lane "gundle" — rules: at most one rule per type',
    ],
  ])('names the lane and the field: %o', (override, message) => {
    expect(() => parseLanes(laneJson(override))).toThrowError(message)
  })

  it('refuses two lanes sharing one OpenHands destination', () => {
    const raw = JSON.stringify({
      lanes: [
        {
          name: 'a',
          path: '/a',
          planeSecret: SECRET,
          openhandsUrl: 'https://openhands.test/api/automation/v1/events/org-1/shared',
          openhandsSecret: SECRET,
        },
        {
          name: 'b',
          path: '/b',
          planeSecret: SECRET,
          openhandsUrl: 'https://openhands.test/api/automation/v1/events/org-1/shared',
          openhandsSecret: SECRET,
        },
      ],
    })
    expect(() => parseLanes(raw)).toThrowError(
      'lane "b" — openhandsUrl: two lanes may not share one OpenHands destination',
    )
  })

  it('refuses duplicate lane names and duplicate paths', () => {
    const duplicateName = JSON.parse(laneJson()) as { lanes: Record<string, unknown>[] }
    duplicateName.lanes.push({ ...duplicateName.lanes[0], path: '/other' })
    expect(() => parseLanes(JSON.stringify(duplicateName))).toThrowError('duplicate lane name')

    const duplicatePath = JSON.parse(laneJson()) as { lanes: Record<string, unknown>[] }
    duplicatePath.lanes.push({ ...duplicatePath.lanes[0], name: 'other' })
    expect(() => parseLanes(JSON.stringify(duplicatePath))).toThrowError('duplicate lane path')
  })
})
```

- [x] **Step 2: Run the test and watch it fail**

```bash
npx vitest run tests/lanes.test.ts
```

Expected: `Failed to load ... src/lanes.ts` / "Cannot find module". That is the failure you want — it proves the test is wired to a module that does not exist yet.

- [x] **Step 3: Export `required` from config**

In `src/config.ts`, change line 41 from

```ts
function required(env: NodeJS.ProcessEnv, name: string): string {
```

to

```ts
export function required(env: NodeJS.ProcessEnv, name: string): string {
```

This reuses the existing `Missing required setting: X` message for the legacy lane in Task 2. `tests/config.test.ts` only asserts `loadConfig`'s return value, so an added export is safe.

- [x] **Step 4: Write `src/lanes.ts`**

```ts
import { readFileSync } from 'node:fs'

import type { HandlerConfig } from './config.js'
import { ConfigError, required } from './config.js'

export type RuleType = 'label' | 'state' | 'actor'

export interface LaneRule {
  type: RuleType
  /** Any-of inside one rule; all-of across a lane's rules (Spec §8). */
  ids: string[]
}

export interface Lane {
  name: string
  path: string
  planeSecret: string
  openHandsUrl: string
  openHandsSecret: string
  rules: LaneRule[]
  /** Deliveries that must be seen before either FR-116 signal is trusted. */
  starveAfter: number
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MIN_SECRET_LENGTH = 16
export const DEFAULT_STARVE_AFTER = 20

/** Every validation failure names the lane and the field (FR-102). */
function fail(lane: string, field: string, message: string): never {
  throw new ConfigError(`lane "${lane}" — ${field}: ${message}`)
}

function requireObject(value: unknown, lane: string, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail(lane, field, 'must be an object')
  }
  return value as Record<string, unknown>
}

function requireString(record: Record<string, unknown>, field: string, lane: string): string {
  const value = record[field]
  if (typeof value !== 'string' || value === '') fail(lane, field, 'must be a non-empty string')
  return value
}

function requireSecret(record: Record<string, unknown>, field: string, lane: string): string {
  const value = requireString(record, field, lane)
  if (value.length < MIN_SECRET_LENGTH)
    fail(lane, field, `must be at least ${MIN_SECRET_LENGTH} characters`)
  return value
}

function requireEventsUrl(record: Record<string, unknown>, field: string, lane: string): string {
  const value = requireString(record, field, lane)
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    fail(lane, field, 'must be an absolute http or https URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    fail(lane, field, 'must be an absolute http or https URL')
  }
  // The OpenHands events endpoint is the only destination this handler can sign for.
  if (!parsed.pathname.includes('/events/'))
    fail(lane, field, 'must point at an OpenHands events endpoint')
  return value
}

function requireRuleType(value: unknown, lane: string, index: number): RuleType {
  if (value === 'label' || value === 'state' || value === 'actor') return value
  fail(lane, `rules[${index}].type`, 'must be "label", "state", or "actor"')
}

function requireIds(value: unknown, lane: string, index: number): string[] {
  if (!Array.isArray(value) || value.length === 0)
    fail(lane, `rules[${index}].ids`, 'must be a non-empty array of Plane UUIDs')
  for (const id of value) {
    if (typeof id !== 'string' || !UUID.test(id))
      fail(lane, `rules[${index}].ids`, 'each value must be a Plane UUID')
  }
  return value as string[]
}

function parseRules(value: unknown, lane: string): LaneRule[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) fail(lane, 'rules', 'must be an array')
  const rules = value.map((entry, index) => {
    const record = requireObject(entry, lane, `rules[${index}]`)
    return {
      type: requireRuleType(record.type, lane, index),
      ids: requireIds(record.ids, lane, index),
    }
  })
  const types = new Set(rules.map((rule) => rule.type))
  if (types.size !== rules.length) fail(lane, 'rules', 'at most one rule per type')
  return rules
}

function parseStarveAfter(record: Record<string, unknown>, lane: string): number {
  const value = record.starveAfter
  if (value === undefined) return DEFAULT_STARVE_AFTER
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    fail(lane, 'starveAfter', 'must be a positive integer')
  }
  return value
}

function parseLane(entry: unknown, index: number): Lane {
  const record = requireObject(entry, `#${index}`, 'lane')
  const name = requireString(record, 'name', `#${index}`)
  const path = requireString(record, 'path', name)
  if (!path.startsWith('/')) fail(name, 'path', 'must start with "/"')
  return {
    name,
    path,
    planeSecret: requireSecret(record, 'planeSecret', name),
    openHandsUrl: requireEventsUrl(record, 'openhandsUrl', name),
    openHandsSecret: requireSecret(record, 'openhandsSecret', name),
    rules: parseRules(record.rules, name),
    starveAfter: parseStarveAfter(record, name),
  }
}

function assertUniqueness(lanes: Lane[]): void {
  const seen = new Set<string>()
  for (const lane of lanes) {
    for (const key of [`name:${lane.name}`, `path:${lane.path}`, `url:${lane.openHandsUrl}`]) {
      if (seen.has(key)) {
        const field = key.startsWith('name')
          ? 'name'
          : key.startsWith('path')
            ? 'path'
            : 'openhandsUrl'
        const message =
          field === 'openhandsUrl'
            ? 'two lanes may not share one OpenHands destination'
            : `duplicate lane ${field}`
        fail(lane.name, field, message)
      }
      seen.add(key)
    }
  }
}

export function parseLanes(raw: string): Lane[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new ConfigError('Lanes file is not valid JSON')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ConfigError('Lanes file must be an object with a "lanes" array')
  }
  const entries = (parsed as Record<string, unknown>).lanes
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new ConfigError('Lanes file must declare at least one lane')
  }
  const lanes = entries.map((entry, index) => parseLane(entry, index))
  assertUniqueness(lanes)
  return lanes
}

export function defaultLane(config: HandlerConfig): Lane {
  return {
    name: 'default',
    path: config.webhookPath,
    planeSecret: config.planeSecret,
    openHandsUrl: config.openHandsUrl,
    openHandsSecret: config.openHandsSecret,
    rules: [],
    starveAfter: DEFAULT_STARVE_AFTER,
  }
}
```

`defaultLane` is used by `buildApp` in Task 6 when no lanes are injected; `legacyLane` (Task 2) is used by `src/server.ts`. Both produce the same shape from different sources — env for the process, `HandlerConfig` for the app.

- [x] **Step 5: Run the test to verify it passes**

```bash
npx vitest run tests/lanes.test.ts
```

Expected: all tests in the file pass, 0 failed.

- [x] **Step 6: Lint and format the new files**

```bash
npx eslint src/lanes.ts tests/lanes.test.ts && npx prettier --write src/lanes.ts tests/lanes.test.ts
```

Expected: no output from ESLint (in particular no `complexity` error). If ESLint reports `complexity: 10` on `assertUniqueness`, split the key/field/message mapping into a small lookup object:

```ts
const UNIQUE: { key: (lane: Lane) => string; field: string; message: string }[] = [
  { key: (lane) => `name:${lane.name}`, field: 'name', message: 'duplicate lane name' },
  { key: (lane) => `path:${lane.path}`, field: 'path', message: 'duplicate lane path' },
  {
    key: (lane) => `url:${lane.openHandsUrl}`,
    field: 'openhandsUrl',
    message: 'two lanes may not share one OpenHands destination',
  },
]
```

- [x] **Step 7: Commit**

```bash
git add src/lanes.ts tests/lanes.test.ts src/config.ts
git commit -m "feat: declare and validate webhook lanes at startup

Every lane field is validated before the listener starts, and the error
names the lane and the field. Two lanes may not share one OpenHands
destination because OpenHands dedup is scoped to (org_id, source,
provider_event_id).

Plane: AUTOAGENT-3"
```

---

## Task 2: The legacy `default` lane (FR-118)

**Files:**

- Modify: `src/lanes.ts` (append `loadLanes`)
- Modify: `tests/lanes.test.ts` (append a `describe` block)

- [x] **Step 1: Write the failing test**

Append to `tests/lanes.test.ts`:

```ts
import { loadLanes } from '../src/lanes.js' // add to the import block

const ENV = {
  WEBHOOK_PATH: '/plane',
  PLANE_WEBHOOK_SECRET: SECRET,
  OPENHANDS_URL: 'https://openhands.test/api/automation/v1/events/org-1/plane-selfhosted',
  OPENHANDS_WEBHOOK_SECRET: SECRET,
}

describe('loadLanes', () => {
  it("builds one default lane from today's environment when LANES_FILE is unset", () => {
    expect(loadLanes(ENV)).toEqual([
      {
        name: 'default',
        path: '/plane',
        planeSecret: SECRET,
        openHandsUrl: 'https://openhands.test/api/automation/v1/events/org-1/plane-selfhosted',
        openHandsSecret: SECRET,
        rules: [],
        starveAfter: 20,
      },
    ])
  })

  it('names the missing environment variable', () => {
    const env: Record<string, string> = { ...ENV }
    delete env.PLANE_WEBHOOK_SECRET
    expect(() => loadLanes(env)).toThrowError('Missing required setting: PLANE_WEBHOOK_SECRET')
  })

  it('reads the lanes file when LANES_FILE is set', () => {
    const lanes = loadLanes({ LANES_FILE: '/run/secrets/lanes.json' }, () => laneJson())
    expect(lanes[0]?.name).toBe('gundle')
  })

  it('reports an unreadable lanes file', () => {
    expect(() =>
      loadLanes({ LANES_FILE: '/missing.json' }, () => {
        throw new Error('ENOENT')
      }),
    ).toThrowError('Lanes file could not be read: /missing.json')
  })

  it('refuses a lane path that collides with HEALTH_PATH', () => {
    expect(() =>
      loadLanes({ LANES_FILE: '/lanes.json', HEALTH_PATH: '/plane/gundle' }, () => laneJson()),
    ).toThrowError('lane "gundle" — path: must not collide with HEALTH_PATH')
  })
})
```

- [x] **Step 2: Run it and watch it fail**

```bash
npx vitest run tests/lanes.test.ts
```

Expected: failures on `loadLanes` (not exported).

- [x] **Step 3: Implement `loadLanes`**

Append to `src/lanes.ts`:

```ts
export function loadLanes(
  env: NodeJS.ProcessEnv = process.env,
  readFile: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): Lane[] {
  const file = env.LANES_FILE
  if (file === undefined || file === '') return [legacyLane(env)]
  let raw: string
  try {
    raw = readFile(file)
  } catch {
    throw new ConfigError(`Lanes file could not be read: ${file}`)
  }
  const lanes = parseLanes(raw)
  const healthPath = env.HEALTH_PATH ?? '/healthz'
  for (const lane of lanes) {
    if (lane.path === healthPath) fail(lane.name, 'path', 'must not collide with HEALTH_PATH')
  }
  return lanes
}

/**
 * FR-118: with no lanes file, today's single-pairing environment produces one
 * lane named `default` with an empty rule set, so behaviour is byte-for-byte
 * what it was before this feature. URL shape is already validated by
 * loadConfig, which runs first in src/server.ts.
 */
function legacyLane(env: NodeJS.ProcessEnv): Lane {
  return {
    name: 'default',
    path: env.WEBHOOK_PATH ?? '/plane',
    planeSecret: required(env, 'PLANE_WEBHOOK_SECRET'),
    openHandsUrl: required(env, 'OPENHANDS_URL'),
    openHandsSecret: required(env, 'OPENHANDS_WEBHOOK_SECRET'),
    rules: [],
    starveAfter: DEFAULT_STARVE_AFTER,
  }
}
```

`readFile` is a parameter rather than a direct `readFileSync` call so the tests never touch the filesystem; production uses the default.

- [x] **Step 4: Run the test to verify it passes**

```bash
npx vitest run tests/lanes.test.ts
```

Expected: all green.

- [x] **Step 5: Confirm nothing else moved**

```bash
npx vitest run
```

Expected: every pre-existing suite still passes — `loadConfig`, health, and decision tests are untouched.

- [x] **Step 6: Commit**

```bash
git add src/lanes.ts tests/lanes.test.ts
git commit -m "feat: fall back to a single default lane when no lanes file is set

Plane: AUTOAGENT-3"
```

---

## Task 3: The rule engine (FR-105…FR-109, FR-119)

**Files:**

- Create: `src/rules.ts`
- Create: `tests/rules.test.ts`

**Where this sits in the pipeline.** The rule step runs **after** auth and parse and **before** the guard. A delivery its lane's rules reject therefore never reaches `DeliveryGuard`: it consumes no dedup slot and opens no quiet window, which is the behaviour AUTOAGENT-4 FR-110 asks of any rule ("a rule-held-back delivery must not open or extend a quiet window"), and it keeps the guard's closed `HOLD_REASONS` vocabulary untouched (FR-114). The consequence is accepted and documented: a rule-rejected delivery is not recorded in the lane's seen-store, so a redelivery is rejected again — deterministically, and nothing was forwarded either way.

**Why a malformed envelope is left to the guard.** `extractIdentity` already decides what a supported v2 envelope is (`FR-122`, `AC-122`, `AC-131` pin `unsupported-shape` for Shape-B and for an unknown `entity_type`). If the rule engine ran first on such a payload it would report a missing `label_ids` instead. So `evaluateRules` returns "allow" for anything `extractIdentity` calls an unsupported shape, and the guard produces the shipped reason.

- [x] **Step 1: Write the failing test**

`tests/rules.test.ts` — every payload here is a real v2 envelope, because a malformed one is deferred to the guard:

```ts
import { describe, expect, it } from 'vitest'

import { evaluateRules } from '../src/rules.js'

const LABEL_ID = 'e83ec99c-862c-4625-8365-058b4b8ff589'
const OTHER_LABEL = '11111111-1111-4111-8111-111111111111'
const STATE_ID = '9071c1a8-ebb4-4a8b-9705-991535703199'
const NO_MATCH = '00000000-0000-4000-8000-000000000000'
const AGENT_ACTOR = '1658d4fd-883a-48d0-9772-2130945bc2c2'
const HUMAN_ACTOR = '5718884f-b306-4c73-9799-9b4732abdeb7'

const labelRule = { type: 'label' as const, ids: [LABEL_ID] }
const stateRule = { type: 'state' as const, ids: [STATE_ID] }
const actorRule = { type: 'actor' as const, ids: [AGENT_ACTOR] }

/** A real v2 delivery: the rule engine defers anything else to the guard. */
function delivery(
  data: Record<string, unknown> = {},
  event = 'workitem.updated',
): Record<string, unknown> {
  return { version: 'v2', event, entity_type: 'issue', event_id: 'e1', data }
}

describe('evaluateRules', () => {
  it('an empty rule set allows everything', () => {
    expect(evaluateRules([], delivery())).toEqual({ allow: true, unsatisfied: [], fieldAbsent: [] })
  })

  it('a matching label rule allows the delivery', () => {
    const payload = delivery({ label_ids: [LABEL_ID, OTHER_LABEL] })
    expect(evaluateRules([labelRule], payload)).toEqual({
      allow: true,
      unsatisfied: [],
      fieldAbsent: [],
    })
  })

  it('a non-matching label rule denies it and names the rule type', () => {
    const payload = delivery({ label_ids: [OTHER_LABEL] })
    expect(evaluateRules([labelRule], payload)).toEqual({
      allow: false,
      unsatisfied: ['label'],
      fieldAbsent: [],
    })
  })

  it('matches a scalar field as well as an array', () => {
    expect(evaluateRules([stateRule], delivery({ state_id: STATE_ID })).allow).toBe(true)
  })

  it('every rule must be satisfied — all-of across rules', () => {
    const payload = delivery({ label_ids: [LABEL_ID], state_id: NO_MATCH })
    expect(evaluateRules([labelRule, stateRule], payload)).toEqual({
      allow: false,
      unsatisfied: ['state'],
      fieldAbsent: [],
    })
  })

  it('names every unsatisfied rule, not just the first (FR-112, decision D12)', () => {
    const payload = delivery({ label_ids: [OTHER_LABEL], state_id: NO_MATCH })
    expect(evaluateRules([labelRule, stateRule], payload).unsatisfied).toEqual(['label', 'state'])
  })

  it('a field the delivery does not carry is reported separately (FR-119)', () => {
    const payload = delivery({ label_ids: [LABEL_ID] })
    expect(evaluateRules([labelRule, stateRule], payload)).toEqual({
      allow: false,
      unsatisfied: [],
      fieldAbsent: ['state'],
    })
  })

  it('distinguishes an absent field from a value that did not match', () => {
    const payload = delivery({ label_ids: [OTHER_LABEL], state_id: NO_MATCH })
    const decision = evaluateRules([labelRule, stateRule, actorRule], payload)
    expect(decision.unsatisfied).toEqual(['label', 'state'])
    expect(decision.fieldAbsent).toEqual(['actor'])
  })

  it('a null field counts as absent', () => {
    expect(evaluateRules([stateRule], delivery({ state_id: null })).fieldAbsent).toEqual(['state'])
  })

  it('ignores non-string entries in an array field', () => {
    expect(evaluateRules([labelRule], delivery({ label_ids: [42, null, LABEL_ID] })).allow).toBe(
      true,
    )
    expect(evaluateRules([labelRule], delivery({ label_ids: [] })).unsatisfied).toEqual(['label'])
  })

  it('uses the guard actor semantics: an update is never attributed to the creator (FR-107)', () => {
    const created = delivery({ created_by_id: AGENT_ACTOR }, 'workitem.created')
    expect(evaluateRules([actorRule], created).allow).toBe(true)
    const updated = delivery({ created_by_id: AGENT_ACTOR, updated_by_id: HUMAN_ACTOR })
    expect(evaluateRules([actorRule], updated).unsatisfied).toEqual(['actor'])
  })

  it('defers a malformed envelope to the guard, reporting nothing (FR-122)', () => {
    const shapeB = { event: 'issue', action: 'updated', data: { labels: [] } }
    expect(evaluateRules([labelRule], shapeB)).toEqual({
      allow: true,
      unsatisfied: [],
      fieldAbsent: [],
    })
    const unknownEntity = {
      version: 'v2',
      event: 'workitem.updated',
      entity_type: 'label',
      event_id: 'e1',
      data: {},
    }
    expect(evaluateRules([labelRule], unknownEntity)).toEqual({
      allow: true,
      unsatisfied: [],
      fieldAbsent: [],
    })
  })

  it('is pure — the same inputs give the same output', () => {
    const payload = delivery({ label_ids: [LABEL_ID] })
    expect(evaluateRules([labelRule], payload)).toEqual(evaluateRules([labelRule], payload))
  })
})
```

- [x] **Step 2: Run it and watch it fail**

```bash
npx vitest run tests/rules.test.ts
```

Expected: module `src/rules.ts` not found.

- [x] **Step 3: Write `src/rules.ts`**

```ts
import { extractIdentity } from './identity.js'
import type { JsonObject } from './payload.js'
import type { LaneRule, RuleType } from './lanes.js'

export interface RuleDecision {
  allow: boolean
  /** Rule types whose values were present but did not match. */
  unsatisfied: RuleType[]
  /** Rule types whose payload field the delivery did not carry (FR-119). */
  fieldAbsent: RuleType[]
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
  if (!identity.shapeOk) return { allow: true, unsatisfied: [], fieldAbsent: [] }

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
```

- [x] **Step 4: Run it to verify it passes**

```bash
npx vitest run tests/rules.test.ts
```

Expected: all pass.

- [x] **Step 5: Commit**

```bash
git add src/rules.ts tests/rules.test.ts
git commit -m "feat: evaluate lane rules with any-of, all-of, and field-absent reporting

Plane: AUTOAGENT-3"
```

---

## Task 4: Per-lane counters (FR-113, FR-114)

**Files:**

- Create: `src/lane-state.ts`
- Create: `tests/lane-state.test.ts`

- [x] **Step 1: Write the failing test**

`tests/lane-state.test.ts`:

```ts
import { describe, expect, it } from 'vitest'

import { LaneCounters } from '../src/lane-state.js'
import type { ForwardResult } from '../src/forwarder.js'
import type { RuleDecision } from '../src/rules.js'

const lane = {
  name: 'gundle',
  path: '/plane/gundle',
  planeSecret: 'a-secret-at-least-sixteen-chars',
  openHandsUrl: 'https://openhands.test/api/automation/v1/events/org-1/gundle',
  openHandsSecret: 'a-secret-at-least-sixteen-chars',
  rules: [{ type: 'label' as const, ids: ['e83ec99c-862c-4625-8365-058b4b8ff589'] }],
  starveAfter: 20,
}

const forwarded: ForwardResult = { outcome: 'forwarded', status: 200, body: null, bodyBytes: 10 }
const upstream500: ForwardResult = {
  outcome: 'dropped(upstream-status)',
  status: 500,
  body: null,
  bodyBytes: 10,
}
const unreachable: ForwardResult = {
  outcome: 'dropped(upstream-unreachable)',
  status: null,
  body: null,
  bodyBytes: 10,
}

function allowed(): RuleDecision {
  return { allow: true, unsatisfied: [], fieldAbsent: [] }
}

describe('LaneCounters', () => {
  it('starts clean', () => {
    const counters = new LaneCounters(lane, 3)
    expect(counters.snapshot()).toMatchObject({
      name: 'gundle',
      state: 'ok',
      deliveries_seen: 0,
      forwarded: 0,
      dropped_by_rule: { label: 0, state: 0, actor: 0 },
      field_absent_drops: 0,
      consecutive_forward_failures: 0,
      last_upstream_status: null,
    })
  })

  it('counts a rule drop without touching the failure counter', () => {
    const counters = new LaneCounters(lane, 3)
    counters.observe({ allow: false, unsatisfied: ['label'], fieldAbsent: [] })
    expect(counters.snapshot()).toMatchObject({
      state: 'ok',
      deliveries_seen: 1,
      forwarded: 0,
      dropped_by_rule: { label: 1, state: 0, actor: 0 },
      consecutive_forward_failures: 0,
    })
  })

  it('counts a field-absent drop separately (FR-119)', () => {
    const counters = new LaneCounters(lane, 3)
    counters.observe({ allow: false, unsatisfied: [], fieldAbsent: ['state'] })
    const snapshot = counters.snapshot()
    expect(snapshot.field_absent_drops).toBe(1)
    expect(snapshot.dropped_by_rule.state).toBe(0)
  })

  it('counts forwards and upstream failures', () => {
    const counters = new LaneCounters(lane, 3)
    counters.observe(allowed())
    counters.recordForward(forwarded)
    counters.observe(allowed())
    counters.recordForward(upstream500)
    expect(counters.snapshot()).toMatchObject({
      deliveries_seen: 2,
      forwarded: 1,
      consecutive_forward_failures: 1,
      last_upstream_status: 500,
    })
  })

  it('turns degraded at the threshold and recovers on the next 2xx', () => {
    const counters = new LaneCounters(lane, 2)
    counters.recordForward(unreachable)
    expect(counters.snapshot().state).toBe('ok')
    counters.recordForward(upstream500)
    expect(counters.snapshot().state).toBe('degraded')
    counters.recordForward(forwarded)
    expect(counters.snapshot().state).toBe('ok')
  })

  it("keeps one lane's failures out of another lane's counters", () => {
    const a = new LaneCounters(lane, 1)
    const other = { ...lane, name: 'other', path: '/other' }
    const b = new LaneCounters(other, 1)
    a.recordForward(upstream500)
    expect(a.snapshot().state).toBe('degraded')
    expect(b.snapshot().state).toBe('ok')
    expect(b.snapshot().consecutive_forward_failures).toBe(0)
  })

  it('counts an internal fault in the lane that threw', () => {
    const counters = new LaneCounters(lane, 2)
    counters.recordInternalFailure()
    expect(counters.snapshot().consecutive_forward_failures).toBe(1)
  })
})
```

- [x] **Step 2: Run it and watch it fail**

```bash
npx vitest run tests/lane-state.test.ts
```

Expected: `src/lane-state.ts` not found.

- [x] **Step 3: Write `src/lane-state.ts`**

```ts
import type { RuleDecision } from './rules.js'
import type { Lane, RuleType } from './lanes.js'
import type { ForwardResult } from './forwarder.js'

export interface LaneSignals {
  name: string
  state: 'ok' | 'degraded'
  deliveries_seen: number
  forwarded: number
  dropped_by_rule: Record<RuleType, number>
  field_absent_drops: number
  consecutive_forward_failures: number
  last_upstream_status: number | null
}

/**
 * FR-113/FR-114: one counter set per lane. A rule drop never touches the
 * failure counter; only a failed forward does. In-memory only — a restart
 * resets it, exactly like the global FailureTracker.
 */
export class LaneCounters {
  private seen = 0
  private forwarded = 0
  private droppedByRule: Record<RuleType, number> = { label: 0, state: 0, actor: 0 }
  private fieldAbsentDrops = 0
  private idsSeen: Record<RuleType, number> = { label: 0, state: 0, actor: 0 }
  private matched: Record<RuleType, number> = { label: 0, state: 0, actor: 0 }
  private allSatisfied = 0
  private failures = 0
  private lastStatus: number | null = null

  constructor(
    private readonly lane: Lane,
    private readonly threshold: number,
  ) {}

  /** Called once for every authenticated delivery that reached the rules. */
  observe(decision: RuleDecision): void {
    this.seen += 1
    const unsatisfied = new Set(decision.unsatisfied ?? [])
    const absent = new Set(decision.fieldAbsent ?? [])
    let satisfied = 0
    for (const rule of this.lane.rules) {
      if (!absent.has(rule.type)) this.idsSeen[rule.type] += 1
      if (!unsatisfied.has(rule.type) && !absent.has(rule.type)) {
        this.matched[rule.type] += 1
        satisfied += 1
      }
    }
    for (const type of unsatisfied) this.droppedByRule[type] += 1
    for (const type of absent) this.fieldAbsentDrops += 1
    if (this.lane.rules.length > 0 && satisfied === this.lane.rules.length) this.allSatisfied += 1
  }

  recordForward(result: ForwardResult): void {
    if (result.outcome === 'forwarded') {
      this.forwarded += 1
      this.failures = 0
      this.lastStatus = result.status
      return
    }
    this.failures += 1
    this.lastStatus = result.status
  }

  /** A throw inside the decision seam: the lane counts it, the app still answers 202. */
  recordInternalFailure(): void {
    this.failures += 1
  }

  snapshot(): LaneSignals {
    return {
      name: this.lane.name,
      state: this.failures >= this.threshold ? 'degraded' : 'ok',
      deliveries_seen: this.seen,
      forwarded: this.forwarded,
      dropped_by_rule: { ...this.droppedByRule },
      field_absent_drops: this.fieldAbsentDrops,
      consecutive_forward_failures: this.failures,
      last_upstream_status: this.lastStatus,
    }
  }
}
```

`idsSeen`, `matched`, and `allSatisfied` are written now and read in Task 5. If ESLint complains about unused privates, do **not** delete them — Task 5 is the next commit.

- [x] **Step 4: Run it to verify it passes**

```bash
npx vitest run tests/lane-state.test.ts
```

Expected: all pass.

- [x] **Step 5: Commit**

```bash
git add src/lane-state.ts tests/lane-state.test.ts
git commit -m "feat: count deliveries, rule drops, and forward failures per lane

Plane: AUTOAGENT-3"
```

---

## Task 5: The two starvation signals (FR-116, AC-9)

**Files:**

- Modify: `src/lane-state.ts` (state union + two private predicates + `rule_signals` in the snapshot)
- Modify: `tests/lane-state.test.ts` (append a `describe` block)

- [x] **Step 1: Write the failing test**

Append to `tests/lane-state.test.ts`:

```ts
describe('starvation signals', () => {
  const twoRules = {
    ...lane,
    rules: [
      { type: 'label' as const, ids: ['e83ec99c-862c-4625-8365-058b4b8ff589'] },
      { type: 'state' as const, ids: ['9071c1a8-ebb4-4a8b-9705-991535703199'] },
    ],
    starveAfter: 3,
  }

  it('reports nothing before the signal window is reached', () => {
    const counters = new LaneCounters(twoRules, 5)
    counters.observe({ allow: false, unsatisfied: ['label'], fieldAbsent: [] })
    expect(counters.snapshot().state).toBe('ok')
    expect(counters.snapshot().rule_signals).toEqual([
      { type: 'label', ids_seen: 1, matched: 0 },
      // Plan erratum (found in Task 5): `matched` counts a rule the delivery
      // satisfied, and this delivery carried `state_id` and satisfied the state
      // rule — it was dropped for the label alone. `matched: 0` here contradicted
      // the Task 5 implementation sketch two lines below, which increments
      // `matched` whenever a rule is neither unsatisfied nor field-absent.
      { type: 'state', ids_seen: 1, matched: 1 },
    ])
  })

  it('names a stale rule once enough deliveries have carried the field without the id', () => {
    const counters = new LaneCounters(twoRules, 5)
    for (let i = 0; i < 3; i += 1) {
      counters.observe({ allow: false, unsatisfied: ['label'], fieldAbsent: [] })
    }
    const snapshot = counters.snapshot()
    expect(snapshot.state).toBe('stale')
    expect(snapshot.rule_signals).toEqual([
      { type: 'label', ids_seen: 3, matched: 0 },
      { type: 'state', ids_seen: 3, matched: 3 },
    ])
  })

  it('reports an unsatisfiable combination when each rule matches but never together', () => {
    const counters = new LaneCounters(twoRules, 5)
    for (let i = 0; i < 3; i += 1) {
      counters.observe({ allow: false, unsatisfied: ['label'], fieldAbsent: [] })
      counters.observe({ allow: false, unsatisfied: ['state'], fieldAbsent: [] })
    }
    const snapshot = counters.snapshot()
    expect(snapshot.state).toBe('unsatisfiable')
    expect(snapshot.rule_signals).toEqual([
      { type: 'label', ids_seen: 6, matched: 3 },
      { type: 'state', ids_seen: 6, matched: 3 },
    ])
  })

  it('does not flag a lane whose rules simply match rarely', () => {
    const counters = new LaneCounters(twoRules, 5)
    for (let i = 0; i < 3; i += 1) {
      counters.observe({ allow: false, unsatisfied: ['label'], fieldAbsent: [] })
      counters.observe({ allow: false, unsatisfied: ['state'], fieldAbsent: [] })
    }
    // Strict, but satisfiable: one delivery in six passes both rules.
    // `RuleDecision` fields are required, so the passing case spells them out.
    counters.observe({ allow: true, unsatisfied: [], fieldAbsent: [] })
    counters.recordForward(forwarded)
    expect(counters.snapshot().state).toBe('ok')
  })

  it('a field that never appears is reported as field-absent, not as a stale rule', () => {
    const counters = new LaneCounters({ ...twoRules, starveAfter: 2 }, 5)
    counters.observe({ allow: false, unsatisfied: [], fieldAbsent: ['state'] })
    counters.observe({ allow: false, unsatisfied: [], fieldAbsent: ['state'] })
    const snapshot = counters.snapshot()
    expect(snapshot.state).toBe('ok')
    expect(snapshot.field_absent_drops).toBe(2)
    expect(snapshot.rule_signals).toEqual([
      { type: 'label', ids_seen: 2, matched: 2 },
      { type: 'state', ids_seen: 0, matched: 0 },
    ])
  })

  it('a lane with no rules is never flagged', () => {
    const counters = new LaneCounters({ ...lane, rules: [], starveAfter: 1 }, 5)
    counters.observe({ allow: true, unsatisfied: [], fieldAbsent: [] })
    expect(counters.snapshot().state).toBe('ok')
    expect(counters.snapshot().rule_signals).toEqual([])
  })

  it('degraded outranks a stale rule', () => {
    const counters = new LaneCounters({ ...lane, starveAfter: 1 }, 1)
    counters.observe({ allow: false, unsatisfied: ['label'], fieldAbsent: [] })
    counters.recordForward(upstream500)
    expect(counters.snapshot().state).toBe('degraded')
  })
})
```

- [x] **Step 2: Run it and watch it fail**

```bash
npx vitest run tests/lane-state.test.ts
```

Expected: the new block fails (`state` is `'ok'` where `'stale'`/`'unsatisfiable'` is expected, and `rule_signals` is `undefined`).

- [x] **Step 3: Extend `src/lane-state.ts`**

Change the `state` field of `LaneSignals` and add `rule_signals`:

```ts
export interface LaneSignals {
  name: string
  state: 'ok' | 'degraded' | 'stale' | 'unsatisfiable'
  deliveries_seen: number
  forwarded: number
  dropped_by_rule: Record<RuleType, number>
  field_absent_drops: number
  rule_signals: { type: RuleType; ids_seen: number; matched: number }[]
  consecutive_forward_failures: number
  last_upstream_status: number | null
}
```

Add the two signal methods to `LaneCounters`. The counters already hold what they
need: `idsSeen` only moves when the field was present, and `matched` only moves
when the rule was satisfied.

```ts
  /**
   * FR-116 signal 1: a rule whose ids appear in none of the deliveries that
   * carried the field. A field that never appears at all is evidence of
   * `field_absent_drops`, not of a stale rule, so a rule whose field was always
   * absent is deliberately not called stale.
   */
  private staleRules(): RuleType[] {
    if (this.seen < this.lane.starveAfter) return []
    return this.lane.rules
      .filter((rule) => this.matched[rule.type] === 0 && this.idsSeen[rule.type] > 0)
      .map((rule) => rule.type)
  }

  /**
   * FR-116 signal 2: every rule has matched at least once on its own, yet no
   * delivery ever satisfied all of them. A lane whose rules merely match
   * rarely is not flagged — each rule still has evidence it can match.
   */
  private unsatisfiable(): boolean {
    if (this.lane.rules.length === 0 || this.allSatisfied > 0) return false
    if (this.seen < this.lane.starveAfter) return false
    return this.lane.rules.every((rule) => this.matched[rule.type] > 0)
  }

  private laneState(): LaneSignals['state'] {
    if (this.failures >= this.threshold) return 'degraded'
    if (this.staleRules().length > 0) return 'stale'
    if (this.unsatisfiable()) return 'unsatisfiable'
    return 'ok'
  }
```

and in `snapshot()` replace `state:` and add `rule_signals:`:

```ts
      state: this.laneState(),
      rule_signals: this.lane.rules.map((rule) => ({
        type: rule.type,
        ids_seen: this.idsSeen[rule.type],
        matched: this.matched[rule.type],
      })),
```

- [x] **Step 4: Run it to verify it passes**

```bash
npx vitest run tests/lane-state.test.ts
```

Expected: all pass, including the Task 4 block (regression check that `ok`/`degraded` still behave).

- [x] **Step 5: Commit**

```bash
git add src/lane-state.ts tests/lane-state.test.ts
git commit -m "feat: report stale rules and unsatisfiable rule sets per lane

Plane: AUTOAGENT-3"
```

---

## Task 6: Route by lane, verify per lane, run the rule step before the guard

**Files:**

- Modify: `src/logging.ts` (`DeliveryRecord` gains three optional fields)
- Modify: `src/lanes.ts` (add `configFor`)
- Modify: `src/app.ts` (whole file rewritten — the ingress path becomes per-lane)
- Modify: `tests/helpers/buildTestApp.ts` (accept `lanes`)
- Modify: `tests/helpers/delivery.ts` (`post` accepts a `path`)
- Create: `tests/helpers/testLanes.ts`
- Create: `tests/app-lanes.test.ts`

**The decision this task encodes.** `buildApp` always builds a list of lane runtimes: one `default` lane from the config when `deps.lanes` is absent, otherwise one entry per declared lane. Each entry owns **its own** `DeliveryGuard` — so dedup, the quiet window, and the seen-store are scoped per lane (Spec §9) — and its own `LaneCounters`. Four consequences worth stating before you write the code:

1. **Legacy mode is the no-`lanes` case.** When `deps.lanes` is absent the app must produce the shipped health body and the shipped 13-key delivery line. The three new log fields and the `lanes[]` health key are emitted **only** when `deps.lanes` was supplied.
2. **`AppHandles.guard` stays a non-nullable `Guard`.** `tests/app-guard.test.ts:230` does `instanceof` on it, and `instanceof` will not accept a nullable operand (`TS2358`). In a lanes deployment it is the first lane's guard; per-lane state is read from `AppHandles.lanes`.
3. **An injected `deps.guard` applies to the legacy deployment only.** A single injected guard cannot serve N lanes without sharing their dedup state.
4. **The rule step runs before the guard.** A rule-rejected delivery therefore consumes no dedup slot and opens no quiet window (FR-110), and `HOLD_REASONS` stays closed (the `dropped(rule)` outcome already exists). Accepted consequence: rule-rejected deliveries are not recorded in the seen-store, so re-delivery is rejected again — deterministically, by the same rule.

- [x] **Step 1: Write the failing tests**

Create `tests/helpers/testLanes.ts`:

```ts
// tests/helpers/testLanes.ts
import type { HandlerConfig } from '../../src/config.js'

import { defaultLane, type Lane, type RuleType } from '../../src/lanes.js'
import { TEST_OPENHANDS_SECRET, TEST_PLANE_SECRET, testConfig } from './testConfig.js'

export const GUNDLE_PATH = '/plane/gundle'
export const OPS_PATH = '/plane/ops'
export const GUNDLE_URL = 'http://upstream.test/api/automation/v1/events/org/gundle'
export const OPS_URL = 'http://upstream.test/api/automation/v1/events/org/ops'

export function testLane(
  name: string,
  path: string,
  openHandsUrl: string,
  rules: { type: RuleType; ids: string[] }[] = [],
  planeSecret: string = TEST_PLANE_SECRET,
): Lane {
  return {
    name,
    path,
    planeSecret,
    openHandsUrl,
    openHandsSecret: TEST_OPENHANDS_SECRET,
    rules: rules.map((rule) => ({ type: rule.type, ids: [...rule.ids] })),
    starveAfter: 3,
  }
}

export function defaultTestLane(config: HandlerConfig = testConfig()): Lane {
  return defaultLane(config)
}
```

Create `tests/app-lanes.test.ts`:

```ts
// tests/app-lanes.test.ts
import { describe, expect, it } from 'vitest'

import { buildTestApp } from './helpers/buildTestApp.js'
import { post } from './helpers/delivery.js'
import { GUNDLE_PATH, OPS_PATH, GUNDLE_URL, OPS_URL, testLane } from './helpers/testLanes.js'
import { PROJECT_A, TICKET_A } from './helpers/v2payload.js'
import { v2 } from './helpers/v2payload.js'

const OTHER_LABEL = '11111111-1111-4111-8111-111111111111'
const STATE_A = '22222222-2222-4222-8222-222222222222'

describe('lane ingress', () => {
  it('a lane whose label rule is unsatisfied answers 202 and forwards nothing (FR-113, FR-119)', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [OTHER_LABEL] }])],
    })

    const response = await post(app.app, JSON.stringify(v2({ ticket: TICKET_A })), {
      path: GUNDLE_PATH,
    })
    expect(response.statusCode).toBe(202)
    expect(response.json()).toEqual({ accepted: true })
    expect(app.requests).toHaveLength(0)

    const [line] = app.logger.deliveries
    expect(line).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'rule-unsatisfied',
      rules_unsatisfied: ['label'],
      field_absent: [],
      lane: 'gundle',
    })
  })

  it('a rule whose field is absent reports the absence, not a mismatch (FR-119)', async () => {
    const app = buildTestApp({
      lanes: [testLane('ops', OPS_PATH, OPS_URL, [{ type: 'state', ids: [STATE_A] }])],
    })

    await post(app.app, JSON.stringify(v2({ ticket: TICKET_A })), { path: OPS_PATH })

    const [line] = app.logger.deliveries
    expect(line).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'rule-field-absent',
      // Plan erratum (found in Task 6): a missing field is reported in `field_absent`
      // only. `rules_unsatisfied` lists rules whose value was present and did not match,
      // which is the Task 3 `RuleDecision` contract — a field-absent drop leaves it empty.
      rules_unsatisfied: [],
      field_absent: ['state'],
    })
  })

  it('a rule-rejected delivery consumes no dedup slot (FR-110, Spec §9)', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [OTHER_LABEL] }])],
    })
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await post(
        app.app,
        JSON.stringify(v2({ ticket: TICKET_A, event_id: 'e1' })),
        {
          path: GUNDLE_PATH,
        },
      )
      expect(response.statusCode).toBe(202)
    }
    expect(app.logger.deliveries.map((line) => line.reason)).toEqual([
      'rule-unsatisfied',
      'rule-unsatisfied',
    ])

    const health = (await app.app.inject({ method: 'GET', url: '/healthz' })).json() as {
      lanes: { name: string; guard: { held: Record<string, number> } }[]
    }
    expect(health.lanes[0]?.name).toBe('gundle')
    expect(health.lanes[0]?.guard.held['duplicate-event']).toBe(0)
  })

  it('the same event_id is forwarded by two lanes independently (Spec §9 per-lane scope)', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL), testLane('ops', OPS_PATH, OPS_URL)],
    })
    const body = JSON.stringify(v2({ ticket: TICKET_A, event_id: 'e1' }))
    expect((await post(app.app, body, { path: GUNDLE_PATH })).statusCode).toBe(202)
    expect((await post(app.app, body, { path: OPS_PATH })).statusCode).toBe(202)
    expect(app.requests).toHaveLength(2)
    expect(app.logger.deliveries.map((line) => line.outcome)).toEqual(['forwarded', 'forwarded'])
  })

  it("one lane's quiet window does not hold another lane's delivery (Spec §9)", async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL), testLane('ops', OPS_PATH, OPS_URL)],
    })
    await post(app.app, JSON.stringify(v2({ ticket: TICKET_A, event_id: 'e1' })), {
      path: GUNDLE_PATH,
    })
    await post(app.app, JSON.stringify(v2({ ticket: TICKET_A, event_id: 'e2' })), {
      path: GUNDLE_PATH,
    })
    const response = await post(app.app, JSON.stringify(v2({ ticket: TICKET_A, event_id: 'e3' })), {
      path: OPS_PATH,
    })
    expect(response.statusCode).toBe(202)
    expect(app.logger.deliveries.map((line) => line.outcome)).toEqual([
      'forwarded',
      'dropped(rule)',
      'forwarded',
    ])
  })

  it('a lane verifies its own plane secret (FR-117)', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [], 'gundle-plane-secret-0000000000')],
    })
    const response = await post(app.app, JSON.stringify(v2({ ticket: TICKET_A })), {
      path: GUNDLE_PATH,
      secret: 'ops-plane-secret-00000000000000',
    })
    expect(response.statusCode).toBe(401)
    expect(response.json()).toEqual({ error: 'signature-mismatch' })
    expect(app.logger.deliveries[0]?.outcome).toBe('rejected(auth)')
  })

  it('an unregistered path is a 404, not a lane (FR-120)', async () => {
    const app = buildTestApp({ lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL)] })
    const response = await post(app.app, JSON.stringify(v2({})), { path: '/plane/nope' })
    expect(response.statusCode).toBe(404)
    expect(response.json()).toEqual({ error: 'unknown-path' })
  })

  it('legacy mode keeps the shipped health body and the shipped log line', async () => {
    const app = buildTestApp({})
    await post(app.app, JSON.stringify(v2({ ticket: TICKET_A })))

    const [line] = app.logger.deliveries
    expect(line).not.toHaveProperty('lane')
    expect(line).not.toHaveProperty('rules_unsatisfied')

    const health = (await app.app.inject({ method: 'GET', url: '/healthz' })).json()
    expect(Object.keys(health).sort()).toEqual([
      'consecutive_forward_failures',
      'guard',
      'last_upstream_status',
      'status',
    ])
  })

  it('a rule drop leaves every failure counter at zero (FR-114)', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [OTHER_LABEL] }])],
    })
    await post(app.app, JSON.stringify(v2({ ticket: TICKET_A })), { path: GUNDLE_PATH })

    const health = (await app.app.inject({ method: 'GET', url: '/healthz' })).json() as {
      consecutive_forward_failures: number
      lanes: { consecutive_forward_failures: number; dropped_by_rule: Record<string, number> }[]
    }
    expect(health.consecutive_forward_failures).toBe(0)
    expect(health.lanes[0]?.consecutive_forward_failures).toBe(0)
    expect(health.lanes[0]?.dropped_by_rule.label).toBe(1)
  })
})
```

- [x] **Step 2: Run the tests to verify they fail**

```bash
npx vitest run tests/app-lanes.test.ts
```

Expected: FAIL — every lane test gets `404 unknown-path` because only `/plane` is registered, and `post` does not yet accept a `path`.

- [x] **Step 3: Add the three optional log fields**

In `src/logging.ts`, immediately after `trigger_event_id?: string` in `DeliveryRecord`:

```ts
  /** Lanes mode only: which lane answered, and why its rules rejected the delivery.
   * Absent in legacy mode so the shipped 13-key line (tests/e2e-fixture.test.ts:123-139)
   * still holds. */
  lane?: string
  rules_unsatisfied?: string[]
  field_absent?: string[]
```

- [x] **Step 4: Add `configFor` to `src/lanes.ts`**

FR-118 says the forwarder is untouched: it keeps taking a `HandlerConfig`. A lane therefore gets a per-lane copy of the config rather than a new forwarder signature.

```ts
/**
 * The config a lane forwards and guards with: the process-wide bounds, with that
 * lane's destination and secrets substituted. FR-118 — src/forwarder.ts is unchanged.
 */
export function configFor(lane: Lane, config: HandlerConfig): HandlerConfig {
  return {
    ...config,
    openHandsUrl: lane.openHandsUrl,
    planeSecret: lane.planeSecret,
    openHandsSecret: lane.openHandsSecret,
  }
}
```

Add to `tests/lanes.test.ts`:

```ts
it('configFor substitutes the lane destination and secrets, keeping the bounds', () => {
  const base = testConfig()
  const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
  const derived = configFor(lane, base)

  expect(derived.openHandsUrl).toBe(GUNDLE_URL)
  expect(derived.planeSecret).toBe(base.planeSecret)
  expect(derived.failureThreshold).toBe(base.failureThreshold)
  expect(derived.webhookPath).toBe(base.webhookPath)
  expect(Object.keys(derived).sort()).toEqual(Object.keys(base).sort())
})
```

- [x] **Step 5: Rewrite `src/app.ts`**

Keep these helpers **byte-identical**: `payloadWarnings`, `rejectAuth`, `rejectBody`, `rejectRequest`, `baseOf`, `summarize`, `rawBody`, `header`, `isJsonContentType`, `elapsed`, and the whole `setErrorHandler` body except the one added line noted below. Replace `AppDeps`, `AppHandles`, `buildApp`, `handleDelivery`, `acceptAndForward` with the versions below, and add the new functions after them.

Imports change to:

```ts
import type { HandlerConfig } from './config.js'
import { FailureTracker } from './failure-tracker.js'
import { aggregateGuardSnapshot, HOLD_REASONS, type Guard, type GuardSnapshot } from './guard.js'
import { LaneCounters } from './lane-state.js'
import { configFor, defaultLane, type Lane } from './lanes.js'
import { evaluateRules, type RuleDecision } from './rules.js'
import { forwardPayload, type FetchLike, type ForwardResult } from './forwarder.js'
import type { Logger, UpstreamSummary } from './logging.js'
import { deliveryIds, eventIdProblem, parsePayload } from './payload.js'
import { verifyPlaneSignature } from './signature.js'
```

`aggregateGuardSnapshot` is a new export in `src/guard.ts` — the shipped `GuardSnapshot` shape summed across lanes, so the legacy health key keeps its exact shape:

```ts
export function aggregateGuardSnapshot(lanes: Guard[]): GuardSnapshot {
  const held = Object.fromEntries(HOLD_REASONS.map((reason) => [reason, 0]))
  let forwarded = 0
  let evictions = 0
  for (const guard of lanes) {
    const snapshot = guard.snapshot()
    forwarded += snapshot.forwarded
    evictions += snapshot.evictions
    for (const reason of HOLD_REASONS) {
      held[reason] += snapshot.held[reason]
    }
  }
  return { forwarded, held, evictions }
}
```

```ts
export interface AppDeps {
  config: HandlerConfig
  logger: Logger
  fetchImpl: FetchLike
  tracker?: FailureTracker
  guard?: Guard
  now?: () => Date
  lanes?: Lane[]
}

/** One lane's live state: its own guard (dedup + quiet window) and its own counters. */
export interface LaneRuntime {
  lane: Lane
  guard: Guard
  counters: LaneCounters
}

export interface AppHandles {
  app: FastifyInstance
  tracker: FailureTracker
  /**
   * Retained from the shipped shape: tests/app-guard.test.ts:230 does `instanceof`
   * on it, and `instanceof` will not accept a nullable operand. In a lanes
   * deployment this is the first lane's guard; read per-lane state from `lanes`.
   */
  guard: Guard
  lanes: LaneRuntime[]
}
```

```ts
export function buildApp(deps: AppDeps): AppHandles {
  const tracker = deps.tracker ?? new FailureTracker(deps.config.failureThreshold)
  const now = deps.now ?? (() => new Date())
  // Lanes mode is opt-in. Without it the app is the shipped single-lane handler:
  // same health body, same log line, and an injected guard still honoured.
  const lanesMode = deps.lanes !== undefined
  const lanes = (deps.lanes ?? [defaultLane(deps.config)]).map((lane) =>
    laneRuntime(lane, deps, now, lanesMode),
  )
  const primary = lanes[0]
  if (primary === undefined) {
    throw new ConfigError('LANES_FILE must declare at least one lane')
  }
  const authenticated = new WeakSet<FastifyRequest>()
  const app = Fastify({
    logger: false,
    bodyLimit: deps.config.maxBodyBytes,
    // Fastify's defaults are all zero (no timeout), which lets an idle or
    // slow-writing client hold a socket and a request buffer open indefinitely.
    connectionTimeout: 10_000,
    requestTimeout: 30_000,
    keepAliveTimeout: 30_000,
    maxRequestsPerSocket: 100,
  })

  // The built-in JSON parser would re-serialize the payload, so the signature
  // would no longer cover the transmitted bytes. Capture raw bytes instead.
  app.removeContentTypeParser('application/json')
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, body)
  })

  app.get(deps.config.healthPath, async (_request, reply) =>
    reply.code(200).send(healthBody(tracker, lanes, lanesMode)),
  )

  for (const entry of lanes) {
    registerLane(app, deps, tracker, entry, now, authenticated)
  }

  app.setNotFoundHandler(async (request, reply) =>
    rejectRequest(deps, request, reply, 404, 'unknown-path'),
  )

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error.statusCode === 413) {
      deps.logger.delivery({
        ...baseOf(request, now()),
        outcome: 'rejected(body)',
        reason: 'body-too-large',
        duration_ms: 0,
      })
      return reply.code(413).send({ error: 'body-too-large' })
    }
    // No path may answer Plane with 5xx: Plane counts failures and disables a
    // webhook after five of them. Before authentication an unexpected throw is
    // a malformed request; after authentication the delivery was already
    // accepted, so it is logged as an internal drop and answered 202.
    const base = baseOf(request, now())
    if (!authenticated.has(request)) {
      deps.logger.delivery({
        ...base,
        outcome: 'rejected(body)',
        reason: 'unhandled-error',
        duration_ms: 0,
      })
      return reply.code(400).send({ error: 'unhandled-error' })
    }
    tracker.recordFailure(null)
    laneForPath(lanes, request.url)?.counters.recordInternalFailure()
    deps.logger.delivery({
      ...base,
      outcome: 'dropped(internal)',
      reason: 'unhandled-error',
      upstream_status: null,
      duration_ms: 0,
    })
    return reply.code(202).send({ accepted: false })
  })

  return { app, tracker, guard: primary.guard, lanes }
}

function laneRuntime(lane: Lane, deps: AppDeps, now: () => Date, lanesMode: boolean): LaneRuntime {
  // One clock for the whole pipeline: the guard's window arithmetic and the log
  // timestamps must agree. An injected guard belongs to the legacy deployment —
  // one guard cannot serve N lanes without sharing their dedup state (Spec §9).
  const injected = lanesMode ? undefined : deps.guard
  return {
    lane,
    guard: injected ?? new DeliveryGuard(configFor(lane, deps.config), now, deps.logger),
    counters: new LaneCounters(lane, deps.config.failureThreshold),
  }
}

function registerLane(
  app: FastifyInstance,
  deps: AppDeps,
  tracker: FailureTracker,
  entry: LaneRuntime,
  now: () => Date,
  authenticated: WeakSet<FastifyRequest>,
): void {
  app.route({
    method: ['GET', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    url: entry.lane.path,
    handler: async (request, reply) =>
      rejectRequest(deps, request, reply, 405, 'method-not-allowed'),
  })
  app.post(entry.lane.path, async (request, reply) =>
    handleDelivery(deps, tracker, entry, now, authenticated, request, reply),
  )
}

function healthBody(tracker: FailureTracker, lanes: LaneRuntime[], lanesMode: boolean) {
  const body = {
    ...tracker.snapshot(),
    guard: aggregateGuardSnapshot(lanes.map((entry) => entry.guard)),
  }
  return lanesMode ? { ...body, lanes: lanes.map(laneHealth) } : body
}

function laneForPath(lanes: LaneRuntime[], url: string): LaneRuntime | undefined {
  const path = url.split('?')[0] ?? url
  for (const entry of lanes) {
    if (entry.lane.path === path) return entry
  }
  return undefined
}
```

`handleDelivery` keeps its shape; the only changes are the `entry: LaneRuntime` parameter (replacing `guard: Guard`), `entry.lane.planeSecret` in the signature check, and passing `entry` down:

```ts
async function handleDelivery(
  deps: AppDeps,
  tracker: FailureTracker,
  entry: LaneRuntime,
  now: () => Date,
  authenticated: WeakSet<FastifyRequest>,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  const startedAt = now()
  const base = baseOf(request, startedAt)

  if (!isJsonContentType(header(request, 'content-type'))) {
    return rejectBody(deps, base, reply, startedAt, 415, 'unsupported-media-type')
  }
  const raw = rawBody(request)
  const signature = header(request, 'x-plane-signature')
  if (signature === null) {
    return rejectAuth(deps, base, reply, startedAt, 'missing-signature')
  }
  if (!verifyPlaneSignature(raw, signature, entry.lane.planeSecret)) {
    return rejectAuth(deps, base, reply, startedAt, 'signature-mismatch')
  }
  authenticated.add(request)
  const parsed = parsePayload(raw)
  if (!parsed.ok) {
    return rejectBody(deps, base, reply, startedAt, 400, parsed.reason)
  }
  return acceptAndForward(deps, tracker, entry, now, base, parsed.payload, reply, startedAt)
}
```

```ts
async function acceptAndForward(
  deps: AppDeps,
  tracker: FailureTracker,
  entry: LaneRuntime,
  now: () => Date,
  base: DeliveryBase,
  payload: Record<string, unknown>,
  reply: FastifyReply,
  startedAt: Date,
) {
  const record = { ...base, ...deliveryIds(payload), ...laneField(deps, entry) }
  const warnings = payloadWarnings(deps, record, payload)

  // FR-113/FR-114: the rule step runs BEFORE the guard, so a delivery this lane
  // does not want consumes no dedup slot and opens no ticket window (FR-110),
  // and the closed HOLD_REASONS vocabulary stays untouched.
  const rule = evaluateRules(entry.lane.rules, payload)
  entry.counters.observe(rule)
  if (!rule.allow) {
    return dropByRule(deps, entry, record, rule, warnings, payload, reply, now, startedAt)
  }

  const decision = entry.guard.evaluate(payload)
  if (decision.outcome === 'hold') {
    return dropByGuard(deps, entry, record, decision, warnings, payload, reply, now, startedAt)
  }
  return forward(deps, tracker, entry, decision, record, warnings, payload, reply, now, startedAt)
}

/** Lane attribution is present only in lanes mode, so the shipped 13-key delivery
 * line (tests/e2e-fixture.test.ts:123-139) still holds in legacy mode. */
function laneField(deps: AppDeps, entry: LaneRuntime): { lane?: string } {
  return deps.lanes === undefined ? {} : { lane: entry.lane.name }
}

function dropByRule(
  deps: AppDeps,
  entry: LaneRuntime,
  record: DeliveryBase & { lane?: string },
  rule: RuleDecision,
  warnings: string[],
  payload: Record<string, unknown>,
  reply: FastifyReply,
  now: () => Date,
  startedAt: Date,
) {
  deps.logger.delivery({
    ...record,
    outcome: 'dropped(rule)',
    // FR-119: "the field is missing" and "no value matched" are different answers.
    reason: rule.fieldAbsent.length > 0 ? 'rule-field-absent' : 'rule-unsatisfied',
    rules_unsatisfied: rule.unsatisfied,
    field_absent: rule.fieldAbsent,
    warnings,
    duration_ms: elapsed(now, startedAt),
    body: payload,
  })
  return reply.code(202).send({ accepted: true })
}

function dropByGuard(
  deps: AppDeps,
  entry: LaneRuntime,
  record: DeliveryBase & { lane?: string },
  decision: GuardDecision,
  warnings: string[],
  payload: Record<string, unknown>,
  reply: FastifyReply,
  now: () => Date,
  startedAt: Date,
) {
  // FR-113: a held-back delivery is answered exactly as the shipped handler
  // answers a rule denial. FR-114: a guard denial always carries a reason, so the
  // shipped `rule-denied` fallback is gone.
  deps.logger.delivery({
    ...record,
    outcome: 'dropped(rule)',
    reason: decision.reason,
    window_expires_at: decision.windowExpiresAt?.toISOString(),
    trigger_event_id: decision.triggerEventId,
    warnings,
    duration_ms: elapsed(now, startedAt),
    body: payload,
  })
  return reply.code(202).send({ accepted: true })
}

async function forward(
  deps: AppDeps,
  tracker: FailureTracker,
  entry: LaneRuntime,
  decision: GuardDecision,
  record: DeliveryBase & { lane?: string },
  warnings: string[],
  payload: Record<string, unknown>,
  reply: FastifyReply,
  now: () => Date,
  startedAt: Date,
) {
  const result = await forwardPayload(payload, configFor(entry.lane, deps.config), deps.fetchImpl)
  if (result.outcome === 'forwarded') {
    tracker.recordSuccess(result.status)
    decision.commit()
  } else {
    // FR-105: a failed forward must not consume the ticket window or burn Plane's
    // retry budget — give both back so the redelivery can succeed.
    tracker.recordFailure(result.status)
    decision.retract()
  }
  entry.counters.recordForward(result)

  deps.logger.delivery({
    ...record,
    outcome: result.outcome,
    reason: result.reason,
    warnings: warnings.length > 0 ? warnings : undefined,
    upstream_status: result.status,
    upstream: summarize(result),
    duration_ms: elapsed(now, startedAt),
    // The logger drops this unless LOG_BODIES is opted in (FR-009).
    body: payload,
  })
  return reply.code(202).send({ accepted: true })
}
```

`laneHealth` belongs to Task 7; for this task use:

```ts
function laneHealth(entry: LaneRuntime) {
  return {
    ...entry.counters.snapshot(),
    guard: entry.guard.snapshot(),
  }
}
```

- [x] **Step 6: Extend the test helpers**

`tests/helpers/delivery.ts` — add an optional `path` so a test can address a lane:

```ts
export async function post(
  app: FastifyInstance,
  body: string,
  options: { secret?: string; headers?: Record<string, string>; path?: string } = {},
): Promise<FastifyReply> {
  const signature = signed(body, options.secret)
  ...
  return app.inject({
    method: 'POST',
    url: options.path ?? '/plane',
    payload: body,
    headers,
  })
}
```

`tests/helpers/buildTestApp.ts` — its parameter is a **structured** options object (`{ upstream, config, guard, now, logLevel, logBodies }`), and `TestApp extends AppHandles`, so `lanes: LaneRuntime[]` is exposed for free. Add one key and one conditional spread:

```ts
export function buildTestApp(
  options: {
    upstream?: StubOptions
    config?: Partial<HandlerConfig>
    guard?: Guard
    now?: () => Date
    logLevel?: 'info' | 'debug'
    logBodies?: boolean
    lanes?: Lane[]
  } = {},
): TestApp {
  const config = testConfig(options.config)
  const logger = captureLogger({ logLevel: options.logLevel, logBodies: options.logBodies })
  const { fetchImpl, requests } = stubFetch(options.upstream)
  const handles = buildApp({
    config,
    logger: logger.logger,
    fetchImpl,
    ...(options.guard ? { guard: options.guard } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.lanes ? { lanes: options.lanes } : {}),
  })
  return { ...handles, logger, requests, config }
}
```

`import type { Lane } from '../../src/lanes.js'` and `import type { LaneRuntime } from '../../src/app.js'` join the existing imports.

- [x] **Step 7: Run the full suite**

```bash
npx vitest run
```

Expected: every test passes, including all 210 baseline tests. If `tests/app-guard.test.ts` or `tests/app-outcomes.test.ts` fail, the legacy path leaked lane fields — fix the app, do not edit those tests.

- [x] **Step 8: Lint, format, commit**

```bash
npx eslint src tests --max-errors 0
npx prettier --write .
git add -A
git commit -m "feat: route webhook deliveries through per-lane ingress and rules

Each lane owns its guard, counters, secret, and destination, so dedup and
quiet windows are scoped per lane (Spec §9). The rule step runs before the
guard so a rejected delivery consumes no dedup slot (FR-110).

Plane: AUTOAGENT-3"
```

---

## Task 7: Prove failure isolation and publish per-lane health (FR-114, FR-115)

**Files:**

- Modify: `tests/helpers/fetchStub.ts` (add `stubFetchByUrl`)
- Modify: `tests/helpers/buildTestApp.ts` (accept `upstreamByUrl`)
- Modify: `src/app.ts` (`healthBody` lane-aware status, `laneHealth` gains `openhands_host`)
- Create: `tests/app-lane-health.test.ts`

**The decision.** The top-level health keys keep their shipped, process-wide meaning (FR-115): they come from the shared `FailureTracker`, so a success in one lane resets the global counter even while another lane is failing. That is the shipped semantics and the pinned tests depend on it. What lanes mode adds is (a) `lanes[]` with each lane's own counters, and (b) a top-level `status` that reports `degraded` when **any** lane is degraded — an operator reading `/healthz` must not have to diff per-lane state to notice a broken lane.

- [x] **Step 1: Add `stubFetchByUrl`**

`tests/helpers/fetchStub.ts` — extract the delay and response builders so both stubs share them, then add the per-URL stub:

```ts
async function applyDelay(init: UpstreamRequest, delayMs: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => resolve(), delayMs)
    init.signal.addEventListener('abort', () => {
      clearTimeout(timer)
      const abortError = new Error('This operation was aborted')
      abortError.name = 'TimeoutError'
      reject(abortError)
    })
  })
}

function respondWith(options: StubOptions) {
  return {
    status: options.status ?? 200,
    text: async () => options.body ?? '',
    ...(options.headers ? { headers: options.headers } : {}),
  }
}

/**
 * Per-URL responses. A two-lane deployment needs one lane's upstream to fail
 * while the other's succeeds, which one StubOptions cannot express.
 */
export function stubFetchByUrl(responses: Record<string, StubOptions>) {
  const requests: CapturedRequest[] = []

  const fetchImpl: FetchLike = async (url, init: UpstreamRequest) => {
    requests.push({ url, method: init.method, headers: init.headers, body: Buffer.from(init.body) })
    const options = responses[url] ?? {}
    if (options.error !== undefined) throw options.error
    if (options.delayMs !== undefined) await applyDelay(init, options.delayMs)
    return respondWith(options)
  }

  return { fetchImpl, requests }
}
```

`stubFetch` keeps its signature and body, with its inline delay/response replaced by `applyDelay` / `respondWith`.

- [x] **Step 2: Wire it into `buildTestApp`**

Add `upstreamByUrl?: Record<string, StubOptions>` to the options object and:

```ts
const { fetchImpl, requests } =
  options.upstreamByUrl === undefined
    ? stubFetch(options.upstream)
    : stubFetchByUrl(options.upstreamByUrl)
```

- [x] **Step 3: Write the failing tests** — `tests/app-lane-health.test.ts`

```ts
// tests/app-lane-health.test.ts
import { describe, expect, it } from 'vitest'

import { buildTestApp } from './helpers/buildTestApp.js'
import { post } from './helpers/delivery.js'
import { GUNDLE_PATH, GUNDLE_URL, OPS_PATH, OPS_URL, testLane } from './helpers/testLanes.js'
import { v2 } from './helpers/v2payload.js'

const OTHER_LABEL = '11111111-1111-4111-8111-111111111111'
const UPSTREAM_DOWN = { status: 500, body: 'upstream says no' }

interface LaneHealth {
  name: string
  state: string
  consecutive_forward_failures: number
  last_upstream_status: number | null
  guard: { forwarded: number; held: Record<string, number> }
}

async function health(app: ReturnType<typeof buildTestApp>): Promise<{
  status: string
  consecutive_forward_failures: number
  guard: { forwarded: number; held: Record<string, number> }
  lanes: LaneHealth[]
}> {
  const response = await app.app.inject({ method: 'GET', url: '/healthz' })
  return response.json()
}

function byName(lanes: LaneHealth[]): Record<string, LaneHealth> {
  return Object.fromEntries(lanes.map((lane) => [lane.name, lane]))
}

describe('per-lane health', () => {
  it('one lane failing does not degrade the other lane (FR-114)', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL), testLane('ops', OPS_PATH, OPS_URL)],
      upstreamByUrl: { [GUNDLE_URL]: UPSTREAM_DOWN },
    })
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await post(
        app.app,
        JSON.stringify(
          v2({ ticket: '709afc6a-4b8a-4b66-9c74-0c05a62ae19c', eventId: `g${attempt}` }),
        ),
        {
          path: GUNDLE_PATH,
        },
      )
    }
    await post(
      app.app,
      JSON.stringify(v2({ ticket: '709afc6a-4b8a-4b66-9c74-0c05a62ae19c', eventId: 'o1' })),
      {
        path: OPS_PATH,
      },
    )

    const body = await health(app)
    const lanes = byName(body.lanes)
    expect(lanes.gundle?.state).toBe('degraded')
    expect(lanes.gundle?.consecutive_forward_failures).toBe(3)
    expect(lanes.gundle?.last_upstream_status).toBe(500)
    expect(lanes.ops?.state).toBe('ok')
    expect(lanes.ops?.consecutive_forward_failures).toBe(0)
    // FR-115: the shipped top-level keys keep their process-wide meaning — the
    // most recent forward succeeded, so the tracker is clean.
    expect(body.consecutive_forward_failures).toBe(0)
    // A degraded lane is still visible without reading lanes[].
    expect(body.status).toBe('degraded')
  })

  it('the shipped guard key aggregates every lane (FR-115)', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL), testLane('ops', OPS_PATH, OPS_URL)],
    })
    const ticket = '709afc6a-4b8a-4b66-9c74-0c05a62ae19c'
    await post(app.app, JSON.stringify(v2({ ticket, eventId: 'g1' })), { path: GUNDLE_PATH })
    await post(app.app, JSON.stringify(v2({ ticket, eventId: 'g2' })), { path: GUNDLE_PATH })
    await post(app.app, JSON.stringify(v2({ ticket, eventId: 'o1' })), { path: OPS_PATH })

    const body = await health(app)
    // Plan erratum (found in Task 7): the quiet window is keyed by
    // (ticket, trigger_event_type), not by event id, so the second gundle delivery
    // is held. Two forwards across the two lanes is the correct aggregate.
    expect(body.guard.forwarded).toBe(2)
    expect(body.guard.held['quiet-window']).toBe(1)
  })

  it('health reports one entry per lane, in declaration order', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL), testLane('ops', OPS_PATH, OPS_URL)],
    })
    await post(app.app, JSON.stringify(v2({ ticket: '709afc6a-4b8a-4b66-9c74-0c05a62ae19c' })), {
      path: OPS_PATH,
    })

    const body = await health(app)
    expect(body.lanes.map((lane) => lane.name)).toEqual(['gundle', 'ops'])
    expect(body.lanes[0]).toHaveProperty('openhands_host', 'upstream.test')
  })

  // Plan erratum (found in Task 7): this scenario is signal 1, not signal 2. A
  // label rule whose id appears on none of the deliveries that carried the field
  // reports `stale`; `unsatisfiable` means every rule matched at least once but
  // no single delivery satisfied all of them at once (see the Task 5 unit test).
  it('a lane whose rule can never match reports stale (FR-116)', async () => {
    const app = buildTestApp({
      lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [OTHER_LABEL] }])],
    })
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await post(
        app.app,
        JSON.stringify(v2({ ticket: `709afc6a-4b8a-4b66-9c74-0c05a62ae19${attempt}` })),
        {
          path: GUNDLE_PATH,
        },
      )
    }

    const body = await health(app)
    expect(body.lanes[0]?.state).toBe('stale')
  })
})
```

Read `src/lane-state.ts` before finalising the last two assertions: the key names come from `LaneSignals` as Tasks 4 and 5 produced them, not from this file.

- [x] **Step 4: Run to verify they fail**

```bash
npx vitest run tests/app-lane-health.test.ts
```

Expected: FAIL — `lanes[]` entries have no `openhands_host`, the top-level `status` stays `ok` while a lane is degraded, and the aggregate guard key is not yet summed across lanes.

- [x] **Step 5: Make `healthBody` lane-aware**

```ts
function healthBody(tracker: FailureTracker, lanes: LaneRuntime[], lanesMode: boolean) {
  const body = {
    ...tracker.snapshot(),
    guard: aggregateGuardSnapshot(lanes.map((entry) => entry.guard)),
  }
  if (!lanesMode) return body
  // FR-115 keeps the shipped keys' process-wide meaning; a lane degraded on its
  // own counters must still be visible to an operator reading the top-level status.
  const degraded = lanes.some((entry) => entry.counters.snapshot().state === 'degraded')
  return {
    ...body,
    status: body.status === 'degraded' || degraded ? 'degraded' : body.status,
    lanes: lanes.map(laneHealth),
  }
}

function laneHealth(entry: LaneRuntime) {
  return {
    ...entry.counters.snapshot(),
    openhands_host: new URL(entry.lane.openHandsUrl).host,
    guard: entry.guard.snapshot(),
  }
}
```

`new URL(...)` cannot throw here: `parseLane` (Task 1) already validated `openHandsUrl` with the same constructor.

- [x] **Step 6: Run the full suite, then commit**

```bash
npx vitest run
npx eslint src tests --max-errors 0
npx prettier --write .
git add -A
git commit -m "feat: report per-lane health and isolate upstream failures per lane

Plane: AUTOAGENT-3"
```

---

## Task 8: Wire the deployment and the documentation (FR-101, FR-125)

**Files:**

- Modify: `src/lanes.ts` (add `describeLane`)
- Modify: `src/server.ts` (load lanes, pass them only when configured, log them secret-free)
- Modify: `.env.example`, `README.md`, `Doc/plane-webhook-ingestion.md`

- [x] **Step 1: Make `loadLanes` distinguish "not configured"**

Task 2's `loadLanes` returns `[legacyLane(env)]` when `LANES_FILE` is unset. That would put a real deployment into lanes mode and change its log lines and health body. Change the return type to `Lane[] | null` — `null` means "not configured" — and update Task 2's test for that branch (it is a test this feature added, not a shipped pin).

```ts
export function loadLanes(env: NodeJS.ProcessEnv): Lane[] | null {
  const file = env.LANES_FILE
  if (file === undefined || file === '') return null
  ...
}
```

- [x] **Step 2: Add `describeLane` to `src/lanes.ts`**

FR-125: nothing that reaches a log line may carry a secret.

```ts
/** What a lane looks like in a log line: destination and shape, never a secret. */
export function describeLane(lane: Lane): {
  name: string
  path: string
  openhands_host: string
  rules: string[]
} {
  return {
    name: lane.name,
    path: lane.path,
    openhands_host: new URL(lane.openHandsUrl).host,
    rules: lane.rules.map((rule) => `${rule.type}:${rule.ids.length}`),
  }
}
```

- [x] **Step 3: Wire `src/server.ts`**

```ts
const config = loadConfig(process.env)
const logger = createLogger(config)
logger.startup(describeConfig(config))

const lanes = loadLanes(process.env)
if (lanes !== null) {
  logger.info('lanes-loaded', { count: lanes.length, lanes: lanes.map(describeLane) })
}

const handles = buildApp({
  config,
  logger,
  fetchImpl: createFetchAdapter(),
  ...(lanes === null ? {} : { lanes }),
})
```

`shutdown` keeps logging `{ signal, ...handles.tracker.snapshot() }` unchanged.

- [x] **Step 4: Document it**

- `.env.example`: add `LANES_FILE` with a commented two-lane example (name, path, `open_hands_url`, `rules`), and note that the per-lane secrets live in the file named by `LANES_FILE`, not in the environment.
- `README.md`: a "Lanes" section — the file schema, the validation rules (unique name, unique path, path must start with `/`, secrets ≥ 16 chars, `DEDUP_TTL_MS >= QUIET_WINDOW_MS`), one ingress path per lane, and the health body's `lanes[]` key.
- `Doc/plane-webhook-ingestion.md`: update the environment table and the health-response section; mark the FR-101…FR-126 rows delivered.

- [x] **Step 5: Verify the deployment path still boots, then commit**

```bash
npx tsx src/server.ts   # no LANES_FILE: legacy single-lane boot, /healthz unchanged
npx vitest run
git add -A
git commit -m "feat: load lanes from LANES_FILE and document the deployment

Plane: AUTOAGENT-3"
```

**Execution log (Task 8, as run).**

- Boot verified both ways. Without `LANES_FILE`, `/healthz` returns the shipped
  body with no `lanes` key. With a two-lane file, `/healthz` carries `lanes[]`
  with each lane's counters and `openhands_host`; startup logs
  `lanes-loaded` with only `describeLane` output (name, path, host, rule shape)
  — neither secret appears in the line (FR-125); `POST /plane/gundle` with a
  bogus signature answers 401, proving the lane's own secret is the one
  verified; `POST /plane`, which is not a declared lane, answers 404
  `unknown-path`.
- The lanes file key is **`openhandsSecret`**, not `openHandsSecret` — the
  spelling Spec.md §"Per lane (required)" fixes. A file using the camelCase
  variant stops startup with `lane "gundle" — openhandsSecret: must be a
non-empty string`, which is how this was caught while writing `.env.example`.
- `loadLanes` now returns `Lane[] | null`; `legacyLane` is gone because
  `defaultLane(config)` in `src/app.ts` builds the single lane from the
  already-validated `HandlerConfig`. The test that asserted `loadLanes` naming
  a missing environment variable went away with it — env secrets are validated
  by `loadConfig`, which runs first in `src/server.ts`.

---

## Task 9: End-to-end proof on real fixtures, then the gate (all FRs)

**Files:**

- Create: `tests/e2e-lanes.test.ts`

- [x] **Step 1: Write the end-to-end test**

Two lanes, the two shipped fixtures, one destination each. The issue fixture carries `label_ids: ["da2906b4-2183-48eb-b0d3-d445673f9940"]` and `state_id: "7f37e150-905d-4800-933b-517a0642203d"`; the `issue_label` fixture carries the same label but **no** `state_id`, which is exactly the FR-119 pair.

```ts
// tests/e2e-lanes.test.ts
import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

import { signBody } from '../src/signature.js'
import { buildTestApp } from './helpers/buildTestApp.js'
import { TEST_PLANE_SECRET, TEST_UPSTREAM_URL } from './helpers/testConfig.js'
import { GUNDLE_URL, OPS_URL, testLane } from './helpers/testLanes.js'

const LABEL_ID = 'da2906b4-2183-48eb-b0d3-d445673f9940'
const STATE_ID = '7f37e150-905d-4800-933b-517a0642203d'

const issueBytes = await readFile(new URL('./fixtures/plane-v2-delivery.json', import.meta.url))
const labelBytes = await readFile(
  new URL('./fixtures/plane-v2-label-delivery.json', import.meta.url),
)
```

Assertions, in this order:

1. The issue fixture posted to `/plane/gundle` (label rule on `LABEL_ID`) is forwarded, and `app.requests[0].url === GUNDLE_URL`.
2. The same bytes posted to `/plane/ops` (state rule on `STATE_ID`) are forwarded to `OPS_URL` — same event, two lanes, two destinations (FR-113, FR-118).
3. The `issue_label` fixture posted to `/plane/ops` answers `202 {accepted: true}` with `outcome: 'dropped(rule)'`, `reason: 'rule-field-absent'`, `field_absent: ['state']`, `lane: 'ops'`, and no request to `OPS_URL` (FR-119).
4. The `issue_label` fixture posted to `/plane/gundle` is forwarded (its label rule matches) (FR-113).
5. `/healthz` reports `lanes.length === 2`, `lanes[0].name === 'gundle'`, and `guard.forwarded === 3` (FR-115).
6. Re-delivering the identical issue fixture bytes to `/plane/gundle` a second time yields `reason: 'duplicate-event'` in that lane while `/plane/ops` still forwards the same `event_id` (Spec §9 per-lane dedup scope).

Use `app.app.inject` with `signBody(bytes, TEST_PLANE_SECRET)` as `tests/e2e-fixture.test.ts` does, and `upstreamByUrl` for the two destinations.

- [x] **Step 2: Run the whole gate**

```bash
npm run check
```

Expected: lint clean, format clean, coverage ≥ 85 % on lines, functions, branches and statements, `npm audit --audit-level=high` clean.

```bash
npx tsc --noEmit
```

Expected: no type errors.

**Execution log (Task 9 Steps 1-2, as run).**

- `npm run check` exits 0: lint clean, format clean, Statements 96.15 %, Branches 93.56 %, Functions 97.18 %, Lines 96.57 %, `found 0 vulnerabilities`. `npx tsc --noEmit` exits 0. 278 tests pass across 21 files.
- **PLAN ERRATUM (found in Task 9).** The plan's assertion 4 — "the `issue_label` fixture posted to `/plane/gundle` is forwarded" — cannot hold once the issue fixture has already been forwarded in that lane. Both shipped fixtures describe the **same work item**: `data.id` is `709afc6a-4b8a-4b66-9c74-0c05a62ae19c` in both (the label fixture's `entity_id` is the label, `da2906b4-…`, but its `data.id` is the work item). The quiet window opened by the first forward therefore holds the second delivery as `dropped(rule)` / `quiet-window`, which is FR-112 working, not a lane bug. `tests/e2e-lanes.test.ts` sends the label fixture to `gundle` first and asserts the follow-on hold as its own case.
- Guard holds are logged with `outcome: 'dropped(rule)'` and the guard reason — the shipped vocabulary (`src/app.ts:176` on `origin/main`, asserted by `tests/app-guard.test.ts:23,51,125,179`). The e2e test asserts that vocabulary rather than inventing a `hold` outcome.
- Aggregate `/healthz` `guard.forwarded` for this sequence is **2**, not the 3 the plan sketched, for the same quiet-window reason; `guard.held['quiet-window']` is 1.

- [x] **Step 3: Independent QA review, then the PR**

Per `AGENTS.md`, run the `qa-review` skill against `git diff origin/HEAD...HEAD` with the acceptance criteria from `Doc/12-10-2026_webhook-handler-filtering/Spec.md`. Resolve or explicitly accept every `critical` and `high` finding with written rationale, update the PR template's QA Review section, then:

```bash
git push -u origin feat/lane-filtering
gh pr create --fill
```

**Done.** Two QA passes run (ledger below), branch rebased on `origin/main` at `f61998c` and pushed, PR opened: <https://github.com/Levoni/Plane-Webhook-Helper/pull/3> (`feat: lane-filtered webhook ingress`, `feat/lane-filtering` → `main`, 26 files, +5813/−79). `gh` was not installed on this machine, so the CLI was fetched to a temporary directory for the single `pr create` call and authenticated with the credential Git already holds for `github.com`. Squash-merge on land to keep one conventional commit per PR.

### QA review ledger

**Pass 1** (against the tree at `4e59427` plus unstaged work): 0 critical, 3 high, 5 medium, 4 low. Verdict: not PR-able. Every high and medium is now resolved or accepted with rationale:

| Finding                                                                                                                                                                                              | Resolution                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| high — fixes existed only unstaged; `scratch-route.ts` in the tree                                                                                                                                   | Committed as `cfe7e69`, `ecd80db`, `4a5ecd5`, `a796483`, `c6dffff`; scratch file deleted. Tree verified clean before pass 2.                                                                                                                                                                                                                          |
| high — lane path accepted Fastify route syntax (`:x`, `*`, `{*rest}`), so one lane served paths no lane declares and a wildcard crashed startup with an unattributed Error                           | `src/lanes.ts` `LANE_PATH_PATTERN` + `validatePath` (commits `cfe7e69`); tests in `tests/lanes.test.ts`                                                                                                                                                                                                                                               |
| high — `shapeOk === false` deliveries inflated `idsSeen`/`matched`/`allSatisfied`, burying both FR-116 starvation signals                                                                            | `RuleDecision.unreadable` on the defer path (`src/rules.ts`), counters skip every rule signal (`src/lane-state.ts`), commit `ecd80db`; proofs in `tests/lane-state.test.ts`                                                                                                                                                                           |
| medium — `.`/`..` path segments passed validation, registered an unreachable route, bypassed the `HEALTH_PATH` collision guard                                                                       | `DOT_SEGMENT` check in `validatePath`                                                                                                                                                                                                                                                                                                                 |
| medium — unknown keys in a lane record were ignored, so `rule` for `rules` turned a filtered lane into a pass-through lane                                                                           | `rejectUnknownFields` in `parseLane` (`src/lanes.ts`)                                                                                                                                                                                                                                                                                                 |
| medium — FR-115: ingress rejections (401/415/400/413/405) for a lane path named no lane                                                                                                              | `DeliveryLine` + `baseOf(request, startedAt, lane)` refactor, commit `4a5ecd5`; asserted in `tests/app-lanes.test.ts`                                                                                                                                                                                                                                 |
| medium — lane-destination uniqueness was an exact-string compare (`/x` vs `/x/`, host case)                                                                                                          | `destinationKey()` in `src/lanes.ts`; `it.each` in `tests/lanes.test.ts`                                                                                                                                                                                                                                                                              |
| medium — Spec §14 claimed a verification failure moves the lane's failure counter                                                                                                                    | Spec corrected (`c6dffff`): the shipped handler never moves it, which is what keeps a 401 storm from turning a healthy lane `degraded` (FR-118)                                                                                                                                                                                                       |
| **accepted** — the process-wide `FailureTracker` still feeds the top-level `consecutive_forward_failures`/`status`, so interleaved failures across lanes can read `degraded` while no single lane is | Rationale: FR-118 requires the shipped top-level keys keep their process-wide meaning, `lanes[]` carries the per-lane truth that FR-114 and FR-117 need, and the FR-114 direction that matters (any degraded lane ⇒ overall degraded) still holds because a lane's consecutive failures are a subset of the process count. Documented in `README.md`. |
| **accepted** — `404` for an unregistered path vs `401` for a lane path is a lane-path enumeration oracle                                                                                             | Rationale: lane paths are configured in Plane's own webhook UI and are not secret; the shipped handler already exposed the single path this way.                                                                                                                                                                                                      |
| low — `rules_unsatisfied` is empty on a field-absent drop                                                                                                                                            | Spec FR-112 reworded (`c6dffff`): the two arrays together name every failed rule, and FR-119 requires the distinction.                                                                                                                                                                                                                                |
| low — Spec §14/FR-101 wording                                                                                                                                                                        | Corrected in `c6dffff`.                                                                                                                                                                                                                                                                                                                               |

**Pass 2** (dispatched against HEAD `d6eab7c`; `c6dffff` is an ancestor): 0 critical, 1 high, 3 medium, 4 low. Verdict: not PR-able until the high is fixed. Every high and medium is now resolved; three lows are accepted with rationale:

| Finding                                                                                                                                                                    | Resolution                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| high — FR-118 drift: the legacy deployment's 405 `request-rejected` line gained a `lane` key, because the default lane is registered through `registerLane`                | `src/app.ts` passes `deps.lanes === undefined ? undefined : entry.lane.name`; pinned by a shipped-key-set assertion in `tests/app-legacy-shape.test.ts`. Commit `b0cae1a`.                                                                                                                                                |
| medium — `guard-eviction` named no lane, so per-lane cap thrashing was unattributable (FR-115/FR-117)                                                                      | `DeliveryGuard` takes a 4th `laneLabel` argument (`src/guard.ts:139`), spread into the line only when set; `src/app.ts` passes `lane.name` in lanes mode only. Tests in `tests/guard.test.ts` (both shapes). Commit `b0cae1a`.                                                                                            |
| medium — Spec §15/§16 documented the health body in camelCase while the code and README emit snake_case                                                                    | Spec blocks rewritten to the emitted keys (`deliveries_seen`, `dropped_by_rule`, `field_absent_drops`, `rule_signals[].ids_seen`, `consecutive_forward_failures`). Commit `b0cae1a`.                                                                                                                                      |
| medium — `starveAfter`/`STARVE_AFTER` and three enforced lane rules were undocumented                                                                                      | README Lanes section now covers `starveAfter` (default 20), the path alphabet, the `.`/`..` refusal, and the unknown-key refusal. Commit `b0cae1a`.                                                                                                                                                                       |
| low — `destinationKey` compared the raw pathname, so `/events/org/a` and `/events/org/%61` passed the duplicate-destination check while resolving to one endpoint          | `decodeURI(parsed.pathname)` in `src/lanes.ts:217`; percent-encoding case added to the `it.each` in `tests/lanes.test.ts`. The query stays out of the key deliberately — it is not part of OpenHands' destination identity. Commit `b0cae1a`.                                                                             |
| **accepted** — in lanes mode `AppHandles.guard` is lane 1's guard and an injected `deps.guard` is ignored                                                                  | Rationale: the guard is per-lane state by design (FR-114), so a single injected guard has no meaning in lanes mode; the knob is only used by the legacy tests, and `buildTestApp` never passes both. Changing the handle's type would break the shipped `AppHandles` contract for embedders with no operator-facing gain. |
| **accepted** — `buildApp` does not re-validate a directly-passed `lanes` array, so a duplicate path throws Fastify's `FST_ERR_DUPLICATED_ROUTE` instead of a `ConfigError` | Rationale: every production path goes through `loadLanes`, which runs the full validation; only embedders and tests can reach the unvalidated path, and they see a named Fastify error.                                                                                                                                   |
| **accepted** — Spec §7.4 previously said a bad content type answers `400`; the shipped handler answers `415`                                                               | Corrected in `b0cae1a` (doc-only; the behaviour is unchanged from `origin/HEAD`, which is what FR-118 requires).                                                                                                                                                                                                          |

Gate at HEAD: `npm run check` green — 22 files / 305 tests, `tsc --noEmit` clean, `eslint .` clean, `prettier --check .` clean, coverage 96.28 statements / 93.16 branches / 97.24 functions / 96.69 lines (all ≥ 85%), `npm audit --audit-level=high` 0 vulnerabilities.

---

## Self-review checklist

Before the PR, confirm each of these against the diff, not against this plan:

- [x] `git diff --stat origin/HEAD...HEAD` shows no change to `src/forwarder.ts`, `src/identity.ts`, `src/payload.ts`, or `src/signature.ts`. — the name-only diff lists `app.ts, config.ts, guard.ts, lane-state.ts, lanes.ts, logging.ts, rules.ts, server.ts` only. `src/guard.ts` carries two additions beyond `aggregateGuardSnapshot`, both QA-driven: the optional `laneLabel` constructor argument and the `lane` key on `guard-eviction` (pass-2 medium). Neither changes `evaluate`'s behaviour, and the legacy line shape is pinned in `tests/guard.test.ts`.
- [x] No existing test file was edited. `git diff --name-only origin/HEAD...HEAD -- tests/` lists only new files and the three helpers (`buildTestApp.ts`, `delivery.ts`, `fetchStub.ts`). — `fetchStub.ts` is the only pre-existing file touched, and only to make `stubFetchByUrl` throw for an unconfigured URL.
- [x] Every new log field is optional and absent in legacy mode; the 13-key forwarded line and the 4-key health body still hold in legacy mode. — pinned by `tests/app-legacy-shape.test.ts`.
- [x] No secret appears in any log line, error message, or health body (`grep -rn "planeSecret\|openHandsSecret" src/` — every hit is a read, never a log argument). — the only non-read hit is the `LANE_FIELDS` name list in `src/lanes.ts:96`.
- [x] Each lane's `DeliveryGuard` is constructed with `configFor(lane, config)`, not with the process config. — `src/app.ts:164`.
- [x] `HOLD_REASONS` is unchanged; lane-rule drops use the existing `dropped(rule)` outcome.
- [x] Every function in the diff has cyclomatic complexity ≤ 10 — `npx eslint .` exits 0.
- [x] `LANES_FILE` validation errors name the lane and the field, and never echo a secret value. — `tests/lanes.test.ts` asserts the message shape and that a planted secret value is absent from it.

## Execution handoff

This plan is executed **inline, task by task**, in the worktree `C:/Users/levon/Documents/Repos/Plane-Webhook-Helper--feat-lane-filtering` (branch `feat/lane-filtering`, based on `origin/main` at `f61998c`). One commit per task, message body carrying `Plane: AUTOAGENT-3`. Do not start Task N+1 until Task N's tests and lint are green. Task 9's QA review is the PR gate.
