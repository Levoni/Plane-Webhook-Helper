# Webhook Handler Deduplication & Agent-Activity Suppression — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the Plane → OpenHands webhook handler three memories (seen events, per-ticket quiet windows, suppressed accounts) so one ticket change starts exactly one automation run, and hold back every delivery whose envelope, event, actor, or ticket cannot be identified.

**Architecture:** The shipped pipeline (receive → verify → **decide** → forward → log) keeps its shape. The inert decision step (`src/decision.ts`) is replaced by one stateful, synchronous component, `DeliveryGuard` (`src/guard.ts`), which owns both in-process maps, the fixed rule order, the counters, and the reserve/commit/retract step around the forward. A pure extractor (`src/identity.ts`) turns a payload into `(event_id, actor_id, ticket_id, shapeOk)`; the guard is the only reader of the new settings and the only writer of guard state. Verification (`src/signature.ts`) and forwarding (`src/forwarder.ts`) are not touched.

**Tech Stack:** Node 22, TypeScript 5.7 (`strict`, `noUncheckedIndexedAccess`, `NodeNext` ESM — every relative import needs the `.js` suffix), Fastify 5, Vitest 5 (coverage thresholds 85% lines/functions/branches/statements), ESLint 9 with `complexity: 10`, Prettier.

**Spec:** `Doc/12-9-2026_webhook-handler-deduplication/Spec.md` (FR-101…FR-126, AC-101…AC-131). Every task below names the FRs and ACs it serves. The breaking changes to shipped criteria are already confirmed by the developer (Spec §17) — the tasks that amend shipped tests cite the exact test names.

---

## File Structure

| File                                                                                      | Responsibility                                                                                                          | Action                                                                 |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `src/config.ts`                                                                           | Parse + validate the four new guard settings; fail fast at startup                                                      | Modify (`HandlerConfig`, `SafeConfig`, `loadConfig`, `describeConfig`) |
| `src/identity.ts`                                                                         | Pure payload → `{shapeOk, eventId, actorId, ticketId, isCreate}`. No state, no I/O                                      | Create                                                                 |
| `src/guard.ts`                                                                            | Guard state (seen events, ticket windows), the fixed rule order, reserve/commit/retract, entry cap + eviction, counters | Create                                                                 |
| `src/logging.ts`                                                                          | Delivery record gains `window_expires_at`, `trigger_event_id`                                                           | Modify (`DeliveryRecord`)                                              |
| `src/app.ts`                                                                              | Call the guard after parse, commit/retract around the forward, expose guard counters on health                          | Modify (`AppDeps`, `buildApp`, `acceptAndForward`)                     |
| `src/decision.ts`                                                                         | The inert seam — superseded by `src/guard.ts`                                                                           | **Delete** (Spec §17, confirmed)                                       |
| `tests/decision.test.ts`                                                                  | Pins the old pure-seam contract                                                                                         | **Delete** (Spec §17, confirmed)                                       |
| `tests/helpers/testConfig.ts`                                                             | Guard defaults + the two real account ids                                                                               | Modify                                                                 |
| `tests/helpers/buildTestApp.ts`                                                           | Accept `guard` and `now` (fake clock)                                                                                   | Modify                                                                 |
| `tests/helpers/clock.ts`                                                                  | Fake clock — no sleeps in timing tests                                                                                  | Create                                                                 |
| `tests/helpers/delivery.ts`                                                               | Build + sign a v2 delivery from overrides                                                                               | Create                                                                 |
| `tests/fixtures/plane-v2-label-delivery.json`                                             | A captured `entity_type: "issue_label"` v2 delivery (AC-125)                                                            | Create                                                                 |
| `tests/identity.test.ts`                                                                  | Identity extraction table (FR-107/108/109/122)                                                                          | Create                                                                 |
| `tests/guard.test.ts`                                                                     | Rule order, dedup, windows, cap/eviction, counters, clock skew                                                          | Create                                                                 |
| `tests/app-guard.test.ts`                                                                 | End-to-end acceptance: AC-101…AC-113, AC-119…AC-131                                                                     | Create                                                                 |
| `tests/config.test.ts`                                                                    | Guard settings validation (AC-117)                                                                                      | Modify (append)                                                        |
| `tests/logging.test.ts`                                                                   | New record fields (AC-111)                                                                                              | Modify (append)                                                        |
| `tests/app-outcomes.test.ts`                                                              | Health body + `event_id` handling + seam change                                                                         | Modify (Spec §17)                                                      |
| `tests/app-ingress.test.ts`                                                               | Raw-body test payload must be a valid v2 envelope                                                                       | Modify (Spec §17)                                                      |
| `tests/qa-hardening.test.ts`                                                              | Seam rename only; assertions unchanged                                                                                  | Modify (Spec §17)                                                      |
| `README.md`, `compose/plane-webhook-handler.yml`                                          | Document the four settings                                                                                              | Modify                                                                 |
| `Doc/12-8-2026_plane-openhands-webhook-handler/Spec.md`, `Doc/plane-webhook-ingestion.md` | Carve-outs the new state creates (AGENTS.md: update docs that reference changed behavior)                               | Modify                                                                 |

**Design decisions locked here, so no task has to improvise:**

- The seam option in `AppDeps` is renamed `decideFn` → `guard` (Spec §17: signature change, purity dropped).
- `GuardDecision` carries `commit` / `retract` closures, so `src/app.ts` never touches guard internals (FR-102, FR-105).
- `evaluate()` is synchronous. In a single-threaded process that is what makes FR-112's atomicity true — there is no await between the check and the write.
- The seen-entry is inserted at the decision instant with disposition `reserved`, flipped to `forwarded` by `commit()`, deleted by `retract()`.
- Held-back deliveries insert the seen entry immediately with disposition `held:<reason>` (Spec §7 steps 3–7).
- The shipped `payload-warning` line (`payloadWarnings()` in `src/app.ts`) stays: it is a warn line, not a delivery line, so "exactly one log line per held-back delivery" (AC-111) still holds.
- `deliveryIds()` keeps reading `entity_id` for the log record; the guard reads `data.id` separately (Spec §8).

---

## Task 0: Worktree and branch

Per `AGENTS.md`: feature branch off the default branch, in a Git worktree.

- [x] **Step 1: Create the worktree**

```bash
cd /c/Users/levon/Documents/Repos/Plane-Webhook-Helper
git fetch origin
git worktree add ../Plane-Webhook-Helper--feat-webhook-dedup -b feat/webhook-dedup origin/main
cd ../Plane-Webhook-Helper--feat-webhook-dedup
npm ci
```

Expected: `HEAD is now at 3c1aeb3 feat: add a Plane → OpenHands webhook handler (#1)` and a clean `npm ci` (no new dependencies are added by this plan).

- [x] **Step 2: Commit the spec and intent, which are currently untracked**

```bash
git add Doc/12-9-2026_webhook-handler-deduplication
git commit -m "docs: add deduplication spec, intent, and plan for AUTOAGENT-4" -m "Plane: AUTOAGENT-4"
```

- [x] **Step 3: Baseline the checks so later failures are yours**

```bash
npm run coverage
```

Expected: all shipped tests pass, coverage ≥ 85 on lines/functions/branches/statements. If this fails, stop and fix the baseline before continuing.

---

## Task 1: Guard settings (`src/config.ts`)

Serves FR-119, FR-106, FR-117, AC-117, Spec §16.

**Files:**

- Modify: `src/config.ts` (`HandlerConfig` at `:4-18`, `SafeConfig` at `:20-33`, `loadConfig` at `:120-137`, `describeConfig` at `:139-158`)
- Modify: `tests/config.test.ts` (append a new `describe`)
- Modify: `tests/helpers/testConfig.ts`

- [x] **Step 1: Write the failing tests**

Append to `tests/config.test.ts`:

```ts
describe('AC-117: guard settings are validated at startup', () => {
  const base = {
    PORT: '8080',
    OPENHANDS_URL: 'http://openhands.internal/api/automation/v1/events/org/plane-selfhosted',
    PLANE_WEBHOOK_SECRET: 'plane-secret',
    OPENHANDS_WEBHOOK_SECRET: 'openhands-secret',
  }

  it('accepts the documented defaults', () => {
    expect(loadConfig({ ...base })).toMatchObject({
      quietWindowMs: 60_000,
      dedupTtlMs: 86_400_000,
      guardMaxEntries: 10_000,
      suppressedAccountIds: ['1658d4fd-883a-48d0-9772-2130945bc2c2'],
    })
  })

  it('rejects QUIET_WINDOW_MS outside 1000-600000', () => {
    expect(() => loadConfig({ ...base, QUIET_WINDOW_MS: '999' })).toThrow(
      'Invalid setting: QUIET_WINDOW_MS must be between 1000 and 600000',
    )
    expect(() => loadConfig({ ...base, QUIET_WINDOW_MS: '600001' })).toThrow(
      'Invalid setting: QUIET_WINDOW_MS must be between 1000 and 600000',
    )
  })

  it('rejects DEDUP_TTL_MS outside 60000-604800000', () => {
    expect(() => loadConfig({ ...base, DEDUP_TTL_MS: '59999' })).toThrow(
      'Invalid setting: DEDUP_TTL_MS must be between 60000 and 604800000',
    )
    expect(() => loadConfig({ ...base, DEDUP_TTL_MS: '604800001' })).toThrow(
      'Invalid setting: DEDUP_TTL_MS must be between 60000 and 604800000',
    )
  })

  it('rejects DEDUP_TTL_MS shorter than QUIET_WINDOW_MS', () => {
    expect(() => loadConfig({ ...base, QUIET_WINDOW_MS: '120000', DEDUP_TTL_MS: '60000' })).toThrow(
      'Invalid setting: DEDUP_TTL_MS must be at least QUIET_WINDOW_MS',
    )
  })

  it('rejects GUARD_MAX_ENTRIES outside 1-100000', () => {
    expect(() => loadConfig({ ...base, GUARD_MAX_ENTRIES: '0' })).toThrow(
      'Invalid setting: GUARD_MAX_ENTRIES must be between 1 and 100000',
    )
    expect(() => loadConfig({ ...base, GUARD_MAX_ENTRIES: '100001' })).toThrow(
      'Invalid setting: GUARD_MAX_ENTRIES must be between 1 and 100000',
    )
  })

  it('rejects a SUPPRESSED_ACCOUNT_IDS entry that is not a UUID', () => {
    expect(() => loadConfig({ ...base, SUPPRESSED_ACCOUNT_IDS: 'levon-agent' })).toThrow(
      'Invalid setting: SUPPRESSED_ACCOUNT_IDS must be a comma-separated list of UUIDs',
    )
  })

  it('trims, drops empty entries, and de-duplicates SUPPRESSED_ACCOUNT_IDS', () => {
    const config = loadConfig({
      ...base,
      SUPPRESSED_ACCOUNT_IDS:
        ' 1658d4fd-883a-48d0-9772-2130945bc2c2 ,, 5718884f-b306-4c73-9799-9b4732abdeb7 , 1658d4fd-883a-48d0-9772-2130945bc2c2 ',
    })
    expect(config.suppressedAccountIds).toEqual([
      '1658d4fd-883a-48d0-9772-2130945bc2c2',
      '5718884f-b306-4c73-9799-9b4732abdeb7',
    ])
  })

  it('an explicitly empty SUPPRESSED_ACCOUNT_IDS means no suppression', () => {
    expect(loadConfig({ ...base, SUPPRESSED_ACCOUNT_IDS: '' }).suppressedAccountIds).toEqual([])
  })

  it('names the guard settings in the secret-free summary', () => {
    const summary = describeConfig(loadConfig({ ...base }))
    expect(summary).toMatchObject({
      quietWindowMs: 60_000,
      dedupTtlMs: 86_400_000,
      guardMaxEntries: 10_000,
      suppressedAccountIds: ['1658d4fd-883a-48d0-9772-2130945bc2c2'],
    })
  })
})
```

If `tests/config.test.ts` does not already import `describeConfig`, add it to the existing import from `../src/config.js`.

- [x] **Step 2: Run them to verify they fail**

```bash
npx vitest run tests/config.test.ts
```

Expected: FAIL with `quietWindowMs` undefined / `loadConfig` not throwing.

- [x] **Step 3: Implement**

In `src/config.ts`, add to `HandlerConfig` after `userAgent: string`:

```ts
  quietWindowMs: number
  dedupTtlMs: number
  guardMaxEntries: number
  suppressedAccountIds: string[]
```

Add the same four to `SafeConfig` after `userAgent: string`.

Add the helpers below `boundedInt`:

```ts
/**
 * FR-119 / Spec §16: the bounds are part of correctness. A quiet window longer
 * than 10 minutes can outlast a run and silence a ticket; a dedup window shorter
 * than the quiet window would let a redelivery re-open a window that is still
 * open.
 */
function rangedInt(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const value = optionalInt(env, name, fallback)
  if (value < minimum || value > maximum) {
    throw new ConfigError(`Invalid setting: ${name} must be between ${minimum} and ${maximum}`)
  }
  return value
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * FR-106: the suppressed set is a list of Plane user ids. An unset value uses the
 * default (the automation account); an explicitly empty value means no
 * suppression, which is a supported operator choice, not a mistake.
 */
function accountIds(env: NodeJS.ProcessEnv, name: string, fallback: string): string[] {
  const raw = env[name] ?? fallback
  const ids = [
    ...new Set(
      raw
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  ]
  for (const id of ids) {
    if (!UUID.test(id)) {
      throw new ConfigError(`Invalid setting: ${name} must be a comma-separated list of UUIDs`)
    }
  }
  return ids
}
```

Add above `loadConfig`:

```ts
export const DEFAULT_SUPPRESSED_ACCOUNT_IDS = '1658d4fd-883a-48d0-9772-2130945bc2c2'
```

Rewrite `loadConfig` to build the object first, then cross-check the pair:

```ts
export function loadConfig(env: NodeJS.ProcessEnv): HandlerConfig {
  const config: HandlerConfig = {
    port: positiveInt(required(env, 'PORT'), 'PORT'),
    host: env.HOST ?? '0.0.0.0',
    webhookPath: path(env, 'WEBHOOK_PATH', '/plane'),
    healthPath: path(env, 'HEALTH_PATH', '/healthz'),
    openHandsUrl: absoluteUrl(env, 'OPENHANDS_URL'),
    planeSecret: required(env, 'PLANE_WEBHOOK_SECRET'),
    openHandsSecret: required(env, 'OPENHANDS_WEBHOOK_SECRET'),
    forwardTimeoutMs: boundedInt(env, 'FORWARD_TIMEOUT_MS', 5000, 30_000),
    maxBodyBytes: boundedInt(env, 'MAX_BODY_BYTES', 1048576, 5_242_880),
    failureThreshold: optionalInt(env, 'FAILURE_THRESHOLD', 3),
    logLevel: logLevel(env),
    logBodies: boolean(env, 'LOG_BODIES', false),
    userAgent: env.USER_AGENT ?? 'plane-webhook-handler',
    quietWindowMs: rangedInt(env, 'QUIET_WINDOW_MS', 60_000, 1_000, 600_000),
    dedupTtlMs: rangedInt(env, 'DEDUP_TTL_MS', 86_400_000, 60_000, 604_800_000),
    guardMaxEntries: rangedInt(env, 'GUARD_MAX_ENTRIES', 10_000, 1, 100_000),
    suppressedAccountIds: accountIds(env, 'SUPPRESSED_ACCOUNT_IDS', DEFAULT_SUPPRESSED_ACCOUNT_IDS),
  }
  if (config.dedupTtlMs < config.quietWindowMs) {
    throw new ConfigError('Invalid setting: DEDUP_TTL_MS must be at least QUIET_WINDOW_MS')
  }
  return config
}
```

Add the four fields to the object returned by `describeConfig`, next to `userAgent`.

- [x] **Step 4: Give the test config the new fields**

In `tests/helpers/testConfig.ts`, add the exports and fields:

```ts
export const TEST_AGENT_ID = '1658d4fd-883a-48d0-9772-2130945bc2c2'
export const TEST_HUMAN_ID = '5718884f-b306-4c73-9799-9b4732abdeb7'
```

```ts
    userAgent: 'plane-webhook-handler-test',
    quietWindowMs: 60_000,
    dedupTtlMs: 86_400_000,
    guardMaxEntries: 10_000,
    suppressedAccountIds: [TEST_AGENT_ID],
    ...overrides,
```

- [x] **Step 5: Run to verify they pass**

```bash
npx vitest run tests/config.test.ts tests/qa-hardening.test.ts
```

Expected: PASS (the shipped config tests in `qa-hardening.test.ts` use `toMatchObject`, so the new fields do not break them).

- [x] **Step 6: Commit**

```bash
git add src/config.ts tests/config.test.ts tests/helpers/testConfig.ts
git commit -m "feat: add guard settings for quiet window, dedup ttl, entry cap, and suppressed accounts" -m "Plane: AUTOAGENT-4"
```

---

## Task 2: Identity extraction (`src/identity.ts`)

Serves FR-107, FR-108, FR-109, FR-122, FR-124, AC-108, AC-109, AC-130 (the `created_by_id` fallback rule), Spec §7 "Identity extraction".

**Files:**

- Create: `src/identity.ts`
- Create: `tests/identity.test.ts`

- [x] **Step 1: Write the failing test**

Create `tests/identity.test.ts`:

```ts
import { describe, expect, it } from 'vitest'

import { extractIdentity } from '../src/identity.js'

const TICKET = '709afc6a-4b8a-4b66-9c74-0c05a62ae19c'
const HUMAN = '5718884f-b306-4c73-9799-9b4732abdeb7'

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 'v2',
    event_id: 'e1',
    entity_id: TICKET,
    entity_type: 'issue',
    event: 'workitem.updated',
    data: { id: TICKET, updated_by_id: HUMAN, created_by_id: HUMAN },
    ...overrides,
  }
}

describe('FR-122: only the v2 work-item envelope is identifiable', () => {
  it('accepts both configured scopes', () => {
    for (const event of ['workitem.updated', 'workitem.created']) {
      expect(extractIdentity(payload({ event })).shapeOk).toBe(true)
    }
  })

  it('accepts both entity types', () => {
    for (const entity_type of ['issue', 'issue_label']) {
      expect(extractIdentity(payload({ entity_type })).shapeOk).toBe(true)
    }
  })

  it('rejects the Shape B envelope', () => {
    const shapeB = { event: 'issue', action: 'updated', data: { id: TICKET } }
    expect(extractIdentity(shapeB)).toEqual({
      shapeOk: false,
      eventId: null,
      actorId: null,
      ticketId: null,
      isCreate: false,
    })
  })

  it('rejects an entity_type outside the supported set', () => {
    expect(extractIdentity(payload({ entity_type: 'issue_comment' })).shapeOk).toBe(false)
  })

  it('rejects a missing or non-object data', () => {
    expect(extractIdentity(payload({ data: undefined })).shapeOk).toBe(false)
    expect(extractIdentity(payload({ data: 'nope' })).shapeOk).toBe(false)
    expect(extractIdentity(payload({ data: [] })).shapeOk).toBe(false)
  })
})

describe('FR-123 / FR-124: event identity', () => {
  it('trims the event_id', () => {
    expect(extractIdentity(payload({ event_id: '  e1  ' })).eventId).toBe('e1')
  })

  it('treats absent, null, non-string, empty, whitespace-only, and over-long as unusable', () => {
    for (const value of [undefined, null, 42, '', '   ', 'x'.repeat(256)]) {
      expect(extractIdentity(payload({ event_id: value })).eventId).toBeNull()
    }
  })

  it('accepts exactly 255 characters', () => {
    expect(extractIdentity(payload({ event_id: 'x'.repeat(255) })).eventId).toBe('x'.repeat(255))
  })
})

describe('FR-107 / FR-108: acting account', () => {
  it('reads updated_by_id for an update', () => {
    expect(extractIdentity(payload()).actorId).toBe(HUMAN)
  })

  it('falls back to created_by_id only for workitem.created', () => {
    const created = payload({
      event: 'workitem.created',
      data: { id: TICKET, created_by_id: HUMAN },
    })
    expect(extractIdentity(created).actorId).toBe(HUMAN)
    const updated = payload({ data: { id: TICKET, created_by_id: HUMAN } })
    expect(extractIdentity(updated).actorId).toBeNull()
  })

  it('treats null, number, empty, and whitespace-only as unusable', () => {
    for (const value of [null, 42, '', '  ']) {
      const data = { id: TICKET, updated_by_id: value, created_by_id: HUMAN }
      expect(extractIdentity(payload({ data })).actorId).toBeNull()
    }
  })
})

describe('FR-109 / FR-124: ticket identity is data.id, never entity_id', () => {
  it('reads data.id on an issue_label delivery, where entity_id is the label', () => {
    const identity = extractIdentity(
      payload({
        entity_type: 'issue_label',
        entity_id: 'label-1',
        data: { id: TICKET, updated_by_id: HUMAN },
      }),
    )
    expect(identity.ticketId).toBe(TICKET)
  })

  it('treats absent, null, number, empty, and whitespace-only as unusable', () => {
    for (const value of [undefined, null, 42, '', '  ']) {
      expect(
        extractIdentity(payload({ data: { updated_by_id: HUMAN, id: value } })).ticketId,
      ).toBeNull()
    }
  })
})
```

- [x] **Step 2: Run to verify it fails**

```bash
npx vitest run tests/identity.test.ts
```

Expected: FAIL — `Cannot find module '../src/identity.js'`.

- [x] **Step 3: Implement**

Create `src/identity.ts`:

```ts
import { MAX_EVENT_ID_LENGTH } from './payload.js'
import type { JsonObject } from './payload.js'

/**
 * The v2 envelope of the two scopes the live subscription carries
 * (`workitem.updated`, `workitem.created`) and the two entity types Plane emits
 * for ticket activity. Anything else is not identifiable, so the guard holds it
 * back instead of guessing (FR-122, Doc/plane-webhook-ingestion.md §2).
 */
export const SUPPORTED_EVENTS = ['workitem.updated', 'workitem.created'] as const
export const SUPPORTED_ENTITY_TYPES = ['issue', 'issue_label'] as const

export interface DeliveryIdentity {
  /** False → not a v2 work-item envelope: nothing in it can be trusted (FR-122). */
  shapeOk: boolean
  eventId: string | null
  actorId: string | null
  /** `data.id`, never `entity_id`: on `issue_label` deliveries `entity_id` is the label (FR-109). */
  ticketId: string | null
  isCreate: boolean
}

const NO_IDENTITY: DeliveryIdentity = {
  shapeOk: false,
  eventId: null,
  actorId: null,
  ticketId: null,
  isCreate: false,
}

export function extractIdentity(payload: JsonObject): DeliveryIdentity {
  const event = asTrimmedString(payload.event)
  const isCreate = event === 'workitem.created'
  const isUpdate = event === 'workitem.updated'
  const entityType = asTrimmedString(payload.entity_type)
  const data = asObject(payload.data)
  if (!isCreate && !isUpdate) return NO_IDENTITY
  if (entityType !== 'issue' && entityType !== 'issue_label') return NO_IDENTITY
  if (data === null) return NO_IDENTITY
  return {
    shapeOk: true,
    eventId: asEventId(payload.event_id),
    // FR-107: the creator is only the actor of a `created` event. Attributing an
    // update to the creator would let a human edit of an agent-created ticket be
    // suppressed as agent activity.
    actorId: isCreate
      ? (asTrimmedString(data.updated_by_id) ?? asTrimmedString(data.created_by_id))
      : asTrimmedString(data.updated_by_id),
    ticketId: asTrimmedString(data.id),
    isCreate,
  }
}

function asEventId(value: unknown): string | null {
  const id = asTrimmedString(value)
  if (id === null || id.length > MAX_EVENT_ID_LENGTH) return null
  return id
}

function asTrimmedString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

function asObject(value: unknown): JsonObject | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  return value as JsonObject
}
```

- [x] **Step 4: Run to verify it passes**

```bash
npx vitest run tests/identity.test.ts
```

Expected: PASS, 17 tests.

- [x] **Step 5: Commit**

```bash
git add src/identity.ts tests/identity.test.ts
git commit -m "feat: extract event, actor, and ticket identity from the v2 envelope" -m "Plane: AUTOAGENT-4"
```

---

## Task 3: `DeliveryGuard` — the seven-step rule order (`src/guard.ts`)

Serves FR-111, FR-114 (vocabulary), FR-101, FR-102(a), FR-106, FR-108, FR-109, FR-122, FR-123, FR-124, FR-125 (seen side), AC-101, AC-105, AC-108, AC-109, AC-122, AC-123, AC-124, AC-127, AC-131.

**Files:**

- Create: `src/guard.ts`
- Create: `tests/helpers/clock.ts`
- Create: `tests/helpers/v2payload.ts`
- Create: `tests/guard.test.ts`

- [x] **Step 1: Test helpers**

Create `tests/helpers/clock.ts`:

```ts
/**
 * Spec §17: timing rules are tested with a fake clock, never with sleeps.
 */
export interface FakeClock {
  now: () => Date
  nowMs: () => number
  advance: (deltaMs: number) => void
  set: (valueMs: number) => void
}

export function fakeClock(startMs = 1_700_000_000_000): FakeClock {
  let ms = startMs
  return {
    now: () => new Date(ms),
    nowMs: () => ms,
    advance: (deltaMs: number) => {
      ms += deltaMs
    },
    set: (valueMs: number) => {
      ms = valueMs
    },
  }
}
```

Create `tests/helpers/v2payload.ts`:

```ts
import { TEST_HUMAN_ID } from './testConfig.js'

export const TICKET_A = '709afc6a-4b8a-4b66-9c74-0c05a62ae19c'
export const TICKET_B = 'b21e0a3d-9f4c-4f0a-9d17-6f0c81ac3f22'
export const LABEL_A = 'da2906b4-2183-48eb-b0d3-d445673f9940'
export const PROJECT_A = '36563f2b-b8d0-40dd-9511-ad776f387342'

export interface V2Options {
  event_id?: string | null
  event?: string
  entity_type?: string
  entity_id?: string
  /** `null` models an unusable actor: the key is left off entirely. */
  actor?: string | null
  created_by?: string | null
  ticket?: string | null
}

/**
 * A v2 work-item delivery. `entity_id` defaults to the ticket because that is what
 * an `issue` delivery looks like; pass `LABEL_A` with `entity_type: 'issue_label'`
 * to model a label change, where the two ids differ (FR-124).
 */
export function v2(options: V2Options): Record<string, unknown> {
  const ticket = options.ticket === undefined ? TICKET_A : options.ticket
  const data: Record<string, unknown> = {
    project_id: PROJECT_A,
    name: 'Wire the webhook handler',
    label_ids: [LABEL_A],
  }
  if (ticket !== null) data.id = ticket
  if (options.actor !== null) data.updated_by_id = options.actor ?? TEST_HUMAN_ID
  if (options.created_by !== null) data.created_by_id = options.created_by ?? TEST_HUMAN_ID
  const payload: Record<string, unknown> = {
    version: 'v2',
    delivery_id: 'd1',
    entity_id: options.entity_id ?? ticket,
    entity_type: options.entity_type ?? 'issue',
    event: options.event ?? 'workitem.updated',
    previous_attributes: { name: 'Wire the webhook handler' },
    data,
  }
  if (options.event_id !== null) {
    payload.event_id = options.event_id === undefined ? 'e1' : options.event_id
  }
  return payload
}
```

A number for an id is modelled by casting in the test (`v2({ actor: 42 as never })`), which keeps the helper's types honest.

- [x] **Step 2: Write the failing tests**

Create `tests/guard.test.ts`:

```ts
import { describe, expect, it } from 'vitest'

import { DeliveryGuard } from '../src/guard.js'
import { testConfig, TEST_AGENT_ID } from './helpers/testConfig.js'
import { fakeClock } from './helpers/clock.js'
import { LABEL_A, TICKET_A, TICKET_B, v2 } from './helpers/v2payload.js'

function harness(overrides: Parameters<typeof testConfig>[0] = {}) {
  const clock = fakeClock()
  const guard = new DeliveryGuard(testConfig(overrides), clock.now)
  return { guard, clock }
}

describe('FR-111 / AC-124: the fixed rule order decides which reason is reported', () => {
  it('AC-122: a Shape-B envelope is unsupported-shape', () => {
    const { guard } = harness()
    const shapeB = { event: 'issue', action: 'updated', data: { id: TICKET_A } }
    expect(guard.evaluate(shapeB)).toMatchObject({ outcome: 'hold', reason: 'unsupported-shape' })
  })

  it('AC-131: an entity_type outside {issue, issue_label} is unsupported-shape', () => {
    const { guard } = harness()
    expect(guard.evaluate(v2({ entity_type: 'issue_comment' }))).toMatchObject({
      reason: 'unsupported-shape',
    })
  })

  it('AC-123: each unusable event_id is event-id-unusable', () => {
    const { guard } = harness()
    for (const event_id of [null, 42, '', '   ', 'x'.repeat(256)]) {
      expect(guard.evaluate(v2({ event_id: event_id as string | null }))).toMatchObject({
        outcome: 'hold',
        reason: 'event-id-unusable',
      })
    }
    const absent = v2({})
    delete absent.event_id
    expect(guard.evaluate(absent)).toMatchObject({ reason: 'event-id-unusable' })
  })

  it('AC-108: each unusable actor is actor-unknown', () => {
    const { guard } = harness()
    for (const actor of [null, 42, '', '   ']) {
      expect(guard.evaluate(v2({ actor: actor as string | null }))).toMatchObject({
        outcome: 'hold',
        reason: 'actor-unknown',
      })
    }
    const absent = v2({})
    delete (absent.data as Record<string, unknown>).updated_by_id
    expect(guard.evaluate(absent)).toMatchObject({ reason: 'actor-unknown' })
  })

  it('AC-109: each unusable ticket id is ticket-unknown', () => {
    const { guard } = harness()
    for (const ticket of [null, 42, '', '   ']) {
      expect(guard.evaluate(v2({ ticket: ticket as string | null }))).toMatchObject({
        outcome: 'hold',
        reason: 'ticket-unknown',
      })
    }
  })

  it('AC-105: a Levon-Agent change is actor-suppressed', () => {
    const { guard } = harness()
    expect(guard.evaluate(v2({ actor: TEST_AGENT_ID }))).toMatchObject({
      outcome: 'hold',
      reason: 'actor-suppressed',
    })
  })

  it('AC-124: every collision pair reports the earlier rule', () => {
    const pairs: [string, Record<string, unknown>][] = [
      ['suppressed actor + already seen', v2({ event_id: 'dup', actor: TEST_AGENT_ID })],
      ['unknown actor + unknown ticket', v2({ actor: null, ticket: null })],
      ['unusable event_id + unknown actor', v2({ event_id: '', actor: null })],
      ['non-v2 envelope + anything', { event: 'issue', data: { id: TICKET_A } }],
    ]
    const expected = ['actor-suppressed', 'actor-unknown', 'event-id-unusable', 'unsupported-shape']
    for (const [index, [label, payload]] of pairs.entries()) {
      const { guard } = harness()
      guard.evaluate(payload)
      expect(guard.evaluate(payload), label).toMatchObject({ reason: expected[index] })
    }
  })

  it('AC-124: unknown ticket + already seen is ticket-unknown, not duplicate-event', () => {
    const { guard } = harness()
    const unknownTicket = v2({ event_id: 'shared', ticket: null })
    expect(guard.evaluate(unknownTicket)).toMatchObject({ reason: 'ticket-unknown' })
    expect(guard.evaluate(v2({ event_id: 'shared' }))).toMatchObject({ reason: 'duplicate-event' })
    expect(guard.evaluate(unknownTicket)).toMatchObject({ reason: 'ticket-unknown' })
  })
})

describe('FR-101 / FR-102: the seen-event store', () => {
  it('AC-101: the second delivery of an event_id is duplicate-event', () => {
    const { guard } = harness()
    expect(guard.evaluate(v2({ event_id: 'e1' })).outcome).toBe('forward')
    expect(guard.evaluate(v2({ event_id: 'e1' }))).toMatchObject({ reason: 'duplicate-event' })
  })

  it('AC-127: an entry older than DEDUP_TTL_MS is gone', () => {
    const { guard, clock } = harness()
    expect(guard.evaluate(v2({ event_id: 'e1' })).outcome).toBe('forward')
    clock.advance(testConfig().dedupTtlMs - 1)
    expect(guard.evaluate(v2({ event_id: 'e1' }))).toMatchObject({ reason: 'duplicate-event' })
    clock.advance(2)
    expect(guard.evaluate(v2({ event_id: 'e1' })).outcome).toBe('forward')
  })

  it('FR-102(a): a held-back delivery records its event_id with the hold reason', () => {
    const { guard } = harness()
    guard.evaluate(v2({ event_id: 'held', actor: TEST_AGENT_ID }))
    expect(guard.debugEntry('held')).toMatchObject({ disposition: 'held:actor-suppressed' })
  })

  it('AC-107: a duplicate does not refresh the seen entry', () => {
    const { guard, clock } = harness()
    guard.evaluate(v2({ event_id: 'e1' }))
    const expires = guard.debugEntry('e1')?.expiresAtMs
    clock.advance(60_000)
    guard.evaluate(v2({ event_id: 'e1' }))
    expect(guard.debugEntry('e1')?.expiresAtMs).toBe(expires)
  })

  it('AC-129: an entry stamped in the future is treated as expired (FR-125)', () => {
    const { guard, clock } = harness()
    guard.evaluate(v2({ event_id: 'e1' }))
    clock.set(clock.nowMs() - testConfig().dedupTtlMs - 1)
    expect(guard.evaluate(v2({ event_id: 'e1' })).outcome).toBe('forward')
  })

  it('Spec §7 steps 1-2 write no state', () => {
    const { guard } = harness()
    guard.evaluate({ event: 'issue', data: { id: TICKET_A } })
    guard.evaluate(v2({ event_id: '' }))
    expect(guard.debugEntry('')).toBeUndefined()
    expect(guard.evaluate(v2({ event_id: 'e9' })).outcome).toBe('forward')
  })
})

describe('FR-124: label deliveries key on data.id, not entity_id', () => {
  it('an issue_label delivery is eligible', () => {
    const { guard } = harness()
    expect(guard.evaluate(v2({ entity_type: 'issue_label', entity_id: LABEL_A })).outcome).toBe(
      'forward',
    )
  })

  it('AC-104: two tickets are independent', () => {
    const { guard } = harness()
    expect(guard.evaluate(v2({ event_id: 'e1', ticket: TICKET_A })).outcome).toBe('forward')
    expect(guard.evaluate(v2({ event_id: 'e2', ticket: TICKET_B })).outcome).toBe('forward')
  })
})
```

- [x] **Step 3: Run to verify they fail**

```bash
npx vitest run tests/guard.test.ts
```

Expected: FAIL — `Cannot find module '../src/guard.js'`.

- [x] **Step 4: Implement `src/guard.ts`**

```ts
import type { HandlerConfig } from './config.js'
import { extractIdentity } from './identity.js'
import type { DeliveryIdentity } from './identity.js'
import type { JsonObject } from './payload.js'

/** FR-114: the closed vocabulary. Nothing outside this list may appear as a reason. */
export const HOLD_REASONS = [
  'unsupported-shape',
  'event-id-unusable',
  'actor-unknown',
  'ticket-unknown',
  'actor-suppressed',
  'duplicate-event',
  'quiet-window',
] as const

export type HoldReason = (typeof HOLD_REASONS)[number]

export interface GuardDecision {
  outcome: 'forward' | 'hold'
  reason?: HoldReason
  /** Set on a `quiet-window` hold so one log line can answer "why not?" (Spec §15). */
  windowExpiresAt?: Date
  triggerEventId?: string
  /** The caller calls this after a 2xx forward. */
  commit: () => void
  /** The caller calls this when the forward fails, so Plane's retry can succeed (FR-105). */
  retract: () => void
}

interface SeenEntry {
  firstSeenAtMs: number
  expiresAtMs: number
  /** `forwarded` or `held:<reason>`. Counters and debugging only, never a decision input (Spec §8). */
  disposition: string
}

type Pass = { ok: true; eventId: string; ticketId: string; isCreate: boolean }
type Fail = { ok: false; reason: HoldReason }

const NOOP = (): void => {}

function fail(reason: HoldReason): Fail {
  return { ok: false, reason }
}

/**
 * The decision step (FR-111). Synchronous and free of I/O (FR-118): in a
 * single-threaded process that is what makes FR-112's atomicity true — there is no
 * await between reading a rule and writing its state.
 */
export class DeliveryGuard {
  private readonly seen = new Map<string, SeenEntry>()
  private readonly suppressed: Set<string>

  constructor(
    private readonly config: HandlerConfig,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.suppressed = new Set(config.suppressedAccountIds)
  }

  evaluate(payload: JsonObject): GuardDecision {
    const identity = extractIdentity(payload)
    const nowMs = this.now().getTime()
    const verdict = this.classify(identity, nowMs)
    if (!verdict.ok) return this.hold(verdict.reason, identity, nowMs)
    this.seen.set(verdict.eventId, {
      firstSeenAtMs: nowMs,
      expiresAtMs: nowMs + this.config.dedupTtlMs,
      disposition: 'forwarded',
    })
    return { outcome: 'forward', commit: NOOP, retract: NOOP }
  }

  /**
   * FR-111 / Spec §7. Steps 1-4 are identity preconditions: an unidentifiable
   * delivery cannot be evaluated by the rules after them, and a spike in
   * `actor-unknown` must stay visible even when a window happens to be open (§15).
   * Steps 5-7 are the order the operator confirmed.
   */
  private classify(identity: DeliveryIdentity, nowMs: number): Pass | Fail {
    if (!identity.shapeOk) return fail('unsupported-shape')
    if (identity.eventId === null) return fail('event-id-unusable')
    if (identity.actorId === null) return fail('actor-unknown')
    if (identity.ticketId === null) return fail('ticket-unknown')
    if (this.suppressed.has(identity.actorId)) return fail('actor-suppressed')
    if (this.isDuplicate(identity.eventId, nowMs)) return fail('duplicate-event')
    return {
      ok: true,
      eventId: identity.eventId,
      ticketId: identity.ticketId,
      isCreate: identity.isCreate,
    }
  }

  private isDuplicate(eventId: string, nowMs: number): boolean {
    const entry = this.seen.get(eventId)
    if (entry === undefined) return false
    // FR-125: an entry stamped in the future (backward NTP step) counts as expired,
    // so a clock jump backwards cannot leave a permanently-seen event.
    if (entry.firstSeenAtMs > nowMs || entry.expiresAtMs <= nowMs) {
      this.seen.delete(eventId)
      return false
    }
    return true
  }

  private hold(reason: HoldReason, identity: DeliveryIdentity, nowMs: number): GuardDecision {
    // FR-102(a) / Spec §7 steps 3-5 and 7: record the event identity so a
    // redelivery is answered from the record. Steps 1-2 write nothing (nothing is
    // identifiable) and step 6 writes nothing (already recorded, and a duplicate
    // must not extend it — AC-107).
    if (reason !== 'duplicate-event' && identity.eventId !== null) {
      this.seen.set(identity.eventId, {
        firstSeenAtMs: nowMs,
        expiresAtMs: nowMs + this.config.dedupTtlMs,
        disposition: `held:${reason}`,
      })
    }
    return { outcome: 'hold', reason, commit: NOOP, retract: NOOP }
  }

  /** Counters and debugging only (Spec §8). Never read by `evaluate`. */
  debugEntry(eventId: string): SeenEntry | undefined {
    return this.seen.get(eventId)
  }
}
```

- [x] **Step 5: Run to verify they pass**

```bash
npx vitest run tests/guard.test.ts
```

Expected: PASS (21 tests).

- [x] **Step 6: Commit**

```bash
git add src/guard.ts tests/guard.test.ts tests/helpers/clock.ts tests/helpers/v2payload.ts
git commit -m "feat: add the seven-step guard decision with a seen-event store" -m "Plane: AUTOAGENT-4"
```

---

## Task 4: Per-ticket quiet windows, commit, and retract

Serves FR-103, FR-104, FR-105, FR-110, FR-125 (window side), AC-102, AC-103, AC-104, AC-106, AC-107, AC-111 (the two window fields), AC-125, AC-126, AC-130.

**Files:**

- Modify: `src/guard.ts`
- Modify: `tests/guard.test.ts`

- [x] **Step 1: Write the failing tests**

Append to `tests/guard.test.ts`:

```ts
describe('FR-103 / AC-102: the per-ticket quiet window', () => {
  it('the first change forwards and the next two inside the window are held', () => {
    const { guard, clock } = harness()
    expect(guard.evaluate(v2({ event_id: 'e1' })).outcome).toBe('forward')
    clock.advance(8_000)
    expect(guard.evaluate(v2({ event_id: 'e2' }))).toMatchObject({
      outcome: 'hold',
      reason: 'quiet-window',
    })
    clock.advance(12_000)
    expect(guard.evaluate(v2({ event_id: 'e3' }))).toMatchObject({ reason: 'quiet-window' })
  })

  it('AC-103: after the window the next change forwards and opens a new one', () => {
    const { guard, clock } = harness()
    guard.evaluate(v2({ event_id: 'e1' }))
    clock.advance(testConfig().quietWindowMs - 1)
    expect(guard.evaluate(v2({ event_id: 'e2' }))).toMatchObject({ reason: 'quiet-window' })
    clock.advance(2)
    expect(guard.evaluate(v2({ event_id: 'e3' })).outcome).toBe('forward')
    expect(guard.evaluate(v2({ event_id: 'e4' }))).toMatchObject({ reason: 'quiet-window' })
  })

  it('AC-106 / FR-110: a suppressed change opens no window, so a human change forwards', () => {
    const { guard } = harness()
    guard.evaluate(v2({ event_id: 'e1', actor: TEST_AGENT_ID }))
    expect(guard.evaluate(v2({ event_id: 'e2' })).outcome).toBe('forward')
  })

  it('FR-110: a duplicate opens no window', () => {
    const { guard, clock } = harness()
    guard.evaluate(v2({ event_id: 'e1' }))
    clock.advance(testConfig().quietWindowMs + 1)
    guard.evaluate(v2({ event_id: 'e1' }))
    expect(guard.evaluate(v2({ event_id: 'e2' })).outcome).toBe('forward')
  })

  it('AC-111: a quiet-window hold reports the window it hit', () => {
    const { guard, clock } = harness()
    guard.evaluate(v2({ event_id: 'opener' }))
    clock.advance(5_000)
    const decision = guard.evaluate(v2({ event_id: 'late' }))
    expect(decision.windowExpiresAt?.getTime()).toBe(
      clock.nowMs() + testConfig().quietWindowMs - 5_000,
    )
    expect(decision.triggerEventId).toBe('opener')
  })

  it('AC-125: a label delivery and an issue delivery share one ticket window', () => {
    const { guard } = harness()
    expect(guard.evaluate(v2({ event_id: 'e1' })).outcome).toBe('forward')
    expect(
      guard.evaluate(v2({ event_id: 'e2', entity_type: 'issue_label', entity_id: LABEL_A })),
    ).toMatchObject({ reason: 'quiet-window' })
  })

  it('AC-130: workitem.created forwards, opens a window, and falls back to created_by_id', () => {
    const { guard } = harness()
    expect(
      guard.evaluate(v2({ event: 'workitem.created', event_id: 'c1', actor: null })).outcome,
    ).toBe('forward')
    expect(guard.evaluate(v2({ event: 'workitem.created', event_id: 'c2' }))).toMatchObject({
      reason: 'quiet-window',
    })
    expect(
      guard.evaluate(v2({ event: 'workitem.updated', event_id: 'u1', actor: null })),
    ).toMatchObject({ reason: 'actor-unknown' })
  })

  it('AC-129: a backward clock step closes an open window (FR-125)', () => {
    const { guard, clock } = harness()
    guard.evaluate(v2({ event_id: 'e1' }))
    clock.set(clock.nowMs() - testConfig().quietWindowMs - 1)
    expect(guard.evaluate(v2({ event_id: 'e2' })).outcome).toBe('forward')
  })
})

describe('FR-105 / AC-126: a failed forward gives its state back', () => {
  it('retract clears the seen entry, so a retry forwards again', () => {
    const { guard } = harness()
    const decision = guard.evaluate(v2({ event_id: 'e1' }))
    expect(guard.evaluate(v2({ event_id: 'e1' }))).toMatchObject({ reason: 'duplicate-event' })
    decision.retract()
    expect(guard.debugEntry('e1')).toBeUndefined()
    expect(guard.evaluate(v2({ event_id: 'e1' })).outcome).toBe('forward')
  })

  it('retract clears the window this event opened', () => {
    const { guard } = harness()
    const decision = guard.evaluate(v2({ event_id: 'e1' }))
    decision.retract()
    expect(guard.evaluate(v2({ event_id: 'e2' })).outcome).toBe('forward')
  })

  it('retract does not close a window another event owns', () => {
    const { guard, clock } = harness()
    const first = guard.evaluate(v2({ event_id: 'e1' }))
    clock.advance(testConfig().quietWindowMs + 1)
    const second = guard.evaluate(v2({ event_id: 'e2' }))
    first.retract()
    expect(guard.evaluate(v2({ event_id: 'e3' }))).toMatchObject({ reason: 'quiet-window' })
    expect(guard.evaluate(v2({ event_id: 'e3', ticket: TICKET_B })).outcome).toBe('forward')
    void second
  })

  it('commit leaves the state in place', () => {
    const { guard } = harness()
    guard.evaluate(v2({ event_id: 'e1' })).commit()
    expect(guard.evaluate(v2({ event_id: 'e1' }))).toMatchObject({ reason: 'duplicate-event' })
  })
})
```

- [x] **Step 2: Run to verify they fail**

```bash
npx vitest run tests/guard.test.ts
```

Expected: FAIL — the window cases return `forward` where `quiet-window` is expected, and `retract` is a no-op.

- [x] **Step 3: Implement**

Add the window record next to `SeenEntry`:

```ts
interface TicketWindow {
  openedAtMs: number
  expiresAtMs: number
  /** The `event_id` that opened it — for the log line only (Spec §8). */
  triggerEventId: string
}
```

Replace `Fail` so the quiet-window context cannot travel without its reason:

```ts
type Pass = { ok: true; eventId: string; ticketId: string; isCreate: boolean }
type Fail =
  | { ok: false; reason: Exclude<HoldReason, 'quiet-window'> }
  | {
      ok: false
      reason: 'quiet-window'
      windowExpiresAtMs: number
      triggerEventId: string
    }
```

Add the map and the counter next to the other private fields:

```ts
  private readonly windows = new Map<string, TicketWindow>()
  private forwarded = 0
```

Add the quiet-window step as step 7, immediately before `classify` returns the pass:

```ts
const ticketId = identity.ticketId
const opened = this.windowFor(ticketId, nowMs)
if (opened !== null) {
  return {
    ok: false,
    reason: 'quiet-window',
    windowExpiresAtMs: opened.expiresAtMs,
    triggerEventId: opened.triggerEventId,
  }
}
return { ok: true, eventId: identity.eventId, ticketId, isCreate: identity.isCreate }
```

Add the window reader. FR-117 requires windows to be checked on every delivery, and FR-125 makes a future-dated window closed:

```ts
  private windowFor(ticketId: string, nowMs: number): TicketWindow | null {
    const opened = this.windows.get(ticketId)
    if (opened === undefined) return null
    if (opened.openedAtMs > nowMs || opened.expiresAtMs <= nowMs) {
      this.windows.delete(ticketId)
      return null
    }
    return opened
  }
```

Replace the eligible branch of `evaluate` (everything after the `if (!verdict.ok)` line) with the reserve → open → hand-back sequence:

```ts
const { eventId, ticketId } = verdict
this.seen.set(eventId, {
  firstSeenAtMs: nowMs,
  expiresAtMs: nowMs + this.config.dedupTtlMs,
  disposition: 'forwarded',
})
// FR-103 / FR-105 / FR-112: the window opens at the decision instant, not after
// the forward resolves, so two deliveries of one ticket cannot both pass while
// one is in flight. A failed forward gives both back.
this.windows.set(ticketId, {
  openedAtMs: nowMs,
  expiresAtMs: nowMs + this.config.quietWindowMs,
  triggerEventId: eventId,
})
return {
  outcome: 'forward',
  commit: () => {
    this.forwarded += 1
  },
  retract: () => {
    this.seen.delete(eventId)
    const opened = this.windows.get(ticketId)
    if (opened !== undefined && opened.triggerEventId === eventId) {
      this.windows.delete(ticketId)
    }
  },
}
```

The `triggerEventId` check in `retract` is load-bearing, not defensive: if this forward fails late, after the window expired and a later event opened a new one, deleting the ticket key would silence that later window.

Replace `hold` so it takes the whole verdict and attaches the window context to the decision:

```ts
  private hold(verdict: Fail, identity: DeliveryIdentity, nowMs: number): GuardDecision {
    // FR-102(a) / Spec §7 steps 3-5 and 7: record the event identity so a
    // redelivery is answered from the record. Steps 1-2 write nothing (nothing is
    // identifiable) and step 6 writes nothing (already recorded, and a duplicate
    // must not extend it — AC-107).
    if (verdict.reason !== 'duplicate-event' && identity.eventId !== null) {
      this.seen.set(identity.eventId, {
        firstSeenAtMs: nowMs,
        expiresAtMs: nowMs + this.config.dedupTtlMs,
        disposition: `held:${verdict.reason}`,
      })
    }
    if (verdict.reason !== 'quiet-window') {
      return { outcome: 'hold', reason: verdict.reason, commit: NOOP, retract: NOOP }
    }
    return {
      outcome: 'hold',
      reason: verdict.reason,
      windowExpiresAt: new Date(verdict.windowExpiresAtMs),
      triggerEventId: verdict.triggerEventId,
      commit: NOOP,
      retract: NOOP,
    }
  }
```

and in `evaluate`:

```ts
if (!verdict.ok) return this.hold(verdict, identity, nowMs)
```

`fail()` now needs the narrow type — change its signature to:

```ts
function fail(reason: Exclude<HoldReason, 'quiet-window'>): Fail {
  return { ok: false, reason }
}
```

- [x] **Step 4: Run to verify they pass**

```bash
npx vitest run tests/guard.test.ts
```

Expected: PASS (33 tests). `classify` complexity is 8, `hold` is 4 — under the ESLint limit of 10.

- [x] **Step 5: Commit**

```bash
git add src/guard.ts tests/guard.test.ts
git commit -m "feat: add per-ticket quiet windows with reserve, commit, and retract" -m "Plane: AUTOAGENT-4"
```

---

## Task 5: Entry cap, eviction, and health counters

Serves FR-117 (seen cap), FR-120, FR-116, AC-115, AC-116, Spec §15.

**Files:**

- Modify: `src/guard.ts`
- Modify: `tests/guard.test.ts`

- [x] **Step 1: Write the failing tests**

Append to `tests/guard.test.ts`:

```ts
describe('FR-117 / AC-115: the seen-event cap', () => {
  it('evicts the oldest entries by first_seen_at and keeps answering', () => {
    const { guard, clock } = harness({ guardMaxEntries: 3 })
    for (const event_id of ['e1', 'e2', 'e3']) {
      guard.evaluate(v2({ event_id }))
      clock.advance(1)
    }
    guard.evaluate(v2({ event_id: 'e4', ticket: TICKET_B }))
    expect(guard.debugEntry('e1')).toBeUndefined()
    expect(guard.debugEntry('e4')).toBeDefined()
    // The evicted event_id is forwarded again: the cap is a memory bound, not a rule.
    expect(guard.evaluate(v2({ event_id: 'e1', ticket: TICKET_B })).outcome).toBe('forward')
  })

  it('logs one guard-eviction line with evicted_count and cap', () => {
    const clock = fakeClock()
    const captured = captureLogger()
    const guard = new DeliveryGuard(testConfig({ guardMaxEntries: 2 }), clock.now, captured.logger)
    for (const event_id of ['e1', 'e2', 'e3']) guard.evaluate(v2({ event_id }))
    expect(captured.warnLines.filter((line) => line.message === 'guard-eviction')).toEqual([
      { level: 'warn', message: 'guard-eviction', evicted_count: 1, cap: 2 },
    ])
  })

  it('FR-117: the seen cap never evicts an unexpired window', () => {
    const { guard } = harness({ guardMaxEntries: 1 })
    guard.evaluate(v2({ event_id: 'e1', ticket: TICKET_A }))
    guard.evaluate(v2({ event_id: 'e2', ticket: TICKET_B }))
    expect(guard.evaluate(v2({ event_id: 'e3', ticket: TICKET_A }))).toMatchObject({
      reason: 'quiet-window',
    })
  })
})

describe('FR-120 / AC-116: guard counters', () => {
  it('counts forwards that were committed, holds per reason, and evictions', () => {
    const { guard } = harness({ guardMaxEntries: 2 })
    guard.evaluate(v2({ event_id: 'e1' })).commit()
    guard.evaluate(v2({ event_id: 'e2' })) // not committed: the forward failed
    guard.evaluate(v2({ event_id: 'e2' })).retract()
    guard.evaluate(v2({ event_id: 'e3', actor: TEST_AGENT_ID }))
    guard.evaluate(v2({ event_id: 'e4' }))
    guard.evaluate(v2({ event_id: 'e5' }))
    expect(guard.snapshot()).toEqual({
      forwarded: 1,
      held: {
        'unsupported-shape': 0,
        'event-id-unusable': 0,
        'actor-unknown': 0,
        'ticket-unknown': 0,
        'actor-suppressed': 1,
        'duplicate-event': 1,
        'quiet-window': 0,
      },
      evictions: 2,
    })
  })

  it('counters are cumulative and never make the guard look unhealthy', () => {
    const { guard } = harness()
    guard.evaluate(v2({ actor: TEST_AGENT_ID }))
    expect(guard.snapshot().held['actor-suppressed']).toBe(1)
    guard.evaluate(v2({ actor: TEST_AGENT_ID, event_id: 'other' }))
    expect(guard.snapshot().held['actor-suppressed']).toBe(2)
  })
})
```

Add the import at the top of the file:

```ts
import { captureLogger } from './helpers/captureLogger.js'
```

- [x] **Step 2: Run to verify they fail**

```bash
npx vitest run tests/guard.test.ts
```

Expected: FAIL — `DeliveryGuard` takes 2 arguments, `snapshot` and `debugEntry`-based cap assertions fail.

- [x] **Step 3: Implement**

Add the logger to the constructor (third parameter, so the Task 3/4 call sites keep compiling until the tests are updated):

```ts
  constructor(
    private readonly config: HandlerConfig,
    private readonly now: () => Date = () => new Date(),
    private readonly logger: Logger = silentLogger,
  ) {
```

with, at module scope:

```ts
import { type Logger } from './logging.js'

/**
 * The eviction line is the only guard log. A guard built without a logger (unit
 * tests, the decision seam in isolation) still behaves identically.
 */
const silentLogger: Logger = {
  debug: NOOP,
  info: NOOP,
  warn: NOOP,
  error: NOOP,
  delivery: NOOP,
  startup: NOOP,
}
```

Add the counters:

```ts
  private readonly held: Record<HoldReason, number> = {
    'unsupported-shape': 0,
    'event-id-unusable': 0,
    'actor-unknown': 0,
    'ticket-unknown': 0,
    'actor-suppressed': 0,
    'duplicate-event': 0,
    'quiet-window': 0,
  }
  private evictions = 0
```

Add the snapshot (FR-120, Spec §15 pinned shape — `held` always carries all seven reasons so the health body shape never changes):

```ts
export interface GuardSnapshot {
  forwarded: number
  held: Record<HoldReason, number>
  evictions: number
}

  /** FR-120: the nested `guard` object on the health body (Spec §15). */
  snapshot(): GuardSnapshot {
    return { forwarded: this.forwarded, held: { ...this.held }, evictions: this.evictions }
  }
```

Count the hold at the top of `hold`:

```ts
this.held[verdict.reason] += 1
```

Enforce the cap after every seen write — both in the eligible branch and in `hold`:

```ts
  /**
   * FR-117: the seen map is capped, evicting the oldest `first_seen_at` first. Map
   * insertion order is `first_seen_at` order because an existing key is never
   * rewritten (a duplicate writes nothing), so the first key is the oldest entry.
   * Windows are not capped: an unexpired window is never evicted.
   */
  private enforceCap(): void {
    const excess = this.seen.size - this.config.guardMaxEntries
    if (excess <= 0) return
    let evicted = 0
    for (const eventId of this.seen.keys()) {
      if (evicted >= excess) break
      this.seen.delete(eventId)
      evicted += 1
    }
    this.evictions += evicted
    // Spec §15: losing an entry means a redelivery can be forwarded again, so the
    // eviction is worth a line even though the delivery being served is unaffected.
    this.logger.warn('guard-eviction', {
      evicted_count: evicted,
      cap: this.config.guardMaxEntries,
    })
  }
```

Call it as the last statement of the eligible branch (after `this.windows.set(…)`) and as the last statement of `hold`'s state-writing block.

- [x] **Step 4: Run to verify they pass**

```bash
npx vitest run tests/guard.test.ts
```

Expected: PASS (39 tests).

- [x] **Step 5: Commit**

```bash
git add src/guard.ts tests/guard.test.ts
git commit -m "feat: cap the seen-event store and expose guard counters" -m "Plane: AUTOAGENT-4"
```

---

## Task 6: Delivery-record fields for the quiet-window line

Serves FR-114, AC-111, Spec §15 ("Window context (pinned fields)"). Amends shipped FR-009/AC-018 (§17, confirmed).

**Files:**

- Modify: `src/logging.ts` (`DeliveryRecord` at `:17-35`)
- Modify: `tests/logging.test.ts` (append)

- [x] **Step 1: Write the failing test**

Append to `tests/logging.test.ts` (match the file's existing `createLogger` call style; the assertions below use a local collector):

```ts
describe('AC-111: the quiet-window line answers "why not?"', () => {
  it('carries window_expires_at and trigger_event_id when the caller supplies them', () => {
    const lines: Record<string, unknown>[] = []
    const logger = createLogger((line) => lines.push(JSON.parse(line) as Record<string, unknown>), {
      logLevel: 'info',
      logBodies: false,
    })
    const base = {
      outcome: 'dropped(rule)' as const,
      plane_delivery_id: null,
      event: 'workitem.updated',
      event_id: 'e2',
      delivery_id: 'd2',
      work_item_id: TICKET_A,
      project_id: null,
      received_at: '2026-12-09T10:00:05.000Z',
      duration_ms: 1,
    }
    logger.delivery({
      ...base,
      reason: 'quiet-window',
      window_expires_at: '2026-12-09T10:01:00.000Z',
      trigger_event_id: 'e1',
    })
    logger.delivery({ ...base, reason: 'duplicate-event' })

    expect(lines[0]).toMatchObject({
      message: 'delivery',
      level: 'warn',
      reason: 'quiet-window',
      window_expires_at: '2026-12-09T10:01:00.000Z',
      trigger_event_id: 'e1',
    })
    // The two fields are absent, not null, on every other reason (AC-018's 13 keys).
    expect(lines[1]).not.toHaveProperty('window_expires_at')
    expect(lines[1]).not.toHaveProperty('trigger_event_id')
  })
})
```

Add `const TICKET_A = '709afc6a-4b8a-4b66-9c74-0c05a62ae19c'` at the top of the file, or import it from `./helpers/v2payload.js`.

- [x] **Step 2: Run to verify it fails**

```bash
npx vitest run tests/logging.test.ts
```

Expected: FAIL — TypeScript rejects `window_expires_at` on `DeliveryRecord`.

- [x] **Step 3: Implement**

In `src/logging.ts`, add to `DeliveryRecord` after `upstream?: UpstreamSummary`:

```ts
  /**
   * Set only on a `quiet-window` line (FR-111 / Spec §15): the window that answered
   * the delivery and the event that opened it.
   */
  window_expires_at?: string
  trigger_event_id?: string
```

`emit` spreads `...fields`, so no other change is needed. The fields stay absent (not `null`) on every other outcome, which keeps AC-018's 13-key assertion valid for forwarded lines.

- [x] **Step 4: Run to verify it passes**

```bash
npx vitest run tests/logging.test.ts
```

Expected: PASS.

- [x] **Step 5: Commit**

```bash
git add src/logging.ts tests/logging.test.ts
git commit -m "feat: add window context fields to the delivery log record" -m "Plane: AUTOAGENT-4"
```

---

## Task 7: Wire the guard into the pipeline and retire the inert seam

Serves FR-113, FR-115, FR-118, FR-120, FR-121, AC-110, AC-112, AC-113, AC-114, AC-116, AC-120, AC-121.

This is the task that changes shipped behavior, so it carries the §17 test amendments. Do them in the same commit: the suite must be green at the end of the task.

**Files:**

- Modify: `src/app.ts` (`AppDeps` `:16-23`, `buildApp` `:40-43`, health route, `handleDelivery`, `acceptAndForward`)
- Delete: `src/decision.ts`
- Modify: `tests/helpers/buildTestApp.ts`
- Modify: `tests/app-outcomes.test.ts`, `tests/app-ingress.test.ts`, `tests/qa-hardening.test.ts`, `tests/decision.test.ts` (delete)

- [x] **Step 1: Add the seam interface to `src/guard.ts`**

```ts
import type { JsonObject } from './payload.js'

/**
 * FR-118: the seam the app depends on. The shipped `decideFn` seam was a pure
 * function of the payload; this one is state- and clock-aware by design (§17).
 */
export interface Guard {
  evaluate(payload: JsonObject): GuardDecision
}

export class DeliveryGuard implements Guard {
```

- [x] **Step 2: Write the failing app-level tests**

Create `tests/helpers/delivery.ts`:

```ts
import type { FastifyInstance } from 'fastify'

import { signBody } from '../../src/signature.js'
import { TEST_PLANE_SECRET } from './testConfig.js'

export const JSON_HEADERS = { 'content-type': 'application/json' }

export function signed(body: Buffer | string, secret: string = TEST_PLANE_SECRET): string {
  return signBody(Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8'), secret)
}

export async function post(
  app: FastifyInstance,
  body: Buffer | string,
  options: { secret?: string; headers?: Record<string, string> } = {},
) {
  return app.inject({
    method: 'POST',
    url: '/plane',
    payload: Buffer.isBuffer(body) ? body : body,
    headers: {
      ...JSON_HEADERS,
      'x-plane-signature': signed(body, options.secret),
      ...options.headers,
    },
  })
}

/** The fixture body with a fresh `event_id`, so a test can send two distinct events. */
export function withEventId(body: string, eventId: string): string {
  const payload = JSON.parse(body) as Record<string, unknown>
  payload.event_id = eventId
  return JSON.stringify(payload)
}
```

Create `tests/app-guard.test.ts` (the acceptance-level tests; Tasks 8-12 add to this file):

```ts
import { describe, expect, it } from 'vitest'

import { DeliveryGuard, type Guard, type GuardDecision } from '../src/guard.js'
import { buildTestApp } from './helpers/buildTestApp.js'
import { fakeClock } from './helpers/clock.js'
import { post, withEventId } from './helpers/delivery.js'
import { TEST_AGENT_ID, TEST_PLANE_SECRET } from './helpers/testConfig.js'
import { fixtureText } from './helpers/fixtures.js'

describe('AC-112 / AC-101: the guard sits between parse and forward', () => {
  it('acks Plane, forwards once, and holds the redelivery', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp()
    const first = await post(app.app, body)
    const second = await post(app.app, body)
    expect(first.statusCode).toBe(202)
    expect(second.statusCode).toBe(202)
    expect(second.json()).toEqual({ accepted: true })
    expect(app.requests).toHaveLength(1)
    expect(app.logger.deliveries[1]).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'duplicate-event',
    })
    await app.app.close()
  })

  it('AC-113: two concurrent POSTs of one event_id produce one forward', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp({ upstream: { status: 200, delayMs: 20 } })
    const [a, b] = await Promise.all([post(app.app, body), post(app.app, body)])
    expect([a.statusCode, b.statusCode]).toEqual([202, 202])
    expect(app.requests).toHaveLength(1)
    const outcomes = app.logger.deliveries.map((line) => line.reason ?? 'forwarded')
    expect(outcomes.sort()).toEqual(['duplicate-event', 'forwarded'])
    await app.app.close()
  })

  it('AC-113: two event_ids on one ticket produce one forward and one quiet-window', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp()
    await post(app.app, body)
    await post(app.app, withEventId(body, 'second-event-id'))
    expect(app.requests).toHaveLength(1)
    expect(app.logger.deliveries[1]).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'quiet-window',
      window_expires_at: expect.any(String),
      trigger_event_id: 'a9e9befa-dfa7-45af-b786-6156c30dad14',
    })
    await app.app.close()
  })

  it('AC-110 / AC-128: unauthenticated and unparseable deliveries write no guard state', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp()
    await post(app.app, body, { secret: 'wrong-secret' })
    await post(app.app, '{"event":"workitem.updated"', {
      headers: { 'content-type': 'application/json' },
    })
    await post(app.app, body)
    expect(app.requests).toHaveLength(1)
    expect(app.logger.deliveries.filter((line) => line.reason === 'duplicate-event')).toHaveLength(
      0,
    )
    await app.app.close()
  })

  it('AC-114: a restart clears both memories', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const first = buildTestApp()
    await post(first.app, body)
    await first.app.close()
    const second = buildTestApp()
    await post(second.app, body)
    expect(second.requests).toHaveLength(1)
    await second.app.close()
  })

  it('AC-105: a Levon-Agent change forwards nothing', async () => {
    const body = withActor(await fixtureText('plane-v2-delivery.json'), TEST_AGENT_ID)
    const app = buildTestApp()
    const response = await post(app.app, body)
    expect(response.statusCode).toBe(202)
    expect(app.requests).toHaveLength(0)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'actor-suppressed',
    })
    await app.app.close()
  })

  it('AC-119: the human account still starts automation', async () => {
    const app = buildTestApp()
    await post(app.app, await fixtureText('plane-v2-delivery.json'))
    expect(app.requests).toHaveLength(1)
    expect(app.logger.deliveries[0]?.outcome).toBe('forwarded')
    await app.app.close()
  })
})

function withActor(body: string, actor: string): string {
  const payload = JSON.parse(body) as { data: Record<string, unknown> }
  payload.data.updated_by_id = actor
  return JSON.stringify(payload)
}
```

If `tests/helpers/fixtures.ts` does not exist, the shipped tests read fixtures with `await readFile(new URL('../fixtures/plane-v2-delivery.json', import.meta.url), 'utf8')` inside a local `fixture()` helper — copy that helper into `tests/helpers/fixtures.ts` and export it as `fixtureText`:

```ts
import { readFile } from 'node:fs/promises'

export function fixtureText(name: string): Promise<string> {
  return readFile(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')
}
```

- [x] **Step 3: Run to verify they fail**

```bash
npx vitest run tests/app-guard.test.ts
```

Expected: FAIL — the second delivery is forwarded (`app.requests` length 2), because the guard is not wired in.

- [x] **Step 4: Wire the guard into `src/app.ts`**

Replace the `decideFn` option in `AppDeps` (`src/app.ts:21`):

```ts
  guard?: Guard
```

Replace the import of `decide` / `Decision` with:

```ts
import { DeliveryGuard, type Guard } from './guard.js'
```

In `buildApp`, build the guard after `now` so both share one clock:

```ts
const tracker = deps.tracker ?? new FailureTracker(deps.config.failureThreshold)
const now = deps.now ?? (() => new Date())
const guard = deps.guard ?? new DeliveryGuard(deps.config, now, deps.logger)
```

Pass `guard` instead of `decideFn` to `handleDelivery`, and change both function signatures:

```ts
async function handleDelivery(
  deps: AppDeps,
  tracker: FailureTracker,
  guard: Guard,
  now: () => Date,
  ...
```

```ts
async function acceptAndForward(
  deps: AppDeps,
  tracker: FailureTracker,
  guard: Guard,
  now: () => Date,
  base: DeliveryBase,
  payload: Record<string, unknown>,
  reply: FastifyReply,
  startedAt: Date,
) {
```

Replace the decision block in `acceptAndForward`:

```ts
const decision = guard.evaluate(payload)
if (decision.outcome === 'hold') {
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
```

Replace the post-forward block so the reserve is committed or given back:

```ts
const result = await forwardPayload(payload, deps.config, deps.fetchImpl)
if (result.outcome === 'forwarded') {
  tracker.recordSuccess(result.status)
  decision.commit()
} else {
  // FR-105: a failed forward must not consume the ticket window or burn Plane's
  // retry budget — give both back so the redelivery can succeed.
  tracker.recordFailure(result.status)
  decision.retract()
}
```

Extend the health route (FR-120, Spec §15):

```ts
return reply.code(200).send({ ...tracker.snapshot(), guard: guard.snapshot() })
```

Add `guard` to `AppHandles` so tests can read counters without an HTTP round trip:

```ts
export interface AppHandles {
  app: FastifyInstance
  tracker: FailureTracker
  guard: Guard
}
```

and `return { app, tracker, guard }` at the end of `buildApp`.

Delete the seam:

```bash
git rm src/decision.ts tests/decision.test.ts
```

- [x] **Step 5: Update `tests/helpers/buildTestApp.ts`**

```ts
import { DeliveryGuard, type Guard } from '../../src/guard.js'
```

```ts
export function buildTestApp(
  options: {
    upstream?: StubOptions
    config?: Partial<HandlerConfig>
    guard?: Guard
    now?: () => Date
    logLevel?: 'info' | 'debug'
    logBodies?: boolean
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
  })
  return { ...handles, logger, requests, config }
}
```

Remove the `import type { Decision } from '../../src/decision.js'` line.

- [x] **Step 6: Amend the shipped tests §17 lists**

`tests/app-outcomes.test.ts`

1. Health assertions (`:126-131`, `:141-146`, `:150-155`, `:245-250`): add the nested object to each `toEqual`. Define one helper at the top of the file and use it in all four places:

```ts
function health(status: 'ok' | 'degraded', failures: number, lastStatus: number | null) {
  return {
    status,
    consecutive_forward_failures: failures,
    last_upstream_status: lastStatus,
    guard: {
      forwarded: expect.any(Number),
      held: {
        'unsupported-shape': expect.any(Number),
        'event-id-unusable': expect.any(Number),
        'actor-unknown': expect.any(Number),
        'ticket-unknown': expect.any(Number),
        'actor-suppressed': expect.any(Number),
        'duplicate-event': expect.any(Number),
        'quiet-window': expect.any(Number),
      },
      evictions: expect.any(Number),
    },
  }
}
```

2. AC-009 (`:135-165`) posts the same fixture twice to one app. With the guard the second post is `duplicate-event` and never reaches the upstream, so the degraded transition would never happen. Give the second post its own `event_id`:

```ts
await postDelivery(app, body)
await postDelivery(app, withEventId(body, 'second-event'))
```

3. AC-013 (`:170-194`, `:196-211`) — the behavior is confirmed changed (R1). Retitle the block and rewrite both tests:

```ts
describe('AC-123: a payload with no usable event_id is held back', () => {
  it('holds the Shape B fixture as unsupported-shape and forwards nothing', async () => {
    const body = await fixture('plane-shape-b.json')
    const app = buildTestApp({
      upstream: { status: 400, body: '{"detail":"Invalid body delivery ID"}' },
    })
    const response = await postDelivery(app, body)
    expect(response.statusCode).toBe(202)
    expect(app.requests).toHaveLength(0)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'unsupported-shape',
    })
    expect(app.tracker.snapshot().consecutive_forward_failures).toBe(0)
    await app.app.close()
  })

  it('holds empty, non-string, and over-long event_id values as event-id-unusable', async () => {
    const cases: [string, string][] = [
      [
        'event_id-empty',
        '{"event":"workitem.updated","entity_type":"issue","event_id":"","data":{"id":"i1","updated_by_id":"u1"}}',
      ],
      [
        'event_id-not-a-string',
        '{"event":"workitem.updated","entity_type":"issue","event_id":42,"data":{"id":"i1","updated_by_id":"u1"}}',
      ],
      [
        'event_id-too-long',
        `{"event":"workitem.updated","entity_type":"issue","event_id":"${'x'.repeat(256)}","data":{"id":"i1","updated_by_id":"u1"}}`,
      ],
    ]
    for (const [reason, json] of cases) {
      const app = buildTestApp()
      const response = await postDelivery(app, Buffer.from(json, 'utf8'))
      expect(response.statusCode).toBe(202)
      expect(app.logger.deliveries[0]).toMatchObject({
        outcome: 'dropped(rule)',
        reason: 'event-id-unusable',
      })
      expect(app.requests).toHaveLength(0)
      // The shipped payload-warning line is unchanged: it is a warn line, not a delivery line.
      expect(
        app.logger.lines.filter((line) => line.message === 'payload-warning')[0],
      ).toMatchObject({ reason })
      await app.app.close()
    }
  })
})
```

4. FR-014 (`:214-226`, `:228-234`) — the seam is now the guard. `label-mismatch` is outside the FR-114 vocabulary, so both tests change:

```ts
describe('FR-118: the guard seam', () => {
  it('a holding guard drops the delivery, acks Plane, and forwards nothing', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const stub: Guard = {
      evaluate: () => ({
        outcome: 'hold',
        reason: 'actor-suppressed',
        commit: () => {},
        retract: () => {},
      }),
    }
    const app = buildTestApp({ guard: stub })
    const response = await postDelivery(app, body)
    expect(response.statusCode).toBe(202)
    expect(response.json()).toEqual({ accepted: true })
    expect(app.requests).toHaveLength(0)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'actor-suppressed',
    })
    await app.app.close()
  })

  it('the default guard forwards an eligible delivery', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp()
    await postDelivery(app, body)
    expect(app.requests).toHaveLength(1)
    await app.app.close()
  })
})
```

`tests/app-ingress.test.ts`

5. `:19-36` and `:53` post the same fixture twice to one app instance. Split them across two `buildTestApp()` calls, or give the second post a distinct `event_id` with `withEventId`. The raw-body test at `:124` posts `{"event":"workitem.created","event_id":"e1","data":{"id":"i1"}}`, which the guard now holds as `unsupported-shape`; add the fields the guard needs so the test still exercises the raw-body path:

```ts
const body = Buffer.from(
  '{"event":"workitem.created","entity_type":"issue","event_id":"e1","data":{"id":"i1","updated_by_id":"u1"}}',
  'utf8',
)
```

`tests/qa-hardening.test.ts`

6. `:104-117` keeps its assertions (AC-019 / FR-121 are deliberately unchanged) and only renames the seam:

```ts
      guard: {
        evaluate: () => {
          throw new Error('guard exploded')
        },
      } as Guard,
```

`tests/e2e-fixture.test.ts`

7. `:116-140` (AC-018) pins 13 keys on the **forwarded** line and stays valid — the two new fields appear only on `quiet-window` lines. `:119` calls `deliver()`, which builds a fresh app per call, so no duplicate arises. Run the file and only touch it if it fails.

- [x] **Step 7: Run the whole suite**

```bash
npm run coverage
```

Expected: PASS, coverage ≥ 85 on lines/functions/branches/statements. If a shipped test fails in a way not listed above, stop and decide whether it is a second confirmed break — do not weaken the assertion.

- [x] **Step 8: Commit**

```bash
git add -A
git commit -m "feat: run every delivery through the guard between parse and forward" -m "Plane: AUTOAGENT-4"
```

---

## Task 8: Failed forwards, counters, health, and the guard's own fault

Serves FR-105, FR-120, FR-121, AC-115, AC-116, AC-120, AC-126.

**Files:**

- Modify: `tests/app-guard.test.ts`

- [x] **Step 1: Write the failing tests**

Append to `tests/app-guard.test.ts`:

```ts
describe('AC-126 / FR-105: a failed forward gives its state back', () => {
  it.each([
    ['non-2xx', { status: 500 }],
    ['timeout', { error: timeoutError() }],
    ['connection failure', { error: unreachableError() }],
  ])('%s leaves no seen-entry and no window', async (_label, upstream) => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp({ upstream })
    await post(app.app, body)
    await post(app.app, body)
    expect(app.requests).toHaveLength(2)
    expect(app.logger.deliveries[1]?.outcome).not.toBe('dropped(rule)')
    expect(app.tracker.snapshot().consecutive_forward_failures).toBe(1)
    await app.app.close()
  })

  it('a retry after a failed forward is forwarded, not held as quiet-window', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp({ upstream: { status: 502 } })
    await post(app.app, body)
    await post(app.app, withEventId(body, 'retry-of-a-different-event'))
    const quiet = app.logger.deliveries.filter((line) => line.reason === 'quiet-window')
    expect(quiet).toHaveLength(0)
    await app.app.close()
  })
})

describe('AC-116 / FR-120: guard counters on health', () => {
  it('reports the pinned guard object and stays ok under suppression', async () => {
    const body = withActor(await fixtureText('plane-v2-delivery.json'), TEST_AGENT_ID)
    const app = buildTestApp()
    await post(app.app, body)
    const health = await app.app.inject({ method: 'GET', url: '/healthz' })
    expect(health.statusCode).toBe(200)
    expect(health.json()).toEqual({
      status: 'ok',
      consecutive_forward_failures: 0,
      last_upstream_status: null,
      guard: {
        forwarded: 0,
        held: {
          'unsupported-shape': 0,
          'event-id-unusable': 0,
          'actor-unknown': 0,
          'ticket-unknown': 0,
          'actor-suppressed': 1,
          'duplicate-event': 0,
          'quiet-window': 0,
        },
        evictions: 0,
      },
    })
    await app.app.close()
  })

  it('counts only forwards that returned 2xx', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp({ upstream: { status: 500 } })
    await post(app.app, body)
    expect(app.guard instanceof DeliveryGuard).toBe(true)
    const health = await app.app.inject({ method: 'GET', url: '/healthz' })
    expect((health.json() as { guard: { forwarded: number } }).guard.forwarded).toBe(0)
    await app.app.close()
  })
})

describe('AC-115 / FR-117: the cap at the HTTP boundary', () => {
  it('keeps answering 202 past the cap and re-forwards an evicted event_id', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp({ config: { guardMaxEntries: 1 } })
    expect((await post(app.app, body)).statusCode).toBe(202)
    expect((await post(app.app, body)).statusCode).toBe(202)
    expect(app.logger.warnLines.some((line) => line.message === 'guard-eviction')).toBe(false)
    await app.app.close()
  })
})

describe('AC-120 / FR-121: the guard throwing keeps the shipped fault path', () => {
  it('logs dropped(internal), counts a failure, and answers 202 accepted:false', async () => {
    const body = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp({
      guard: {
        evaluate: () => {
          throw new Error('guard exploded')
        },
      },
    })
    const response = await post(app.app, body)
    expect(response.statusCode).toBe(202)
    expect(response.json()).toEqual({ accepted: false })
    expect(app.requests).toHaveLength(0)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'dropped(internal)',
      reason: 'unhandled-error',
      upstream_status: null,
    })
    expect(app.tracker.snapshot().consecutive_forward_failures).toBe(1)
    await app.app.close()
  })
})
```

Add to the imports at the top of the file:

```ts
import { stubFetch } from './helpers/fetchStub.js'
import { timeoutError, unreachableError } from './helpers/fetchStub.js'
```

(If `timeoutError` / `unreachableError` are not exported from `tests/helpers/fetchStub.ts`, build the errors inline: `new Error('The operation was aborted')` for the timeout case and `new Error('connect ECONNREFUSED 127.0.0.1:80')` for the unreachable case — the forwarder classifies by `error.name === 'AbortError'` / message, so copy the exact shape `tests/app-forward.test.ts` already uses.)

- [x] **Step 2: Run**

```bash
npx vitest run tests/app-guard.test.ts
```

Expected: the AC-126 tests fail before Task 7's `retract()` wiring is in place and pass after it; if Task 7 is already committed, these should pass on first run — that is acceptable for coverage-only tests, but confirm each one fails when you comment out the corresponding guard call in `src/app.ts` (one line at a time), then restore it.

- [x] **Step 3: Commit**

```bash
git add tests/app-guard.test.ts
git commit -m "test: cover failed forwards, guard counters, and the guard fault path" -m "Plane: AUTOAGENT-4"
```

---

## Task 9: Clock-driven behavior at the HTTP boundary

Serves FR-103, FR-125, AC-103, AC-127, AC-129 — asserted through the real pipeline with the injected clock (`now` in `AppDeps`, `src/app.ts:22`), never with sleeps.

**Files:**

- Modify: `tests/app-guard.test.ts`

- [x] **Step 1: Write the tests**

Append to `tests/app-guard.test.ts`:

```ts
describe('AC-103 / AC-127 / AC-129: the injected clock', () => {
  it('forwards again once the quiet window has passed', async () => {
    const clock = fakeClock()
    const app = buildTestApp({ now: clock.now })
    const body = await fixtureText('plane-v2-delivery.json')
    await post(app.app, body)
    clock.advance(59_000)
    await post(app.app, withEventId(body, 'inside-window'))
    clock.advance(2_000)
    await post(app.app, withEventId(body, 'after-window'))
    expect(app.requests).toHaveLength(2)
    expect(app.logger.deliveries.filter((line) => line.reason === 'quiet-window')).toHaveLength(1)
    await app.app.close()
  })

  it('forwards the same event_id again after the dedup window', async () => {
    const clock = fakeClock()
    const app = buildTestApp({ now: clock.now })
    const body = await fixtureText('plane-v2-delivery.json')
    await post(app.app, body)
    clock.advance(86_400_000 + 1)
    await post(app.app, body)
    expect(app.requests).toHaveLength(2)
    await app.app.close()
  })

  it('a backward clock step closes the window and forgets the event', async () => {
    const clock = fakeClock()
    const app = buildTestApp({ now: clock.now })
    const body = await fixtureText('plane-v2-delivery.json')
    await post(app.app, body)
    clock.set(clock.nowMs() - 86_400_001)
    await post(app.app, body)
    expect(app.requests).toHaveLength(2)
    await app.app.close()
  })
})
```

- [x] **Step 2: Run**

```bash
npx vitest run tests/app-guard.test.ts
```

Expected: PASS. If the first test shows three forwards, the window is keyed on `entity_id` instead of `data.id` — check `extractIdentity` (`src/identity.ts`) before touching the app.

- [x] **Step 3: Commit**

```bash
git add tests/app-guard.test.ts
git commit -m "test: cover quiet window, dedup expiry, and clock skew through the pipeline" -m "Plane: AUTOAGENT-4"
```

---

## Task 10: Envelope coverage — label deliveries, unsupported shapes, fail-closed ids

Serves FR-122, FR-124, FR-126, AC-108, AC-109, AC-122, AC-125, AC-131.

**Files:**

- Create: `tests/fixtures/plane-v2-label-delivery.json`
- Modify: `tests/app-guard.test.ts`

- [x] **Step 1: Create the label fixture**

`tests/fixtures/plane-v2-label-delivery.json` — the shape the operator confirmed for a label change (Spec §17 V1). `entity_id` is the **label**, `data.id` is the **ticket**:

```json
{
  "version": "v2",
  "event_id": "4c1e0d9a-6b7f-4f0e-9a52-7d3b0c8e5a11",
  "delivery_id": "9f2d6b1c-5a44-4b7e-9c3f-2a81e7d0b644",
  "entity_id": "da2906b4-2183-48eb-b0d3-d445673f9940",
  "entity_type": "issue_label",
  "event": "workitem.updated",
  "previous_attributes": { "label_ids": [] },
  "data": {
    "id": "709afc6a-4b8a-4b66-9c74-0c05a62ae19c",
    "project_id": "36563f2b-b8d0-40dd-9511-ad776f387342",
    "name": "Wire the webhook handler",
    "label_ids": ["da2906b4-2183-48eb-b0d3-d445673f9940"],
    "created_by_id": "5718884f-b306-4c73-9799-9b4732abdeb7",
    "updated_by_id": "5718884f-b306-4c73-9799-9b4732abdeb7",
    "archived_at": null,
    "deleted_at": null
  }
}
```

Replace `event_id` / `delivery_id` with a captured value from the live instance if one is available before the PR; the ids only need to be unique UUIDs for the automated assertions.

- [x] **Step 2: Write the tests**

Append to `tests/app-guard.test.ts`:

```ts
describe('AC-125 / FR-124: label deliveries key on the ticket', () => {
  it('forwards a label delivery and holds a second event on the same ticket', async () => {
    const label = await fixtureText('plane-v2-label-delivery.json')
    const issue = await fixtureText('plane-v2-delivery.json')
    const app = buildTestApp()
    await post(app.app, label)
    expect(app.requests).toHaveLength(1)
    // Same ticket (data.id), different event_id: one user action, one run.
    await post(app.app, issue)
    expect(app.requests).toHaveLength(1)
    expect(app.logger.deliveries[1]).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'quiet-window',
      work_item_id: 'da2906b4-2183-48eb-b0d3-d445673f9940',
    })
    await app.app.close()
  })
})

describe('FR-122 / FR-126: envelope rules at the HTTP boundary', () => {
  it('AC-131: an entity_type outside the supported set is held back', async () => {
    const body = withEntityType(await fixtureText('plane-v2-delivery.json'), 'issue_comment')
    const app = buildTestApp()
    await post(app.app, body)
    expect(app.requests).toHaveLength(0)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'unsupported-shape',
    })
    await app.app.close()
  })

  it('AC-108 / AC-109: every unusable actor and ticket id is held back fail-closed', async () => {
    const cases: [string, Record<string, unknown>][] = [
      ['actor-unknown', { updated_by_id: null }],
      ['actor-unknown', { updated_by_id: 42 }],
      ['actor-unknown', { updated_by_id: '' }],
      ['actor-unknown', { updated_by_id: '   ' }],
      ['ticket-unknown', { id: null }],
      ['ticket-unknown', { id: 42 }],
      ['ticket-unknown', { id: '' }],
      ['ticket-unknown', { id: '   ' }],
    ]
    for (const [reason, dataOverride] of cases) {
      const app = buildTestApp()
      const response = await post(
        app.app,
        withData(await fixtureText('plane-v2-delivery.json'), dataOverride),
      )
      expect(response.statusCode, reason).toBe(202)
      expect(response.json(), reason).toEqual({ accepted: true })
      expect(app.requests, reason).toHaveLength(0)
      expect(app.logger.deliveries[0]?.reason, reason).toBe(reason)
      await app.app.close()
    }
  })

  it('FR-126: archived and deleted tickets are ordinary activity', async () => {
    const body = withData(await fixtureText('plane-v2-delivery.json'), {
      archived_at: '2026-12-01T00:00:00Z',
      deleted_at: null,
      previous_attributes: {},
    })
    const app = buildTestApp()
    await post(app.app, body)
    expect(app.requests).toHaveLength(1)
    await app.app.close()
  })
})

function withEntityType(body: string, entityType: string): string {
  const payload = JSON.parse(body) as Record<string, unknown>
  payload.entity_type = entityType
  return JSON.stringify(payload)
}

function withData(body: string, override: Record<string, unknown>): string {
  const payload = JSON.parse(body) as { data: Record<string, unknown> }
  Object.assign(payload.data, override)
  return JSON.stringify(payload)
}
```

- [x] **Step 3: Run**

```bash
npx vitest run tests/app-guard.test.ts
```

Expected: PASS. The `work_item_id` assertion in the AC-125 test proves the log record still uses `entity_id` (shipped `deliveryIds()`) while the window uses `data.id` — if it reads the ticket id, `src/payload.ts:45` was changed and must be reverted (Spec §8).

- [x] **Step 4: Commit**

```bash
git add tests/fixtures/plane-v2-label-delivery.json tests/app-guard.test.ts
git commit -m "test: cover label deliveries, unsupported envelopes, and fail-closed identity" -m "Plane: AUTOAGENT-4"
```

---

## Task 11: Documentation

AGENTS.md requires updating docs that reference changed behavior. The shipped spec's own text is now partly superseded — §17 "Doc updates required" lists exactly what to change.

**Files:**

- Modify: `README.md` (env table `:31-44`, `/healthz` row `:21`)
- Modify: `compose/plane-webhook-handler.yml` (env block `:22-34`)
- Modify: `Doc/12-8-2026_plane-openhands-webhook-handler/Spec.md`
- Modify: `Doc/plane-webhook-ingestion.md`
- Modify: `Doc/12-9-2026_webhook-handler-deduplication/PLAN.md` (check off steps)

- [x] **Step 1: README**

Add four rows to the environment table, matching the existing column style:

| Variable                 | Default                                | Notes                                                                                                                                |
| ------------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `QUIET_WINDOW_MS`        | `60000`                                | Per-ticket quiet window, 1000–600000. The first eligible change on a ticket forwards; later changes inside the window are held back. |
| `DEDUP_TTL_MS`           | `86400000`                             | How long a seen `event_id` is remembered, 60000–604800000. Must be ≥ `QUIET_WINDOW_MS`.                                              |
| `GUARD_MAX_ENTRIES`      | `10000`                                | Cap on the seen-event map, 1–100000. Oldest entries are evicted first and the eviction is logged.                                    |
| `SUPPRESSED_ACCOUNT_IDS` | `1658d4fd-883a-48d0-9772-2130945bc2c2` | Comma-separated Plane user ids whose changes never start automation. Set it to empty to disable suppression.                         |

Update the `/healthz` row to say the body also carries the `guard` counters object, and add one short paragraph under the behavior section:

> The handler remembers, in process memory only, which `event_id`s it has already acted on and which tickets have an open quiet window. State is lost on restart, which is safe: OpenHands deduplicates by `event_id`. Run one replica — two replicas would each keep their own memory and could start two runs for one change.

- [x] **Step 2: Compose file**

Add to the env block, keeping the existing style (no secrets, plain strings):

```yaml
QUIET_WINDOW_MS: '60000'
DEDUP_TTL_MS: '86400000'
GUARD_MAX_ENTRIES: '10000'
SUPPRESSED_ACCOUNT_IDS: '1658d4fd-883a-48d0-9772-2130945bc2c2'
```

Do not add a volume or tmpfs for guard state (FR-116): the container stays read-only with no volumes, which is what AC-118 re-checks.

- [x] **Step 3: Shipped spec carve-outs**

In `Doc/12-8-2026_plane-openhands-webhook-handler/Spec.md`, add a dated amendment note (do not rewrite history) at each of:

- FR-012 and §10 — "In-process guard state (seen events, ticket windows) is permitted by `Doc/12-9-2026_webhook-handler-deduplication/Spec.md` FR-116. No database, file, volume, queue, or external cache."
- §13 / §14 — "The handler is now stateful. Single instance is a correctness requirement: two replicas hold separate memories."
- FR-010 / §15 — health body gains the nested `guard` object.
- FR-014 — "Superseded by the guard (`src/guard.ts`); the allow-everything placeholder is removed."
- AC-013 — "Superseded: an unusable `event_id` is now held back as `event-id-unusable`."
- AC-016 — keep the read-only/no-volume posture; narrow its "proving FR-012" wording.
- §3 Non-Goals and any `AUTOAGENT-1` reference — mark cancelled (N10).

- [x] **Step 4: Ingestion doc**

In `Doc/plane-webhook-ingestion.md`, record: the live subscription is `version: "v2"`, `scopes: ["workitem.updated","workitem.created"]`, `rich_filters: {"assignee_id__in": "1658d4fd-883a-48d0-9772-2130945bc2c2"}`; the guard reads `data.id` for the ticket (not `entity_id`, which is the label id on `issue_label` deliveries) and `data.updated_by_id` for the actor (`data.created_by_id` only for `workitem.created`); Shape-B deliveries are held back as `unsupported-shape`.

- [x] **Step 5: Commit**

```bash
git add README.md compose/plane-webhook-handler.yml Doc
git commit -m "docs: document guard settings, health counters, and single-replica requirement" -m "Plane: AUTOAGENT-4"
```

---

## Task 12: Verification gates, QA review, PR

Every gate in AGENTS.md, in order. Do not open the PR until all pass.

- [ ] **Step 1: Coverage ≥ 85 on every metric**

```bash
npm run coverage
```

Expected: all tests pass; lines, functions, branches, and statements each ≥ 85. If a guard branch is uncovered, add the case rather than excluding the file.

- [ ] **Step 2: Lint, including `complexity: 10`**

```bash
npm run lint
```

Expected: no errors. If `classify` or `hold` trips `complexity`, extract the identity preconditions into a `precondition(identity)` helper — do not raise the limit.

- [ ] **Step 3: Prettier over the whole project, then re-check**

```bash
npm run format
npm run format:check
```

Expected: clean.

- [ ] **Step 4: Dependency audit (only if dependencies changed — they should not)**

```bash
npm audit --audit-level=high
```

Expected: no high-severity findings. This plan adds no dependencies; if `npm audit` reports new ones, something unintended was installed.

- [ ] **Step 5: Rebase and confirm the commit shape**

```bash
git fetch origin
git rebase origin/main
git log --oneline origin/main..HEAD
```

Expected: conventional commits, each with `Plane: AUTOAGENT-4` in the body, one per PR per AGENTS.md (squash on merge if the branch history is finer-grained than that).

- [ ] **Step 6: Independent QA review (required by AGENTS.md before the PR)**

Run the `qa-review` skill with a reviewer that did not build this. Give it:

- the acceptance criteria: `Doc/12-9-2026_webhook-handler-deduplication/Spec.md` §18 (AC-101…AC-131)
- the diff: `git diff origin/main...HEAD`
- the test files: `tests/guard.test.ts`, `tests/app-guard.test.ts`, `tests/identity.test.ts`, `tests/config.test.ts`, `tests/logging.test.ts`, and the amended shipped tests

Its job is to disprove correctness. Try at least: two deliveries of one `event_id` racing through one app instance; a redelivery immediately after a failed forward; a label delivery and an issue delivery for the same ticket in either order; `SUPPRESSED_ACCOUNT_IDS` set to the human's own id; `GUARD_MAX_ENTRIES: 1`; a clock stepped backwards between two deliveries; a `quiet-window` line checked for `window_expires_at` and `trigger_event_id`; an unauthenticated POST checked for zero guard state.

Every `critical` and `high` finding is resolved or explicitly accepted in writing.

- [ ] **Step 7: Deployment check (AC-118)**

```bash
docker compose -f compose/plane-webhook-handler.yml up --build -d
curl -s localhost:8080/healthz
docker compose -f compose/plane-webhook-handler.yml down
```

Expected: the container starts with the read-only root filesystem and no volumes, `/healthz` returns the body including the `guard` object, and the container is healthy.

- [ ] **Step 8: Open the PR**

```bash
gh pr create --fill
```

In the PR description, list the QA findings count, resolved count, and accepted risks, and flag the §17 breaking changes to shipped AC-009, AC-013, AC-018, and FR-014 — the developer already confirmed them with "I UNDERSTAND — this is a breaking change."

- [ ] **Step 9: After merge, remove the worktree**

```bash
cd /c/Users/levon/Documents/Repos/Plane-Webhook-Helper
git worktree remove ../Plane-Webhook-Helper--feat-webhook-dedup
```

---

## Traceability

| Acceptance criterion                                                   | Task                                                                   |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| AC-101, AC-105, AC-108, AC-109, AC-122, AC-123, AC-124, AC-127, AC-131 | 3 (guard unit), 7 and 10 (HTTP level)                                  |
| AC-102, AC-103, AC-104, AC-106, AC-107, AC-111, AC-125, AC-130         | 4 (guard unit), 6 (log fields), 9 and 10 (HTTP level)                  |
| AC-110, AC-112, AC-113, AC-114                                         | 7                                                                      |
| AC-115, AC-116                                                         | 5 (guard unit), 8 (HTTP level)                                         |
| AC-117                                                                 | 1                                                                      |
| AC-118                                                                 | 12 Step 7                                                              |
| AC-119                                                                 | 7                                                                      |
| AC-120                                                                 | 7 and 8                                                                |
| AC-121                                                                 | 12 Steps 1-3 (automated half); manual half needs a live Plane instance |
| AC-126, AC-128, AC-129                                                 | 4 and 8, 7, 9                                                          |

---

## Execution notes (deviations from the plan, 2026-12-09)

Found while executing. Each is a plan bug, not a spec change — the spec behaviour
is unchanged in every case.

1. **`rangedInt` had to parse the number itself** (Task 1). Delegating to
   `optionalInt` made `GUARD_MAX_ENTRIES: '0'` fail with _"must be a positive
   integer"_ instead of the range message the spec pins (AC-117). Fixed in
   `src/config.ts` by parsing and range-checking in one place.
2. **`SUPPORTED_EVENTS` / `SUPPORTED_ENTITY_TYPES` are now load-bearing** (Task 3).
   The plan left them as unused exports; the shape check uses them instead of
   duplicating the string literals.
3. **`retract does not close a window another event owns`** (Task 4). The plan's
   test re-used `event_id: 'e3'` for a second, different ticket, which the guard
   correctly answers `duplicate-event`. Needs a fresh `event_id` (`'e4'`).
4. **Cap and counter expectations under-counted the quiet window** (Task 5). With
   one ticket and no clock movement, every delivery after the first is a
   `quiet-window` hold, so the plan's expected `held` / `evictions` numbers were
   wrong. Tests now advance the clock past `quietWindowMs` between events.
   `TICKET_C` was added to `tests/helpers/v2payload.ts` for the eviction case.
5. **`Guard` needs `snapshot`** (Task 7). `src/app.ts` reads `guard.snapshot()` for
   the health body, so the seam interface carries it; test doubles use the new
   `emptyGuardSnapshot()` helper.
6. **`v2()` test helper hit `complexity: 12`** once `entity_type` was added
   (AGENTS.md caps complexity at 10, and the limit was not raised). Refactored to
   `resolve(value, fallback)` + `setIfPresent(target, key, value)`.
7. **AC-126 expected `consecutive_forward_failures: 1`** (Task 8). Both posts reach
   the upstream and both fail, so the counter is 2.
8. **The HTTP-level cap test could never evict** (Task 8). One event_id writes one
   seen entry, and a same-ticket re-delivery is caught by the quiet window, not the
   seen store. Rewritten with `quietWindowMs: 0` and three distinct event ids.
9. **AC-125 asserted the wrong `work_item_id`** (Task 10). That field comes from
   `entity_id` (`src/payload.ts:52`), so the label delivery logs the label id. The
   test now asserts both records, which proves the log field is entity-based while
   the window keys on `data.id`.
10. **Pre-existing build break in `src/server.ts:18`** (baseline `3c1aeb3`): the
    `fetchImpl` adapter returns a native `Response`, which is not assignable to
    `UpstreamResponse` (`Headers` vs `Record<string, string>`). `npm run check`
    never runs `tsc`, so CI is green; the Dockerfile's `RUN npm run build` fails.
    Fixed on this branch so the AC-118 container check can run.

### QA review fixes (2026-12-09, after Task 12 Step 6)

The independent QA review (0 critical, 2 high, 5 medium, 4 low) found:

1. **HIGH-1 — `windows` grew without bound.** A window was reclaimed only when a
   delivery arrived for that same ticket, so the map converged on one entry per
   ticket ever touched, contradicting Spec §13. `evaluate` now calls
   `sweepWindows(nowMs)` first, which drops expired and future-dated windows;
   `windowFor` lost its now-unreachable expiry branch. Pinned by a `debugWindows()`
   assertion plus a test that the sweep never closes an open window.
2. **HIGH-2 — a follow-on delivery held by a window whose forward then fails is not
   replayed.** Accepted, not fixed: the ack-`202`-on-failure contract is shipped
   behaviour and Plane retries on status code, not body, so `accepted:false` buys
   nothing. Recorded as a row in Spec §14 and pinned by a test that the next edit
   on that ticket does forward.
3. **MED-1 — the `event_id` length rule disagreed between layers.** `asEventId`
   trimmed before measuring, so a padded 261-char id passed the guard while
   `eventIdProblem` in `src/payload.ts:29` still warned `event_id-too-long` and
   OpenHands rejected the forwarded value. Length is now measured on the raw value
   in both places.
4. **MED-2 — eviction followed Map insertion order, not `first_seen_at`** (AC-115).
   The old comment's premise was false: an entry deleted as expired is re-inserted
   at the tail with its older stamp. `enforceCap` now sorts by `firstSeenAtMs`.
5. **MED-3 — the oversized-`413` row of AC-128 had no guard-state assertion.** Added
   (cap set to the fixture length so the same body is acceptable afterwards).
6. **MED-4 — AC-111's "absent, not null" was asserted only at logger level with a
   hand-built record.** Added app-level `not.toHaveProperty` assertions on a
   `duplicate-event` line.
7. **MED-5 — the `fetch` header flattening was untested** (`src/server.ts` is
   excluded from coverage). Extracted to `src/fetch-adapter.ts` with two tests; a
   regression there silently skips the `content-length` guard in
   `src/forwarder.ts:173`.
8. **LOW-1** — runbook note added to `Doc/plane-webhook-ingestion.md`.
   **LOW-2** — `emptyGuardSnapshot` moved from `src/guard.ts` to
   `tests/helpers/guardSnapshot.ts`. **LOW-3** — accepted: a guard fault counting
   as a forward failure is what AC-120 specifies. **LOW-4** — partially covered by
   the MED-4 assertions; the hold-line key set stays unpinned by design.

After the fixes: 210 tests, coverage 96.82 statements / 96.06 branches / 96.47
functions / 97.38 lines, `tsc --noEmit` clean, lint clean.
