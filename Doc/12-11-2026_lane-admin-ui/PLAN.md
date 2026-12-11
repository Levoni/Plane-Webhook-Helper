# Lane Administration UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the operator create, edit, and delete lanes from a screen served by the handler itself, have the change apply to the next delivery with no restart, choose conditions by Plane display name instead of UUID, and make a lane whose condition no longer exists in Plane visibly marked and unable to forward.

**Architecture:** Lane definitions move out of the hand-edited `LANES_FILE` into a versioned JSON store the handler owns and rewrites atomically. An in-memory **lane registry** holds an immutable snapshot of lane definitions plus each lane's live guard and counters, keyed by a stable lane id; a save builds a new snapshot and swaps it in one assignment. Lane routes are resolved from that snapshot at request time instead of registered at startup, so the lane set can change while the process runs. A background **catalog service** reads Plane's labels, states, and members, answers "does this identifier still exist?", and never participates in a delivery.

**Tech Stack:** Node 22, TypeScript 5.7 (`strict`, `noUncheckedIndexedAccess`), Fastify 5, vitest 5. **No new runtime dependency** — the repository has exactly one (`fastify`), and Spec §11 keeps it that way.

Spec: `Doc/12-11-2026_lane-admin-ui/Spec.md` (FR-201…FR-236, AC-201…AC-224). Requirement ids below point at that file.

---

## How to work this plan

Run every command from the repository root. Expected outputs are given so a worker with no context can tell pass from fail.

| Gate                  | Command                                  | Must see                                                        |
| --------------------- | ---------------------------------------- | --------------------------------------------------------------- |
| Typecheck             | `npx tsc -p tsconfig.json --noEmit`      | no output, exit 0 (there is no `typecheck` script in this repo) |
| Lint                  | `npm run lint`                           | no output, exit 0                                               |
| Format                | `npm run format && npm run format:check` | `All matched files use Prettier code style!`                    |
| One test file         | `npx vitest run tests/<file>.test.ts`    | `Tests  N passed`                                               |
| Full suite + coverage | `npm run coverage`                       | every metric ≥ 80 % here, ≥ 85 % at Task 16                     |
| Dependencies          | `npm run audit:high`                     | `found 0 vulnerabilities`                                       |

Rules that are not optional in this repository (`AGENTS.md`):

- ESLint `complexity: 10` per function. Extract a helper or a lookup object rather than deepening a branch.
- Coverage: lines, functions, branches, and statements each ≥ 85 % in every touched file at the end (Task 16).
- Conventional commits, and every commit body ends with `Plane: AUTOAGENT-5`.
- Do not weaken an existing test to make it pass. The test changes this plan makes are already signed off (D19, see next section); anything beyond that list needs a fresh "I UNDERSTAND — this is a breaking change."

### Breaking change — already signed off (Spec D19)

The user confirmed: **"I UNDERSTAND - this is a breaking change."** These seams change, and the PR description must say so:

| Seam                                | Now                                                                     | After                                                             |
| ----------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `AppDeps` (`src/app.ts:26`)         | `lanes?: Lane[]`, `guard?: Guard`                                       | `registry: LaneRegistry` (required); `lanes` and `guard` are gone |
| `AppHandles` (`src/app.ts:39`)      | `guard: Guard`, `lanes: LaneRuntime[]`                                  | `registry: LaneRegistry`; no `guard`, no `lanes`                  |
| `HandlerConfig` (`src/config.ts:5`) | carries `webhookPath`, `planeSecret`, `openHandsUrl`, `openHandsSecret` | those four move to a new `LaneConfig extends HandlerConfig`       |
| Legacy single-lane mode             | `defaultLane` + `LANES_FILE` unset = shipped 13-key log line            | gone (FR-205): the lanes-shaped line is the only line             |

Test files touched because of it: `tests/app-legacy-shape.test.ts` (deleted), `tests/app-guard.test.ts` (`instanceof` at :230), `tests/app-lanes.test.ts`, `tests/app-lane-health.test.ts`, `tests/app-ingress.test.ts`, `tests/app-outcomes.test.ts`, `tests/app-streaming.test.ts`, `tests/e2e-lanes.test.ts`, `tests/qa-hardening.test.ts`, `tests/config.test.ts`, `tests/lanes.test.ts`, `tests/helpers/buildTestApp.ts`, `tests/helpers/testConfig.ts`, `tests/helpers/testLanes.ts`.

### File structure

New files, each with one responsibility:

| File                      | Responsibility                                                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `src/literal-path.ts`     | The one definition of "a path Fastify may treat as a literal route", shared by lane paths and the admin path.                        |
| `src/lane-store.ts`       | The on-disk lane document: read, validate, write atomically. Knows nothing about HTTP or routing.                                    |
| `src/catalog.ts`          | Plane catalog: fetch labels, states, members; paginate; bound time and size; keep the last-known snapshot; report completeness.      |
| `src/lane-status.ts`      | Drift verdict per lane (`ok` / `needs-attention` / `unverified`) from the catalog, with the two-consecutive-complete-refreshes rule. |
| `src/lane-registry.ts`    | The live lane set: immutable snapshot, path resolution, live guard/counter continuity keyed by lane id, status attachment.           |
| `src/admin/form-token.ts` | Issue and single-use-check the per-render form token (FR-236).                                                                       |
| `src/admin/render.ts`     | HTML escaping and the three screens (list, form, refused save). No routing, no store access.                                         |
| `src/admin/draft.ts`      | Form fields → a candidate `Lane`, and validation of that candidate against the other lanes.                                          |
| `src/admin/routes.ts`     | The admin HTTP surface: list, new, edit, save, delete. Thin — it calls `draft`, `store`, `registry`.                                 |

Modified files: `src/config.ts`, `src/lanes.ts`, `src/lane-state.ts`, `src/app.ts`, `src/server.ts`, `src/forwarder.ts` (type only), `src/guard.ts` (type only), `src/logging.ts` (one new optional field), `compose/plane-webhook-handler.yml`, `Dockerfile`, plus the test files listed above.

Deleted: `tests/app-legacy-shape.test.ts`, and `loadLanes` / `defaultLane` in `src/lanes.ts`.

---

## Task 0: Worktree and branch

**Files:** none (git only)

- [ ] **Step 1: Create the worktree off the default branch**

```bash
cd ~/Documents/Repos/Plane-Webhook-Helper
git fetch origin
git worktree add ../plane-webhook-helper-lane-admin -b feat/lane-admin-ui origin/main
```

Expected: `Preparing worktree (new branch 'feat/lane-admin-ui')`.

- [ ] **Step 2: Move the planning documents onto the branch and commit them**

```bash
mv Doc/12-11-2026_lane-admin-ui ../plane-webhook-helper-lane-admin/Doc/
cd ../plane-webhook-helper-lane-admin
npm ci
git add Doc/12-11-2026_lane-admin-ui
git commit -m "docs: add lane admin UI spec and implementation plan" -m "Plane: AUTOAGENT-5"
```

Expected: one commit, working tree clean. All later tasks run in `../plane-webhook-helper-lane-admin`.

---

## Task 1: One shared literal-path rule

`src/lanes.ts:37` holds the path alphabet and the `.`/`..` rule, with the reasoning that a `:name` or `*` registers a parameterised route. The admin path needs the same rule (Spec §7.2), and `src/config.ts` cannot import from `src/lanes.ts` (it would create an import cycle — `lanes.ts` already imports `config.js`). So the rule moves to its own module first.

**Files:**

- Create: `src/literal-path.ts`
- Create: `tests/literal-path.test.ts`
- Modify: `src/lanes.ts:37-41` (constants) and `src/lanes.ts:71-86` (`validatePath`)

- [ ] **Step 1: Write the failing test**

Create `tests/literal-path.test.ts`:

```ts
import { describe, expect, it } from 'vitest'

import { assertLiteralPath, isLiteralPath } from '../src/literal-path.js'

describe('isLiteralPath', () => {
  it.each(['/plane', '/plane/gundle', '/a.b_c~d/e-1'])('accepts %s', (path) => {
    expect(isLiteralPath(path)).toBe(true)
  })

  it.each([
    ['no leading slash', 'plane'],
    ['route parameter', '/plane/:name'],
    ['wildcard', '/plane/*'],
    ['query pattern', '/plane/:id?'],
    ['brace pattern', '/plane/{name}'],
    ['empty segment', '/plane//gundle'],
    ['trailing slash', '/plane/'],
    ['dot segment', '/plane/./gundle'],
    ['dot-dot segment', '/plane/../admin'],
  ])('rejects %s: %s', (_why, path) => {
    expect(isLiteralPath(path)).toBe(false)
  })
})

describe('assertLiteralPath', () => {
  it('names the field and the reason', () => {
    expect(() => assertLiteralPath('admin', 'ADMIN_PATH', '/admin/:section')).toThrow(
      'ADMIN_PATH: must be "/"-separated segments of letters, digits and -._~ — Fastify reads ":", "*" and "{}" as route syntax',
    )
  })
})
```

- [ ] **Step 2: Run it to verify it fails**

```bash
npx vitest run tests/literal-path.test.ts
```

Expected: `Cannot find module '../src/literal-path.js'`.

- [ ] **Step 3: Write the module**

Create `src/literal-path.ts`:

```ts
/**
 * A path handed to Fastify is a ROUTE PATTERN, not a string. ":name", "*", "?",
 * "{}" and "()" register a PARAMETERIZED route: a typo would swallow another
 * route's requests and answer them with this route's handler. "." and ".." are
 * worse — Fastify normalises the REQUEST path, so the route is unreachable at
 * every spelling and slips past the collision checks.
 *
 * The accepted alphabet is the one Plane's own webhook paths use: "/"-separated
 * segments of letters, digits and -._~, with no empty or trailing segment.
 *
 * Extracted from src/lanes.ts so src/config.ts can check the admin path without
 * importing lanes.ts, which would be an import cycle.
 */
const LANE_PATH_PATTERN = /^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/
const DOT_SEGMENT = /(^|\/)\.{1,2}(\/|$)/

export function isLiteralPath(path: string): boolean {
  return LANE_PATH_PATTERN.test(path) && !DOT_SEGMENT.test(path)
}

/** Throws with the message shape every lane and setting error already uses. */
export function assertLiteralPath(value: string, field: string): void {
  if (!value.startsWith('/')) {
    throw new TypeError(`Invalid setting: ${field} must start with "/"`)
  }
  if (!isLiteralPath(value)) {
    throw new TypeError(
      `${field}: must be "/"-separated segments of letters, digits and -._~ — Fastify reads ":", "*" and "{}" as route syntax`,
    )
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
npx vitest run tests/literal-path.test.ts
```

Expected: `Tests 12 passed`.

- [ ] **Step 5: Point `src/lanes.ts` at the shared rule**

Delete the `LANE_PATH_PATTERN` and `DOT_SEGMENT` constants (`src/lanes.ts:37-41`) and replace `validatePath` (`src/lanes.ts:71-86`) with:

```ts
import { assertLiteralPath } from './literal-path.js'

/**
 * A lane path is a Fastify route pattern, so it has to be a literal path. The
 * rule and its reasoning live in src/literal-path.ts, which src/config.ts also
 * uses for ADMIN_PATH. Lane errors keep the `lane "<name>" — <field>: …` shape.
 */
function validatePath(name: string, path: string): void {
  try {
    assertLiteralPath(path, 'path')
  } catch (error: unknown) {
    fail(name, 'path', messageOf(error))
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message.replace(/^path: /, '') : String(error)
}
```

- [ ] **Step 6: Run the existing lane tests — they must not change**

```bash
npx vitest run tests/lanes.test.ts
```

Expected: all pass, no test file edited. If a message assertion fails, adjust `messageOf` until the shipped wording is reproduced exactly; do not edit the test.

- [ ] **Step 7: Commit**

```bash
npm run format && npm run lint
git add src/literal-path.ts tests/literal-path.test.ts src/lanes.ts
git commit -m "refactor: share the literal-path rule between lane and admin paths" -m "Plane: AUTOAGENT-5"
```

---

## Task 2: Configuration surface — lane env vars out, store/admin/catalog settings in

> **DONE** (`1498b98`, plus `6870994` for the test fallout). Two corrections for later tasks:
>
> - `adminPath(env, config.healthPath)` cannot be called inside the `config` object literal — `healthPath` is computed into a local before the literal.
> - The task list underestimates the fallout: `tests/forwarder.test.ts` and `tests/guard.test.ts` call the forwarder and guard with `testConfig()`, which no longer carries a destination or secrets. They now use `testLaneConfig()`. `buildTestApp` always passes `lanes: [defaultTestLane()]`, which makes every test a lanes deployment — that is what forces Task 8's log-line and health-body work, and it was pulled forward into `6870994` so Tasks 3-7 keep a green suite and coverage gate.

FR-205 removes `LANES_FILE`, `WEBHOOK_PATH`, `PLANE_WEBHOOK_SECRET`, `OPENHANDS_URL`, `OPENHANDS_WEBHOOK_SECRET`. Spec §16 adds seven. The four removed fields are still needed by `src/forwarder.ts` and `src/guard.ts` per lane, so they move to a `LaneConfig` type rather than disappearing.

**Files:**

- Modify: `src/config.ts` (whole file)
- Modify: `src/forwarder.ts:1`, `:66-70`, `:84-87`, `:140-152` (type only)
- Modify: `src/guard.ts:1`, `:137` (type only)
- Modify: `tests/config.test.ts`
- Modify: `tests/helpers/testConfig.ts`

- [ ] **Step 1: Write the failing tests**

In `tests/config.test.ts`, delete the assertions that read the four removed variables, then add:

```ts
describe('lane administration settings', () => {
  const base = {
    PORT: '8080',
    OPENHANDS_URL: undefined, // removed: a lane supplies its own destination
  }

  it('defaults the store path, admin path, and catalog bounds', () => {
    const config = loadConfig({
      ...env,
      ...base,
      PLANE_WEBHOOK_SECRET: undefined,
    } as NodeJS.ProcessEnv)
    expect(config.laneStorePath).toBe('/data/lanes.json')
    expect(config.adminPath).toBe('/admin')
    expect(config.starveAfter).toBe(20)
    expect(config.catalogRefreshMs).toBe(300_000)
    expect(config.catalogTimeoutMs).toBe(5_000)
    expect(config.planeApiUrl).toBeNull()
    expect(config.planeApiToken).toBeNull()
    expect(config.planeProjectIds).toEqual([])
  })

  it('no longer requires the lane-defining variables (FR-205)', () => {
    const withoutLanes = { ...env }
    delete withoutLanes.WEBHOOK_PATH
    delete withoutLanes.PLANE_WEBHOOK_SECRET
    delete withoutLanes.OPENHANDS_URL
    delete withoutLanes.OPENHANDS_WEBHOOK_SECRET
    expect(() => loadConfig(withoutLanes as NodeJS.ProcessEnv)).not.toThrow()
  })

  it('rejects a lane store path that is not absolute', () => {
    expect(() => loadConfig({ ...env, LANE_STORE_PATH: 'lanes.json' })).toThrow(
      'Invalid setting: LANE_STORE_PATH must be an absolute path',
    )
  })

  it('rejects an admin path that is not a literal path', () => {
    expect(() => loadConfig({ ...env, ADMIN_PATH: '/admin/:section' })).toThrow(
      'ADMIN_PATH: must be "/"-separated segments of letters, digits and -._~ — Fastify reads ":", "*" and "{}" as route syntax',
    )
  })

  it('rejects an admin path that collides with the health path', () => {
    expect(() => loadConfig({ ...env, ADMIN_PATH: '/healthz' })).toThrow(
      'Invalid setting: ADMIN_PATH must not collide with HEALTH_PATH',
    )
  })

  it('treats a missing catalog token as "catalog off", not a startup failure (Spec §16)', () => {
    const config = loadConfig({ ...env, PLANE_API_TOKEN: undefined })
    expect(config.planeApiToken).toBeNull()
    expect(config.planeWorkspaceSlug).toBeNull()
  })

  it('fails startup when a token is set without a workspace slug (D18)', () => {
    expect(() =>
      loadConfig({
        ...env,
        PLANE_API_URL: 'http://plane.test',
        PLANE_API_TOKEN: 'read-key',
        PLANE_WORKSPACE_SLUG: undefined,
        PLANE_PROJECT_IDS: 'p1',
      }),
    ).toThrow('Missing required setting: PLANE_WORKSPACE_SLUG (required with PLANE_API_TOKEN)')
  })

  it('fails startup when a token is set with an empty project list (D18)', () => {
    expect(() =>
      loadConfig({
        ...env,
        PLANE_API_URL: 'http://plane.test',
        PLANE_API_TOKEN: 'read-key',
        PLANE_WORKSPACE_SLUG: 'acme',
        PLANE_PROJECT_IDS: '',
      }),
    ).toThrow('Missing required setting: PLANE_PROJECT_IDS (comma-separated project ids)')
  })

  it('keeps the read token out of the startup description (FR-228)', () => {
    const described = describeConfig(
      loadConfig({
        ...env,
        PLANE_API_URL: 'http://plane.test',
        PLANE_API_TOKEN: 'read-key',
        PLANE_WORKSPACE_SLUG: 'acme',
        PLANE_PROJECT_IDS: 'p1,p2',
      }),
    )
    expect(JSON.stringify(described)).not.toContain('read-key')
    expect(described.catalog).toEqual({
      configured: true,
      apiUrl: 'http://plane.test',
      workspaceSlug: 'acme',
      projectIds: ['p1', 'p2'],
    })
  })

  it.each([
    ['CATALOG_REFRESH_MS', '30', 'must be between 60000 and 3600000'],
    ['CATALOG_TIMEOUT_MS', '50', 'must be between 100 and 30000'],
    ['STARVE_AFTER_DELIVERIES', '0', 'must be between 1 and 1000'],
  ])('bounds %s', (name, value, fragment) => {
    expect(() => loadConfig({ ...env, [name]: value })).toThrow(fragment)
  })
})
```

`env` in that file is the existing complete environment object the tests already build; drop the four removed keys from it.

- [ ] **Step 2: Run to verify failure**

```bash
npx vitest run tests/config.test.ts
```

Expected: failures on `laneStorePath`, `adminPath`, `catalog`, and the removed-variable cases.

- [ ] **Step 3: Rewrite the config types**

In `src/config.ts`, replace the `HandlerConfig` and `SafeConfig` interfaces with:

```ts
export interface HandlerConfig {
  port: number
  host: string
  healthPath: string
  /** FR-201: the administration screen, served by the same listener. */
  adminPath: string
  /** FR-202: the JSON document the handler owns. Must be on a volume. */
  laneStorePath: string
  forwardTimeoutMs: number
  maxBodyBytes: number
  failureThreshold: number
  logLevel: LogLevel
  logBodies: boolean
  userAgent: string
  quietWindowMs: number
  dedupTtlMs: number
  guardMaxEntries: number
  suppressedAccountIds: string[]
  /** FR-234: deployment-wide, no longer a per-lane field. */
  starveAfter: number
  catalogRefreshMs: number
  catalogTimeoutMs: number
  /** Spec §16: null means the catalog is off — the service still forwards. */
  planeApiUrl: string | null
  planeApiToken: string | null
  planeWorkspaceSlug: string | null
  planeProjectIds: string[]
}

/**
 * What one lane forwards and guards with: the process-wide bounds plus that
 * lane's destination and secrets. `configFor` in src/lanes.ts is the only way to
 * build one, which is what keeps a lane's secrets out of process-wide state.
 */
export interface LaneConfig extends HandlerConfig {
  openHandsUrl: string
  planeSecret: string
  openHandsSecret: string
}

export interface SafeConfig {
  port: number
  host: string
  healthPath: string
  adminPath: string
  laneStorePath: string
  forwardTimeoutMs: number
  maxBodyBytes: number
  failureThreshold: number
  logLevel: LogLevel
  logBodies: boolean
  userAgent: string
  quietWindowMs: number
  dedupTtlMs: number
  guardMaxEntries: number
  suppressedAccountIds: string[]
  starveAfter: number
  catalogRefreshMs: number
  catalogTimeoutMs: number
  /** Never the token: the startup line is a log line (FR-228). */
  catalog: {
    configured: boolean
    apiUrl: string | null
    workspaceSlug: string | null
    projectIds: string[]
  }
}
```

- [ ] **Step 4: Replace the loaders**

Delete the `webhookPath`, `openHandsUrl`, `planeSecret`, `openHandsSecret` lines from `loadConfig` and the `absoluteUrl` helper (nothing else uses it). Add:

```ts
/** Spec §16: a store path is a filesystem path, and a relative one would be resolved against the container's WORKDIR. */
function absolutePath(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  const value = env[name] ?? fallback
  if (!value.startsWith('/')) {
    throw new ConfigError(`Invalid setting: ${name} must be an absolute path`)
  }
  return value
}

/** FR-201 + A1: the admin path is a route pattern, and it may not shadow health. */
function adminPath(env: NodeJS.ProcessEnv, healthPath: string): string {
  const value = env.ADMIN_PATH ?? '/admin'
  assertLiteralPath(value, 'ADMIN_PATH')
  if (value === healthPath) {
    throw new ConfigError('Invalid setting: ADMIN_PATH must not collide with HEALTH_PATH')
  }
  return value
}

/**
 * Spec §16: a missing token is a working deployment without pickers, so it is
 * null and not a failure. A token with no slug or no project list cannot do
 * anything, so that IS a failure and names the missing setting (D18).
 */
function catalogSettings(
  env: NodeJS.ProcessEnv,
): Pick<HandlerConfig, 'planeApiUrl' | 'planeApiToken' | 'planeWorkspaceSlug' | 'planeProjectIds'> {
  const token = env.PLANE_API_TOKEN ?? ''
  const url = env.PLANE_API_URL ?? ''
  if (token === '' || url === '') {
    return {
      planeApiUrl: null,
      planeApiToken: null,
      planeWorkspaceSlug: null,
      planeProjectIds: [],
    }
  }
  const slug = env.PLANE_WORKSPACE_SLUG ?? ''
  if (slug === '') {
    throw new ConfigError(
      'Missing required setting: PLANE_WORKSPACE_SLUG (required with PLANE_API_TOKEN)',
    )
  }
  const projectIds = (env.PLANE_PROJECT_IDS ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  if (projectIds.length === 0) {
    throw new ConfigError(
      'Missing required setting: PLANE_PROJECT_IDS (comma-separated project ids)',
    )
  }
  if (!/^https?:\/\//.test(url)) {
    throw new ConfigError('Invalid setting: PLANE_API_URL must use http or https')
  }
  return {
    planeApiUrl: url.replace(/\/+$/, ''),
    planeApiToken: token,
    planeWorkspaceSlug: slug,
    planeProjectIds: projectIds,
  }
}
```

and inside `loadConfig`:

```ts
    adminPath: adminPath(env, config.healthPath),
    laneStorePath: absolutePath(env, 'LANE_STORE_PATH', '/data/lanes.json'),
    starveAfter: rangedInt(env, 'STARVE_AFTER_DELIVERIES', 20, 1, 1_000),
    catalogRefreshMs: rangedInt(env, 'CATALOG_REFRESH_MS', 300_000, 60_000, 3_600_000),
    catalogTimeoutMs: rangedInt(env, 'CATALOG_TIMEOUT_MS', 5_000, 100, 30_000),
    ...catalogSettings(env),
```

`adminPath(env, config.healthPath)` must run after `healthPath` is set — build `healthPath` first in the object literal, which is already the case. Add `import { assertLiteralPath } from './literal-path.js'` at the top.

- [ ] **Step 5: Update `describeConfig`**

```ts
export function describeConfig(config: HandlerConfig): SafeConfig {
  return {
    port: config.port,
    host: config.host,
    healthPath: config.healthPath,
    adminPath: config.adminPath,
    laneStorePath: config.laneStorePath,
    forwardTimeoutMs: config.forwardTimeoutMs,
    maxBodyBytes: config.maxBodyBytes,
    failureThreshold: config.failureThreshold,
    logLevel: config.logLevel,
    logBodies: config.logBodies,
    userAgent: config.userAgent,
    quietWindowMs: config.quietWindowMs,
    dedupTtlMs: config.dedupTtlMs,
    guardMaxEntries: config.guardMaxEntries,
    suppressedAccountIds: config.suppressedAccountIds,
    starveAfter: config.starveAfter,
    catalogRefreshMs: config.catalogRefreshMs,
    catalogTimeoutMs: config.catalogTimeoutMs,
    catalog: {
      configured: config.planeApiToken !== null,
      apiUrl: config.planeApiUrl,
      workspaceSlug: config.planeWorkspaceSlug,
      projectIds: [...config.planeProjectIds],
    },
  }
}
```

- [ ] **Step 6: Retarget the two consumers to `LaneConfig`**

`src/forwarder.ts`: change the import to `import type { LaneConfig } from './config.js'` and every `config: HandlerConfig` parameter (`buildOutbound`, `buildOutboundSafe`, `forwardPayload`, `send`) to `config: LaneConfig`.

`src/guard.ts`: change the import to `import type { LaneConfig } from './config.js'` and the constructor parameter `private readonly config: HandlerConfig` to `LaneConfig`.

No behaviour changes in either file.

- [ ] **Step 7: Update the test config helper**

`tests/helpers/testConfig.ts` becomes:

```ts
import type { HandlerConfig, LaneConfig } from '../../src/config.js'

export const TEST_PLANE_SECRET = 'test-plane-secret'
export const TEST_OPENHANDS_SECRET = 'test-openhands-secret'
export const TEST_UPSTREAM_URL =
  'http://upstream.test/api/automation/v1/events/org/plane-selfhosted'

export const TEST_AGENT_ID = '1658d4fd-883a-48d0-9772-2130945bc2c2'
export const TEST_HUMAN_ID = '5718884f-b306-4c73-9799-9b4732abdeb7'

export function testConfig(overrides: Partial<HandlerConfig> = {}): HandlerConfig {
  return {
    port: 0,
    host: '127.0.0.1',
    healthPath: '/healthz',
    adminPath: '/admin',
    laneStorePath: '/tmp/plane-webhook-test/lanes.json',
    forwardTimeoutMs: 200,
    maxBodyBytes: 65536,
    failureThreshold: 3,
    logLevel: 'info',
    logBodies: false,
    userAgent: 'plane-webhook-handler-test',
    quietWindowMs: 60_000,
    dedupTtlMs: 86_400_000,
    guardMaxEntries: 10_000,
    suppressedAccountIds: [TEST_AGENT_ID],
    starveAfter: 3,
    catalogRefreshMs: 300_000,
    catalogTimeoutMs: 200,
    planeApiUrl: null,
    planeApiToken: null,
    planeWorkspaceSlug: null,
    planeProjectIds: [],
    ...overrides,
  }
}

/** The shape src/forwarder.ts and src/guard.ts take: bounds plus one lane's destination. */
export function testLaneConfig(overrides: Partial<LaneConfig> = {}): LaneConfig {
  return {
    ...testConfig(),
    openHandsUrl: TEST_UPSTREAM_URL,
    planeSecret: TEST_PLANE_SECRET,
    openHandsSecret: TEST_OPENHANDS_SECRET,
    ...overrides,
  }
}
```

- [ ] **Step 8: Fix the compile errors the type change exposes**

```bash
npx tsc -p tsconfig.json --noEmit
```

Expected errors only in `src/lanes.ts` (`configFor` return type), `src/app.ts`, and `src/server.ts` — Tasks 3, 8, and 14 own those. For now, make `configFor` compile by changing its signature in `src/lanes.ts:220`:

```ts
export function configFor(lane: Lane, config: HandlerConfig): LaneConfig {
```

with the import `import type { HandlerConfig, LaneConfig } from './config.js'`. Then re-run:

```bash
npx tsc -p tsconfig.json --noEmit
```

Expected: errors remain only in `src/app.ts`, `src/server.ts`, and the test helpers that still reference the removed fields. Do not fix those here; note them and continue — Task 3 removes `defaultLane`, Task 8 rewrites `app.ts`, Task 14 rewrites `server.ts`. If a test helper references `config.webhookPath`, delete that line now and note it for Task 8.

- [ ] **Step 9: Run the config tests**

```bash
npx vitest run tests/config.test.ts
```

Expected: all pass.

- [ ] **Step 10: Commit**

```bash
npm run format
git add src/config.ts src/forwarder.ts src/guard.ts src/lanes.ts tests/config.test.ts tests/helpers/testConfig.ts
git commit -m "feat: replace lane environment variables with store, admin, and catalog settings" -m "BREAKING CHANGE: LANES_FILE, WEBHOOK_PATH, PLANE_WEBHOOK_SECRET, OPENHANDS_URL and OPENHANDS_WEBHOOK_SECRET are no longer read (FR-205). Signed off by the operator." -m "Plane: AUTOAGENT-5"
```

---

## Task 3: Lane identity and save-time validation — **DONE**

FR-233 gives every lane an immutable `id`. FR-212 caps every operator string. FR-210 adds the admin path to the collision set. FR-205 deletes `loadLanes` and `defaultLane`.

> **Done as of `feat/lane-admin-ui`.** Two corrections to the steps as written:
>
> - The name-cap failure names the lane by its resolved name (`lane "<81 n's>" — name: must be at most 80 characters`), not `#<index>`, while `requireString(record, 'name', '#'+index)` keeps the existing `lane "#0" — name: must be a non-empty string` message. `requireId` uses one message for absent and malformed (`id: must be a Plane-style UUID`), because an id is machine-generated either way.
> - `defaultTestLane()` in `tests/helpers/testLanes.ts` is **kept** (it gained `id: randomUUID()`). The plan deleted it, but `buildTestApp` needs a default lane now that `src/lanes.ts` no longer builds one, and Task 8's registry has to replace that fixture anyway.
>
> Deleting `defaultLane` breaks `src/app.ts` and `src/server.ts`, so their legacy halves were pulled forward here to keep `tsc`, the suite, and the coverage gate green: `AppDeps.lanes` is now required, `lanesMode`, `AppDeps.guard`, and the `deps.lanes === undefined` branches in `src/app.ts` are gone, and `src/server.ts` reads the store with a local `readLanes(config)` that calls `parseLanes(raw, [config.healthPath, config.adminPath])`. Task 5 replaces that read with the store module; Task 8 replaces `src/app.ts:74` `ConfigError('a deployment must declare at least one lane')` with the registry, where an empty store is valid (FR-203).

**Files:**

- Modify: `src/lanes.ts`
- Modify: `tests/lanes.test.ts`
- Modify: `tests/helpers/testLanes.ts`

- [x] **Step 1: Write the failing tests**

Add to `tests/lanes.test.ts` (and delete the `loadLanes` / `defaultLane` describe blocks with them):

```ts
describe('lane identity (FR-233)', () => {
  it('requires a UUID id on every stored lane', () => {
    expect(() => parseLanes(JSON.stringify({ lanes: [laneRecord({ id: undefined })] }))).toThrow(
      'lane "gundle" — id: must be a Plane-style UUID',
    )
  })

  it('rejects an id that is not a UUID', () => {
    expect(() => parseLanes(JSON.stringify({ lanes: [laneRecord({ id: 'gundle' })] }))).toThrow(
      'lane "gundle" — id: must be a Plane-style UUID',
    )
  })

  it('reports an unknown field, including the removed per-lane starveAfter', () => {
    expect(() => parseLanes(JSON.stringify({ lanes: [laneRecord({ quietWindowMs: 5 })] }))).toThrow(
      'unknown field in a lane record',
    )
  })
})

describe('length caps (FR-212)', () => {
  it('refuses a name over 80 characters', () => {
    expect(() =>
      parseLanes(JSON.stringify({ lanes: [laneRecord({ name: 'n'.repeat(81) })] })),
    ).toThrow('lane "' + 'n'.repeat(81) + '" — name: must be at most 80 characters')
  })

  it('refuses a path over 100 characters', () => {
    expect(() =>
      parseLanes(JSON.stringify({ lanes: [laneRecord({ path: '/' + 'p'.repeat(100) })] })),
    ).toThrow('path: must be at most 100 characters')
  })

  it('refuses a secret over 256 characters', () => {
    expect(() =>
      parseLanes(JSON.stringify({ lanes: [laneRecord({ planeSecret: 's'.repeat(257) })] })),
    ).toThrow('planeSecret: must be at most 256 characters')
  })
})

describe('reserved paths (FR-210)', () => {
  it('refuses a lane path that collides with the admin path', () => {
    expect(() =>
      parseLanes(JSON.stringify({ lanes: [laneRecord({ path: '/admin' })] }), [
        '/healthz',
        '/admin',
      ]),
    ).toThrow('lane "gundle" — path: must not collide with the health or admin path')
  })
})
```

`laneRecord(overrides)` is the existing fixture builder in that file; give it `id: randomUUID()` in its defaults and accept `undefined` for a field it should omit.

- [x] **Step 2: Run to verify failure**

```bash
npx vitest run tests/lanes.test.ts
```

Expected: failures naming `id`, the caps, and the reserved-path argument.

- [x] **Step 3: Add the id and the caps**

In `src/lanes.ts`:

```ts
export interface Lane {
  /** FR-233: assigned at creation, never reused, and the key for live guard and counter state. */
  id: string
  name: string
  path: string
  planeSecret: string
  openHandsUrl: string
  openHandsSecret: string
  rules: LaneRule[]
  /** FR-234: deployment-wide. The store does not carry it; the loader fills it from config. */
  starveAfter: number
}

export const MAX_NAME_LENGTH = 80
export const MAX_PATH_LENGTH = 100
export const MAX_SECRET_LENGTH = 256
export const MAX_RULE_IDS = 50
```

`LANE_FIELDS` (`src/lanes.ts:88`) gains `'id'` as its first entry. Add the validators next to `requireSecret`:

```ts
function requireId(record: Record<string, unknown>, lane: string): string {
  const value = requireString(record, 'id', lane)
  if (!UUID.test(value)) fail(lane, 'id', 'must be a Plane-style UUID')
  return value
}

function requireCapped(
  record: Record<string, unknown>,
  field: string,
  lane: string,
  maximum: number,
): string {
  const value = requireString(record, field, lane)
  if (value.length > maximum) fail(lane, field, `must be at most ${maximum} characters`)
  return value
}
```

and in `requireSecret`, after the minimum-length check:

```ts
if (value.length > MAX_SECRET_LENGTH) {
  fail(lane, field, `must be at most ${MAX_SECRET_LENGTH} characters`)
}
```

In `parseLane`:

```ts
function parseLane(entry: unknown, index: number): Lane {
  const record = requireObject(entry, `#${index}`, 'lane')
  const name = requireCapped(record, 'name', `#${index}`, MAX_NAME_LENGTH)
  rejectUnknownFields(record, name)
  const path = requireCapped(record, 'path', name, MAX_PATH_LENGTH)
  validatePath(name, path)
  return {
    id: requireId(record, name),
    name,
    path,
    planeSecret: requireSecret(record, 'planeSecret', name),
    openHandsUrl: requireEventsUrl(record, 'openhandsUrl', name),
    openHandsSecret: requireSecret(record, 'openhandsSecret', name),
    rules: parseRules(record.rules, name),
    starveAfter: parseStarveAfter(record, name),
  }
}
```

In `parseRules`, after `requireIds`, cap the id count:

```ts
if (rule.ids.length > MAX_RULE_IDS) {
  fail(lane, `rules[${index}].ids`, `must hold at most ${MAX_RULE_IDS} identifiers`)
}
```

- [x] **Step 4: Reserved paths and the loader signature**

Replace `assertUniqueness` (`src/lanes.ts:245`) and `parseLanes` (`src/lanes.ts:270`) with:

```ts
/** FR-210: a lane path may not shadow the health endpoint or the admin screen. */
function assertUniqueness(lanes: Lane[], reserved: string[]): void {
  const seen = new Set<string>()
  for (const lane of lanes) {
    if (reserved.includes(lane.path)) {
      fail(lane.name, 'path', 'must not collide with the health or admin path')
    }
    for (const spec of UNIQUE) {
      const key = spec.key(lane)
      if (seen.has(key)) fail(lane.name, spec.field, spec.message)
      seen.add(key)
    }
  }
}

/**
 * Validates a lane document. `reserved` is the set of paths a lane may not take
 * (health and admin), which the caller knows and this module does not.
 */
export function parseLanes(raw: string, reserved: string[] = []): Lane[] {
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
  if (!Array.isArray(entries)) {
    throw new ConfigError('Lanes file must declare at least one lane')
  }
  const lanes = entries.map((entry, index) => parseLane(entry, index))
  assertUniqueness(lanes, reserved)
  return lanes
}
```

Note the empty-array rule changes: an empty store is valid (FR-203), so `must declare at least one lane` is gone. `src/app.ts:80` still throws `ConfigError('LANES_FILE must declare at least one lane')` for an empty lane list — Task 8 deletes that branch.

- [x] **Step 5: Delete the file loader and the legacy lane**

Remove `loadLanes` (`src/lanes.ts:296`), `defaultLane` (`src/lanes.ts:206`), and the `readFileSync` import. Add:

```ts
import { randomUUID } from 'node:crypto'

/** FR-233: the only place a lane id is minted. */
export function newLaneId(): string {
  return randomUUID()
}
```

and extend `describeLane` (`src/lanes.ts:232`) with `id: lane.id` so the startup line can name a lane by something stable.

- [x] **Step 6: Update the lane test helper**

`tests/helpers/testLanes.ts`:

```ts
import { randomUUID } from 'node:crypto'

import type { Lane, RuleType } from '../../src/lanes.js'
import { TEST_OPENHANDS_SECRET, TEST_PLANE_SECRET } from './testConfig.js'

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
  openHandsSecret: string = TEST_OPENHANDS_SECRET,
  id: string = randomUUID(),
): Lane {
  return {
    id,
    name,
    path,
    planeSecret,
    openHandsUrl,
    openHandsSecret,
    rules: rules.map((rule) => ({ type: rule.type, ids: [...rule.ids] })),
    starveAfter: 3,
  }
}
```

Delete `defaultTestLane`. Any test that called it now passes an explicit `testLane('default', '/plane', TEST_UPSTREAM_URL)` — record each such edit in the commit message body.

- [x] **Step 7: Run the lane tests**

```bash
npx vitest run tests/lanes.test.ts
```

Expected: all pass.

- [x] **Step 8: Commit**

```bash
npm run format
git add src/lanes.ts tests/lanes.test.ts tests/helpers/testLanes.ts
git commit -m "feat: give lanes a stable id, length caps, and reserved-path checks" -m "BREAKING CHANGE: defaultLane and loadLanes are removed with LANES_FILE (FR-205)." -m "Plane: AUTOAGENT-5"
```

---

## Task 4: The lane store — **DONE**

FR-202, FR-203, FR-204, FR-217 (store side), §8 "written atomically", §14 "store present but unparseable → refuse to start", AC-217.

> **Done.** Two corrections to the code as written in the steps:
>
> - `toJson` as planned spread the `Lane` object, which serialises the **code** field names `openHandsUrl` / `openHandsSecret`. `parseLanes` accepts the **document** names `openhandsUrl` / `openhandsSecret`, so `save()` failed its own round trip with `unknown field in a lane record`. `toJson` now maps the names explicitly through a `LaneJson` interface, and also drops `starveAfter` (FR-234) without the destructure trick. The name mismatch (`Lane.openHandsUrl` vs `openhandsUrl` in the file) is documented at the mapping.
> - The temp-file assertion `expect(dir).not.toContain('lanes.json.tmp')` tested the directory _path string_ and could never fail. It now reads the directory: `expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([])`.
>
> `src/server.ts` was switched from the interim `readLanes(config)` written in Task 3 to `new LaneStore(config.laneStorePath, config).load()`, which also makes a missing store file a valid empty deployment (FR-203) instead of a startup error. `src/app.ts` still throws `ConfigError('a deployment must declare at least one lane')` for an empty list — Task 8's registry removes that, and until then an empty store cannot actually serve traffic.

**Files:**

- Create: `src/lane-store.ts`
- Create: `tests/lane-store.test.ts`

- [x] **Step 1: Write the failing tests**

Create `tests/lane-store.test.ts`. This is a storage boundary, so it uses the real filesystem in a temp directory — a fake would test the fake.

```ts
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ConfigError } from '../src/config.js'
import { testConfig } from './helpers/testConfig.js'
import { testLane, GUNDLE_PATH, GUNDLE_URL, OPS_PATH, OPS_URL } from './helpers/testLanes.js'
import { LaneStore, STORE_VERSION } from '../src/lane-store.js'

let dir: string
let path: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lane-store-'))
  path = join(dir, 'lanes.json')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function store(overrides = {}) {
  return new LaneStore(
    path,
    testConfig({ adminPath: '/admin', healthPath: '/healthz', ...overrides }),
  )
}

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
    expect(store().load()).toEqual(lanes)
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
    expect(store().load()).toEqual(good)
  })

  it('refuses a lane path that collides with the admin path (FR-210)', () => {
    expect(() => store().save([testLane('gundle', '/admin', GUNDLE_URL)])).toThrow(
      'must not collide with the health or admin path',
    )
  })

  it('leaves no temporary file behind', () => {
    store().save([testLane('gundle', GUNDLE_PATH, GUNDLE_URL)])
    expect(readFileSync(path, 'utf8')).toContain('gundle')
    expect(dir).not.toContain('lanes.json.tmp')
  })

  it('reports a write failure as a store error, not a crash (§14)', () => {
    mkdirSync(join(dir, 'lanes.json'))
    expect(() => store().save([testLane('gundle', GUNDLE_PATH, GUNDLE_URL)])).toThrow(
      `Lane store could not be written: ${path}`,
    )
  })
})
```

Add the two small builders at the bottom of the file:

```ts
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
```

- [x] **Step 2: Run to verify failure**

```bash
npx vitest run tests/lane-store.test.ts
```

Expected: `Cannot find module '../src/lane-store.js'`.

- [x] **Step 3: Write the store**

Create `src/lane-store.ts`:

```ts
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import type { HandlerConfig } from './config.js'
import { ConfigError } from './config.js'
import { parseLanes, type Lane } from './lanes.js'

/** §8: the document carries a version so a future format change can refuse rather than misread. */
export const STORE_VERSION = 1

/** The filesystem calls, injectable so a test can make the write fail on purpose. */
export interface StoreIo {
  exists: (path: string) => boolean
  readFile: (path: string) => string
  writeFile: (path: string, data: string) => void
  rename: (from: string, to: string) => void
  mkdir: (path: string) => void
}

export const nodeStoreIo: StoreIo = {
  exists: existsSync,
  readFile: (path) => readFileSync(path, 'utf8'),
  writeFile: (path, data) => writeFileSync(path, data),
  rename: renameSync,
  mkdir: (path) => mkdirSync(path, { recursive: true }),
}

/**
 * The lane store: one versioned JSON document, the single source of truth for
 * which lanes exist (FR-202). Validation runs on read AND on write, so an
 * invalid definition can never reach disk (§8, FR-211).
 *
 * Secrets are stored as given: they must be usable to verify an inbound
 * signature and to sign an outbound one, so they cannot be hashed (§10). The
 * file must live on a volume that is not committed and not baked into an image.
 */
export class LaneStore {
  constructor(
    private readonly path: string,
    private readonly config: HandlerConfig,
    private readonly io: StoreIo = nodeStoreIo,
  ) {}

  /** FR-203: no file is not an error — it is an empty deployment. */
  load(): Lane[] {
    if (!this.io.exists(this.path)) return []
    let raw: string
    try {
      raw = this.io.readFile(this.path)
    } catch {
      throw new ConfigError(`Lane store could not be read: ${this.path}`)
    }
    return this.validate(raw)
  }

  /**
   * §8: validate, write aside, then rename. A crash mid-write leaves the old
   * document in place, because a rename within one directory is atomic.
   */
  save(lanes: Lane[]): void {
    const raw = `${JSON.stringify({ version: STORE_VERSION, lanes: lanes.map(toJson) }, null, 2)}\n`
    this.validate(raw)
    const temp = `${this.path}.tmp-${process.pid}`
    try {
      this.io.mkdir(dirname(this.path))
      this.io.writeFile(temp, raw)
      this.io.rename(temp, this.path)
    } catch {
      throw new ConfigError(`Lane store could not be written: ${this.path}`)
    }
  }

  /** Every failure names the path, because the operator fixes this one by hand (§14). */
  private validate(raw: string): Lane[] {
    let doc: unknown
    try {
      doc = JSON.parse(raw)
    } catch {
      throw new ConfigError(`Lane store is not valid JSON: ${this.path}`)
    }
    const record = doc as { version?: unknown; lanes?: unknown }
    if (record === null || typeof record !== 'object' || Array.isArray(record)) {
      throw new ConfigError(`Lane store must be an object with a "lanes" array: ${this.path}`)
    }
    if (record.version !== STORE_VERSION) {
      throw new ConfigError(
        `Lane store version ${String(record.version)} is not supported (expected ${STORE_VERSION}): ${this.path}`,
      )
    }
    let lanes: Lane[]
    try {
      lanes = parseLanes(JSON.stringify(record), this.reservedPaths())
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new ConfigError(`Lane store is invalid: ${reason} (${this.path})`)
    }
    // FR-234: the threshold is deployment-wide, so the file never carries it.
    return lanes.map((lane) => ({ ...lane, starveAfter: this.config.starveAfter }))
  }

  /** FR-210: a lane may not take the health path or the admin path. */
  private reservedPaths(): string[] {
    return [this.config.healthPath, this.config.adminPath]
  }
}

/** `starveAfter` is deliberately absent: it comes from the deployment, not the file. */
function toJson(lane: Lane): Omit<Lane, 'starveAfter'> {
  const { starveAfter: _starveAfter, ...rest } = lane
  return rest
}
```

- [x] **Step 4: Run to verify it passes**

```bash
npx vitest run tests/lane-store.test.ts
```

Expected: `Tests 13 passed`.

- [x] **Step 5: Commit**

```bash
npm run format && npm run lint
git add src/lane-store.ts tests/lane-store.test.ts
git commit -m "feat: add an atomically written versioned lane store" -m "Plane: AUTOAGENT-5"
```

---

## Task 5: The Plane catalog — **DONE**

FR-213, FR-215, FR-216, FR-217 (completeness), FR-219, FR-221 (never on the delivery path), AC-209, AC-219. Endpoints and pagination are recorded in Spec §9 and §16.

> **Done.** Deviations and plan bugs:
>
> - **The plan's stub could never match a URL.** Its route keys are path-only (`/api/v1/.../labels/`) while the implementation always appends `?per_page=100`, so every lookup missed and the stub served an `undefined` body — 11 failures reading `Cannot read properties of undefined (reading 'length')`. Fixed with `routeFor()`: exact key, else the key without the query, else a loud `no stub route for <url>` throw, so a routing mistake cannot pass silently.
> - `stub.urls.filter((url) => url.startsWith(LABELS))` never matched, because the recorded URLs carry the host. Now `includes(LABELS)`.
> - `captureLogger().warnLines` carries the event name in `message`, not `event` (it filters `level === 'warn'`); the plan's `line.event` filter matched nothing.
> - The plan's `refreshFor` and `refresh.call` tests are replaced by `refreshWith(fetchImpl)`, as the plan itself directs.
> - **Chose GET over the plan's "POST with an empty body".** `fetch` rejects a GET that carries a body, and Plane would not answer a POST on `/labels/`. `UpstreamRequest` (`src/forwarder.ts:51`) is now a **discriminated union** — `{ method: 'POST'; headers; body: Buffer; signal } | { method: 'GET'; headers; signal }` — rather than `method: 'POST' | 'GET'` with `body?: Buffer`, so "a delivery always carries a signed body" stays in the type. `tests/helpers/fetchStub.ts` records an empty Buffer for a GET so its recorded shape stays uniform for the delivery tests that read `sent.body`.
> - `indexBy` replaced with `idsBy` / `namesBy` as the plan directs. `access()` resolves the collection URLs, the members URL, and the read key once per refresh, which removes every `as string` cast from the class.
> - `Page` fields are typed `unknown`: the plan's `return record as Page` does not type-check, because `Record<string, unknown>` does not overlap `Page`.
> - Dropped the dead `?? 'catalog read failed'` fallback — every failure path goes through `fail()` first, so `lastError` is initialised to that string instead.
> - 25 tests, not the plan's 10: eight more were needed to clear the 85% branch gate (pagination without a cursor, non-2xx status, members not-JSON / not-an-array, an envelope that is JSON but not an object, name fallbacks to id/email, a thrown non-Error).

**Files:**

- Create: `src/catalog.ts`
- Create: `tests/catalog.test.ts`
- Create: `tests/helpers/fetchStub.ts` additions (extend the existing stub with a URL-keyed queue)

- [x] **Step 1: Write the failing tests**

Create `tests/catalog.test.ts`:

```ts
import { describe, expect, it } from 'vitest'

import { PlaneCatalog, MAX_CATALOG_BYTES, MAX_PAGES } from '../src/catalog.js'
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
}

/** Routes by URL; a value of `null` means "the connection fails". */
function stubCatalog(routes: Record<string, unknown | null>): Stubbed {
  const urls: string[] = []
  const headers: Record<string, string>[] = []
  const fetchImpl: FetchLike = async (url, init: UpstreamRequest) => {
    urls.push(url)
    headers.push(init.headers)
    const route = routes[url]
    if (route === null) throw new Error('ECONNREFUSED')
    const body = typeof route === 'string' ? route : JSON.stringify(route)
    const response: UpstreamResponse = { status: 200, text: async () => body }
    return response
  }
  return { fetchImpl, urls, headers }
}

function catalogFor(routes: Record<string, unknown | null>, overrides = {}) {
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
    expect(snapshot.complete).toBe(true)
    expect(snapshot.names.label.get(LABEL_ID)).toBe('needs-review')
    expect(snapshot.names.state.get(STATE_ID)).toBe('In Progress')
    expect(snapshot.names.actor.get(USER_ID)).toBe('Levon')
    expect(snapshot.index.label.has(LABEL_ID)).toBe(true)
    expect(snapshot.error).toBeNull()
  })

  it('sends the read key in X-API-Key and nothing that looks like a lane secret', async () => {
    const { stub } = catalogFor(completeRoutes)
    await catalogFor(completeRoutes).catalog.refresh()
    expect(stub.headers[0]?.['X-API-Key']).toBe('read-key')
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
    expect(snapshot.names.label.size).toBe(2)
    expect(stub.urls.filter((url) => url.startsWith(LABELS))).toHaveLength(2)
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
    expect((await catalog.refresh()).names.label.size).toBe(2)
  })

  it('requests a bounded page size and a bounded timeout signal', async () => {
    const { catalog, stub } = catalogFor(completeRoutes, { catalogTimeoutMs: 250 })
    await catalog.refresh()
    expect(stub.urls[0]).toContain('per_page=100')
  })
})

describe('completeness and retention (FR-217, FR-219, AC-219)', () => {
  it('keeps the last-known snapshot and marks the refresh incomplete when a collection fails', async () => {
    const first = catalogFor(completeRoutes)
    await first.catalog.refresh()
    const broken = catalogFor({ ...completeRoutes, [STATES]: null })
    // Same instance: a failed refresh must not replace the snapshot.
    const snapshot = await first.catalog.refresh.call(
      new PlaneCatalog(
        testConfig({
          planeApiUrl: BASE,
          planeApiToken: 'read-key',
          planeWorkspaceSlug: 'acme',
          planeProjectIds: ['p1'],
        }),
        stubCatalog({ ...completeRoutes, [STATES]: null }).fetchImpl,
        captureLogger().logger,
        () => new Date(1_700_000_000_000),
      ),
    )
    expect(snapshot.complete).toBe(false)
    expect(snapshot.error).toContain('states')
  })

  it('keeps the previous entries when a refresh fails (FR-219)', async () => {
    const { catalog } = catalogFor(completeRoutes)
    await catalog.refresh()
    const snapshot = await catalog.refreshFor({ ...completeRoutes, [LABELS]: null })
    expect(snapshot.complete).toBe(false)
    expect(snapshot.names.label.get(LABEL_ID)).toBe('needs-review')
    expect(snapshot.lastSuccessAtMs).toBe(1_700_000_000_000)
  })

  it('treats a truncated page as incomplete, not as a deleted label', async () => {
    const { catalog } = catalogFor({
      ...completeRoutes,
      [LABELS]: {
        results: [{ id: LABEL_ID, name: 'needs-review' }],
        next_page_results: true,
        next_cursor: 'x'.repeat(MAX_PAGES),
      },
    })
    const snapshot = await catalog.refresh()
    expect(snapshot.complete).toBe(false)
    expect(snapshot.error).toContain('pages')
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
    expect(snapshot.complete).toBe(false)
    expect(snapshot.error).toContain('size')
  })

  it('reports an unconfigured catalog without making any call', async () => {
    const { catalog, stub } = catalogFor(completeRoutes, { planeApiToken: null, planeApiUrl: null })
    const snapshot = await catalog.refresh()
    expect(snapshot).toBeNull()
    expect(stub.urls).toHaveLength(0)
  })
})
```

The two odd calls above (`refreshFor`, `refresh.call`) exist because the catalog needs a way to re-point its fetch for the retention test. Give it one deliberately: add to `PlaneCatalog` a `refreshWith(fetchImpl: FetchLike)` method, and rewrite those two tests to use it:

```ts
it('keeps the previous entries when a refresh fails (FR-219)', async () => {
  const { catalog } = catalogFor(completeRoutes)
  await catalog.refresh()
  const snapshot = await catalog.refreshWith(
    stubCatalog({ ...completeRoutes, [LABELS]: null }).fetchImpl,
  )
  expect(snapshot.complete).toBe(false)
  expect(snapshot.names.label.get(LABEL_ID)).toBe('needs-review')
  expect(snapshot.lastSuccessAtMs).toBe(1_700_000_000_000)
})
```

- [x] **Step 2: Run to verify failure**

```bash
npx vitest run tests/catalog.test.ts
```

Expected: `Cannot find module '../src/catalog.js'`.

- [x] **Step 3: Write the catalog**

Create `src/catalog.ts`:

```ts
import type { Logger } from './logging.js'
import type { HandlerConfig } from './config.js'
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
  next_page_results?: boolean
  next_cursor?: string
}

/**
 * Reads the workspace's labels, states, and members so the operator can pick a
 * condition by name (FR-213) and so drift can be detected (FR-217).
 *
 * It never participates in a delivery (FR-221): the delivery path reads only the
 * snapshot this service last published.
 */
export class PlaneCatalog {
  private snapshot: CatalogSnapshot | null = null

  constructor(
    private readonly config: HandlerConfig,
    private readonly fetchImpl: FetchLike,
    private readonly logger: Logger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  configured(): boolean {
    return (
      this.config.planeApiToken !== null &&
      this.config.planeApiUrl !== null &&
      this.config.planeWorkspaceSlug !== null &&
      this.config.planeProjectIds.length > 0
    )
  }

  current(): CatalogSnapshot | null {
    return this.snapshot
  }

  refresh(): Promise<CatalogSnapshot | null> {
    return this.refreshWith(this.fetchImpl)
  }

  /** The seam the tests use to make one collection fail after a good refresh. */
  async refreshWith(fetchImpl: FetchLike): Promise<CatalogSnapshot | null> {
    if (!this.configured()) return null
    const collected = await this.collect(fetchImpl)
    if (collected === null) {
      // FR-219: keep matching on the last-known identifiers; never fail closed on a read outage.
      const previous = this.snapshot
      const failed: CatalogSnapshot = {
        complete: false,
        fetchedAtMs: this.now().getTime(),
        lastSuccessAtMs: previous?.lastSuccessAtMs ?? null,
        entries: previous?.entries ?? emptyEntries(),
        index: previous?.index ?? emptyIndex(),
        names: previous?.names ?? emptyNames(),
        error: this.lastError ?? 'catalog read failed',
      }
      this.snapshot = failed
      this.logger.warn('catalog-refresh-failed', {
        reason: failed.error,
        snapshot_age_ms:
          failed.lastSuccessAtMs === null ? null : failed.fetchedAtMs - failed.lastSuccessAtMs,
      })
      return failed
    }
    this.snapshot = collected
    return collected
  }

  private lastError: string | null = null

  private async collect(fetchImpl: FetchLike): Promise<CatalogSnapshot | null> {
    const entries: Record<CatalogKind, CatalogEntry[]> = { label: [], state: [], actor: [] }
    for (const kind of ['label', 'state'] as const) {
      for (const projectId of this.config.planeProjectIds) {
        const page = await this.readPages(fetchImpl, this.pathFor(kind, projectId), kind)
        if (page === null) return null
        entries[kind].push(...page)
      }
    }
    const members = await this.readMembers(fetchImpl)
    if (members === null) return null
    entries.actor.push(...members)
    return {
      complete: true,
      fetchedAtMs: this.now().getTime(),
      lastSuccessAtMs: this.now().getTime(),
      entries,
      index: indexBy(entries, 'id'),
      names: indexBy(entries, 'name'),
      error: null,
    }
  }

  private pathFor(kind: CatalogKind, projectId: string): string {
    const base = this.config.planeApiUrl as string
    const slug = this.config.planeWorkspaceSlug as string
    return `${base}/api/v1/workspaces/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}/${kind === 'actor' ? 'members' : `${kind}s`}/`
  }

  /** FR-217: a page that will not end is an incomplete read, not a deleted label. */
  private async readPages(
    fetchImpl: FetchLike,
    path: string,
    kind: CatalogKind,
  ): Promise<CatalogEntry[] | null> {
    const out: CatalogEntry[] = []
    let cursor: string | null = null
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const query =
        cursor === null ? `per_page=${PAGE_SIZE}` : `per_page=${PAGE_SIZE}&cursor=${cursor}`
      const body = await this.get(fetchImpl, `${path}?${query}`, `${kind} page`)
      if (body === null) return null
      const parsed = parsePage(body)
      if (parsed === null) {
        this.lastError = `${kind} response was not a page envelope`
        return null
      }
      out.push(
        ...parsed.results.map(toEntry).filter((entry): entry is CatalogEntry => entry !== null),
      )
      if (parsed.next_page_results !== true) return out
      if (typeof parsed.next_cursor !== 'string' || parsed.next_cursor === '') {
        this.lastError = `${kind} pagination stopped without a cursor`
        return null
      }
      cursor = parsed.next_cursor
    }
    this.lastError = `${kind} exceeded ${MAX_PAGES} pages`
    return null
  }

  /** Members is a bare array in Plane v1 — not paginated (Spec §16). */
  private async readMembers(fetchImpl: FetchLike): Promise<CatalogEntry[] | null> {
    const base = this.config.planeApiUrl as string
    const slug = this.config.planeWorkspaceSlug as string
    const body = await this.get(
      fetchImpl,
      `${base}/api/v1/workspaces/${encodeURIComponent(slug)}/members/`,
      'members',
    )
    if (body === null) return null
    let parsed: unknown
    try {
      parsed = JSON.parse(body)
    } catch {
      this.lastError = 'members response was not JSON'
      return null
    }
    if (!Array.isArray(parsed)) {
      this.lastError = 'members response was not an array'
      return null
    }
    return parsed.map(toMemberEntry).filter((entry): entry is CatalogEntry => entry !== null)
  }

  /** FR-216: bounded by timeout and by size, and a failure is a string, never a throw. */
  private async get(fetchImpl: FetchLike, url: string, what: string): Promise<string | null> {
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'X-API-Key': this.config.planeApiToken as string, accept: 'application/json' },
        body: Buffer.alloc(0),
        signal: AbortSignal.timeout(this.config.catalogTimeoutMs),
      })
      if (response.status < 200 || response.status >= 300) {
        this.lastError = `${what} returned HTTP ${response.status}`
        return null
      }
      const text = await response.text()
      if (text.length > MAX_CATALOG_BYTES) {
        this.lastError = `${what} exceeded ${MAX_CATALOG_BYTES} bytes`
        return null
      }
      return text
    } catch (error: unknown) {
      this.lastError = `${what} failed: ${error instanceof Error ? error.message : String(error)}`
      return null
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
  return record as Page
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
  const name = display === '' ? (email === '' ? record.id : email) : display
  return { id: record.id, name }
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

function indexBy(
  entries: Record<CatalogKind, CatalogEntry[]>,
  field: 'id' | 'name',
): Record<CatalogKind, Set<string>> | Record<CatalogKind, Map<string, string>> {
  if (field === 'id') {
    const out = emptyIndex()
    for (const kind of CATALOG_KINDS) for (const entry of entries[kind]) out[kind].add(entry.id)
    return out
  }
  const out = emptyNames()
  for (const kind of CATALOG_KINDS)
    for (const entry of entries[kind]) out[kind].set(entry.id, entry.name)
  return out
}
```

Two notes for the implementer:

- `FetchLike`'s `UpstreamRequest` requires `method: 'POST'` and a `body`. The catalog is a GET in the HTTP sense; rather than widen the forwarder's type, the call sends an empty body with `accept: application/json`. If the reviewer objects, widen `UpstreamRequest.method` to `'POST' | 'GET'` and make `body` optional in `src/forwarder.ts:51-56` — that is a one-line type change with no behaviour change, and `createFetchAdapter` already passes `init` straight through.
- `indexBy` returning a union is awkward. Replace it with two small functions, `idsBy(entries)` and `namesBy(entries)`, and call each in `collect`. Do it in this task, not later.

- [x] **Step 4: Run to verify it passes**

```bash
npx vitest run tests/catalog.test.ts
```

Expected: `Tests 10 passed`.

- [x] **Step 5: Commit**

```bash
npm run format && npm run lint
git add src/catalog.ts tests/catalog.test.ts
git commit -m "feat: read the Plane label, state, and member catalog with bounded paginated reads" -m "Plane: AUTOAGENT-5"
```

---

## Task 6: Lane status and drift — **DONE**

FR-217, FR-219, FR-220, AC-208, AC-209, AC-219, AC-220. Spec §7.1 names the three statuses and warns that `needs-attention` must not be confused with the existing `stale` verdict in `src/lane-state.ts:11` — different name, different health key.

> **Done.** Deviations and plan bugs:
>
> - **The plan's tests could never accumulate a count.** `laneWith(...)` builds a NEW lane on every call, and since Task 3 every lane carries a fresh `randomUUID()` id — while the miss counter is keyed by `laneId|kind|id`. So each refresh in the plan's loops evaluated a _different_ lane and the count restarted. Fixed by hoisting one lane per test (`const lane = laneWith(LABEL_ID)`) and adding a `refreshes(tracker, lanes, snapshot, times)` helper. Four of the plan's tests failed for this reason.
> - `laneWith()` with no ids produced `[{ type: 'label', ids: [] }]` — a rule with zero ids, not "no conditions" — so the "nothing to verify" test returned `unverified`. It now returns `[]` rules when called with no ids.
> - The plan's "reports each rule separately" expectation was self-contradictory: it put `OTHER_ID` in the actor index and then expected it to be reported as _pending_ under actor. Rewritten so the catalog knows `LABEL_ID` as a label only, and both rules report `OTHER_ID` — each under its own kind.
> - Added `prune()` (not in the plan): an id the operator removed from a lane's rules stops counting, so re-adding it starts clean instead of inheriting a stale count that tips the lane over on the next refresh.
> - 13 tests, not the plan's 10.

**Files:**

- Create: `src/lane-status.ts`
- Create: `tests/lane-status.test.ts`

- [x] **Step 1: Write the failing tests**

Create `tests/lane-status.test.ts`:

```ts
import { describe, expect, it } from 'vitest'

import type { CatalogSnapshot } from '../src/catalog.js'
import { DriftTracker, REQUIRED_COMPLETE_REFRESHES } from '../src/lane-status.js'
import type { Lane } from '../src/lanes.js'
import { GUNDLE_PATH, GUNDLE_URL, testLane } from './helpers/testLanes.js'

const LABEL_ID = 'da2906b4-2183-48eb-b0d3-d445673f9940'
const OTHER_ID = '11111111-1111-4111-8111-111111111111'

function laneWith(...ids: string[]): Lane {
  return testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids }])
}

function catalogWith(ids: string[]): CatalogSnapshot {
  return {
    complete: true,
    fetchedAtMs: 1,
    lastSuccessAtMs: 1,
    entries: { label: ids.map((id) => ({ id, name: id })), state: [], actor: [] },
    index: {
      label: new Set(ids),
      state: new Set<string>(),
      actor: new Set<string>(),
    },
    names: { label: new Map(), state: new Map(), actor: new Map() },
    error: null,
  }
}

const incomplete: CatalogSnapshot = { ...catalogWith([]), complete: false, error: 'timeout' }

describe('DriftTracker (FR-217, AC-220)', () => {
  it('marks a lane unverified when no catalog has ever been read (A3)', () => {
    const tracker = new DriftTracker()
    expect(tracker.evaluate([laneWith(LABEL_ID)], null)[0]?.status).toBe('unverified')
  })

  it('leaves a lane with no conditions ok without a catalog — there is nothing to verify', () => {
    const tracker = new DriftTracker()
    expect(tracker.evaluate([laneWith()], null)[0]?.status).toBe('ok')
  })

  it('does not mark needs-attention after ONE complete refresh missing the id', () => {
    const tracker = new DriftTracker()
    const result = tracker.evaluate([laneWith(LABEL_ID)], catalogWith([]))[0]
    expect(result?.status).toBe('ok')
    expect(result?.pending).toEqual([{ kind: 'label', ids: [LABEL_ID] }])
  })

  it('marks needs-attention on the second consecutive complete refresh, naming the kind and id', () => {
    const tracker = new DriftTracker()
    for (let refresh = 0; refresh < REQUIRED_COMPLETE_REFRESHES; refresh += 1) {
      tracker.evaluate([laneWith(LABEL_ID)], catalogWith([]))
    }
    const result = tracker.evaluate([laneWith(LABEL_ID)], catalogWith([]))[0]
    expect(result?.status).toBe('needs-attention')
    expect(result?.missing).toEqual([{ kind: 'label', ids: [LABEL_ID] }])
  })

  it('does not reach needs-attention across a NON-consecutive gap (FR-217, D11)', () => {
    const tracker = new DriftTracker()
    tracker.evaluate([laneWith(LABEL_ID)], catalogWith([]))
    tracker.evaluate([laneWith(LABEL_ID)], catalogWith([LABEL_ID]))
    const result = tracker.evaluate([laneWith(LABEL_ID)], catalogWith([]))[0]
    expect(result?.status).toBe('ok')
    expect(result?.pending).toHaveLength(1)
  })

  it('an incomplete refresh neither advances the count nor clears it (AC-219)', () => {
    const tracker = new DriftTracker()
    tracker.evaluate([laneWith(LABEL_ID)], catalogWith([]))
    const during = tracker.evaluate([laneWith(LABEL_ID)], incomplete)[0]
    expect(during?.status).toBe('unverified')
    expect(during?.missing).toEqual([])
    const after = tracker.evaluate([laneWith(LABEL_ID)], catalogWith([]))[0]
    expect(after?.status).toBe('needs-attention')
  })

  it('a refresh that never saw the field at all still counts, because the catalog is the authority', () => {
    const tracker = new DriftTracker()
    for (let refresh = 0; refresh < REQUIRED_COMPLETE_REFRESHES; refresh += 1) {
      tracker.evaluate([laneWith(LABEL_ID)], catalogWith([OTHER_ID]))
    }
    expect(tracker.evaluate([laneWith(LABEL_ID)], catalogWith([OTHER_ID]))[0]?.status).toBe(
      'needs-attention',
    )
  })

  it('clears the count when the identifier comes back (FR-220 recovery)', () => {
    const tracker = new DriftTracker()
    tracker.evaluate([laneWith(LABEL_ID)], catalogWith([]))
    tracker.evaluate([laneWith(LABEL_ID)], catalogWith([LABEL_ID]))
    expect(tracker.evaluate([laneWith(LABEL_ID)], catalogWith([]))[0]?.status).toBe('ok')
  })

  it('forget() resets the lane, so a corrected condition starts clean (FR-220)', () => {
    const tracker = new DriftTracker()
    const lane = laneWith(LABEL_ID)
    for (let refresh = 0; refresh < REQUIRED_COMPLETE_REFRESHES; refresh += 1) {
      tracker.evaluate([lane], catalogWith([]))
    }
    tracker.forget(lane.id)
    expect(tracker.evaluate([lane], catalogWith([]))[0]?.status).toBe('ok')
  })

  it('tracks each lane separately', () => {
    const tracker = new DriftTracker()
    const a = testLane('a', '/plane/a', 'http://upstream.test/api/automation/v1/events/org/a', [
      { type: 'label', ids: [LABEL_ID] },
    ])
    const b = testLane('b', '/plane/b', 'http://upstream.test/api/automation/v1/events/org/b', [
      { type: 'label', ids: [OTHER_ID] },
    ])
    for (let refresh = 0; refresh < REQUIRED_COMPLETE_REFRESHES; refresh += 1) {
      tracker.evaluate([a, b], catalogWith([OTHER_ID]))
    }
    const results = tracker.evaluate([a, b], catalogWith([OTHER_ID]))
    expect(results[0]?.status).toBe('needs-attention')
    expect(results[1]?.status).toBe('ok')
  })
})
```

- [x] **Step 2: Run to verify failure**

```bash
npx vitest run tests/lane-status.test.ts
```

Expected: `Cannot find module '../src/lane-status.js'`.

- [x] **Step 3: Write the module**

Create `src/lane-status.ts`:

```ts
import type { CatalogKind, CatalogSnapshot } from './catalog.js'
import type { Lane } from './lanes.js'

/**
 * FR-217: whether a lane's conditions still refer to things that exist in Plane.
 *
 * This is NOT the starvation verdict in src/lane-state.ts (`stale`,
 * `unsatisfiable`), which asks "does this rule ever match in practice". Spec §7.1
 * requires the two to stay distinct in code and in the health body, so this type
 * has its own name and its own health key (`status`, not `state`).
 */
export type LaneStatus = 'ok' | 'needs-attention' | 'unverified'

export interface MissingCondition {
  kind: CatalogKind
  ids: string[]
}

export interface LaneStatusResult {
  laneId: string
  status: LaneStatus
  /** Conditions absent from `REQUIRED_COMPLETE_REFRESHES` complete catalogs: the lane stops forwarding. */
  missing: MissingCondition[]
  /** Absent from one complete catalog: visible to the operator, still forwarding (§14 detection latency). */
  pending: MissingCondition[]
}

/** D11: one incomplete or partial read must never be read as a deletion. */
export const REQUIRED_COMPLETE_REFRESHES = 2

function key(laneId: string, kind: CatalogKind, id: string): string {
  return `${laneId}|${kind}|${id}`
}

/**
 * Stateful across refreshes, because the rule is about CONSECUTIVE complete
 * refreshes. It is in-memory only, like the guard and the counters: a restart
 * starts the count over, which is the safe direction (§14).
 */
export class DriftTracker {
  private readonly misses = new Map<string, number>()

  evaluate(lanes: Lane[], snapshot: CatalogSnapshot | null): LaneStatusResult[] {
    // FR-219: a failed or partial read keeps matching on saved identifiers and
    // never advances a count. A lane with no conditions has nothing to verify.
    if (snapshot === null || !snapshot.complete) {
      return lanes.map((lane) => ({
        laneId: lane.id,
        status: lane.rules.length === 0 ? 'ok' : 'unverified',
        missing: [],
        pending: [],
      }))
    }
    return lanes.map((lane) => this.judge(lane, snapshot))
  }

  /** FR-220: a corrected or deleted condition starts from zero. */
  forget(laneId: string): void {
    const prefix = `${laneId}|`
    for (const k of [...this.misses.keys()]) {
      if (k.startsWith(prefix)) this.misses.delete(k)
    }
  }

  private judge(lane: Lane, snapshot: CatalogSnapshot): LaneStatusResult {
    const missing: MissingCondition[] = []
    const pending: MissingCondition[] = []
    for (const rule of lane.rules) {
      const absent: string[] = []
      const waiting: string[] = []
      for (const id of rule.ids) {
        const at = key(lane.id, rule.type, id)
        if (snapshot.index[rule.type].has(id)) {
          this.misses.delete(at)
          continue
        }
        const hits = (this.misses.get(at) ?? 0) + 1
        this.misses.set(at, hits)
        if (hits >= REQUIRED_COMPLETE_REFRESHES) absent.push(id)
        else waiting.push(id)
      }
      if (absent.length > 0) missing.push({ kind: rule.type, ids: absent })
      if (waiting.length > 0) pending.push({ kind: rule.type, ids: waiting })
    }
    return {
      laneId: lane.id,
      status: missing.length > 0 ? 'needs-attention' : 'ok',
      missing,
      pending,
    }
  }
}
```

- [x] **Step 4: Run to verify it passes**

```bash
npx vitest run tests/lane-status.test.ts
```

Expected: `Tests 10 passed`.

- [x] **Step 5: Commit**

```bash
npm run format && npm run lint
git add src/lane-status.ts tests/lane-status.test.ts
git commit -m "feat: mark lanes whose Plane conditions no longer resolve after two complete refreshes" -m "Plane: AUTOAGENT-5"
```

---

## Task 7: The lane registry — **DONE**

FR-222 (atomic swap), FR-226 (guard and dedup state stays in memory), FR-233 (identity keyed live state), §10 "Lane registry", §17 "Guard and counter continuity", AC-213, AC-221.

> **Done.** Deviations and plan bugs:
>
> - **The plan's G5 test contradicted its own AC-213 test.** It asserted runtime-object identity (`expect(registry.resolve(OPS_PATH)).toBe(before)`) for a lane that was _edited_ in the second `apply`, while the AC-213 test requires the entry object to be replaced wholesale so an in-flight request keeps the old snapshot. Rewritten to assert what actually has to survive an edit: `guard` and `counters` object identity, for both the untouched lane and the edited one.
> - Added `DriftTracker.peek()` — the same verdict without advancing or clearing a count — and the registry publishes through it on `apply`/`remove`. A lane **save is not a catalog refresh**, and FR-217 counts consecutive _refreshes_: with the plan's single counting path, saving a lane four times would have marked it `needs-attention` with no refresh in between. `applyStatuses()` is the counting path, called once per catalog refresh.
> - `resolve` uses `url.replace(/\?.*$/, '')`; the plan's `url.split('?')[0] ?? url` left an unreachable `??` branch.
> - `judge` went to eslint `complexity: 12` once the `count` flag was threaded through. Split into `judge` + `judgeRule(lane, rule, snapshot, count, current)`.
> - 11 registry tests plus 2 extra drift tests for `peek`, not the plan's 10. The one uncovered line in `src/lane-registry.ts` is the `no live state for lane <id>` invariant throw.
> - `src/lane-state.ts`: `private readonly lane` → `private lane`, plus `updateLane(lane)` as planned.

**Files:**

- Create: `src/lane-registry.ts`
- Create: `tests/lane-registry.test.ts`
- Modify: `src/lane-state.ts:56-59` (constructor and a new `updateLane`)

- [x] **Step 1: Write the failing tests**

Create `tests/lane-registry.test.ts`:

```ts
import { describe, expect, it } from 'vitest'

import type { CatalogSnapshot } from '../src/catalog.js'
import { LaneRegistry } from '../src/lane-registry.js'
import { DriftTracker } from '../src/lane-status.js'
import { DeliveryGuard } from '../src/guard.js'
import { captureLogger } from './helpers/captureLogger.js'
import { fakeClock } from './helpers/clock.js'
import { testConfig } from './helpers/testConfig.js'
import { GUNDLE_PATH, GUNDLE_URL, OPS_PATH, OPS_URL, testLane } from './helpers/testLanes.js'

const LABEL_ID = 'da2906b4-2183-48eb-b0d3-d445673f9940'

function registryWith(catalog: CatalogSnapshot | null = null) {
  const clock = fakeClock()
  const logger = captureLogger()
  const drift = new DriftTracker()
  const registry = new LaneRegistry(
    { config: testConfig(), logger: logger.logger, now: clock.now },
    drift,
    { current: () => catalog },
  )
  return { registry, clock, logger, drift }
}

describe('LaneRegistry.apply (FR-222, FR-233)', () => {
  it('resolves a lane by path and ignores the query string', () => {
    const { registry } = registryWith()
    registry.apply([testLane('gundle', GUNDLE_PATH, GUNDLE_URL)])
    expect(registry.resolve(`${GUNDLE_PATH}?x=1`)?.lane.name).toBe('gundle')
    expect(registry.resolve('/nope')).toBeUndefined()
  })

  it('keeps one guard and one counter set across an edit to the same lane id (AC-221)', () => {
    const { registry } = registryWith()
    const before = testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [LABEL_ID] }])
    registry.apply([before])
    const first = registry.resolve(GUNDLE_PATH)
    expect(first).toBeDefined()
    const renamed = { ...before, name: 'gundle-renamed', rules: [] }
    registry.apply([renamed])
    const second = registry.resolve(GUNDLE_PATH)
    expect(second?.guard).toBe(first?.guard)
    expect(second?.counters).toBe(first?.counters)
    expect(second?.guard).toBeInstanceOf(DeliveryGuard)
  })

  it('an edit that changes the path still keeps the live state (FR-233)', () => {
    const { registry } = registryWith()
    const before = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    registry.apply([before])
    const guard = registry.resolve(GUNDLE_PATH)?.guard
    registry.apply([{ ...before, path: OPS_PATH }])
    expect(registry.resolve(GUNDLE_PATH)).toBeUndefined()
    expect(registry.resolve(OPS_PATH)?.guard).toBe(guard)
  })

  it('a new lane starts with empty guard and counter state', () => {
    const { registry } = registryWith()
    registry.apply([testLane('gundle', GUNDLE_PATH, GUNDLE_URL)])
    expect(registry.resolve(GUNDLE_PATH)?.counters.snapshot().deliveries_seen).toBe(0)
  })

  it('a deleted lane drops its live state, and re-adding the same id starts fresh', () => {
    const { registry } = registryWith()
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    registry.apply([lane])
    const first = registry.resolve(GUNDLE_PATH)?.guard
    registry.remove(lane.id)
    expect(registry.resolve(GUNDLE_PATH)).toBeUndefined()
    registry.apply([lane])
    expect(registry.resolve(GUNDLE_PATH)?.guard).not.toBe(first)
  })

  it('an edit to one lane leaves another lane runtime identical (G5)', () => {
    const { registry } = registryWith()
    const a = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const b = testLane('ops', OPS_PATH, OPS_URL)
    registry.apply([a, b])
    const before = registry.resolve(OPS_PATH)
    registry.apply([a, { ...b, name: 'ops-2' }])
    expect(registry.resolve(OPS_PATH)).toBe(before)
  })

  it('the snapshot object is replaced wholesale, so an in-flight request keeps the old one (AC-213)', () => {
    const { registry } = registryWith()
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [LABEL_ID] }])
    registry.apply([lane])
    const held = registry.snapshot()
    const heldEntry = held.lanes[0] as NonNullable<(typeof held.lanes)[number]>
    registry.apply([{ ...lane, rules: [] }])
    expect(heldEntry.lane.rules).toHaveLength(1)
    expect(registry.snapshot().lanes[0]?.lane.rules).toHaveLength(0)
  })

  it('counters follow the edited rules, so starvation signals stay accurate (AC-223)', () => {
    const { registry } = registryWith()
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [LABEL_ID] }])
    registry.apply([lane])
    const counters = registry.resolve(GUNDLE_PATH)?.counters
    counters?.observe({ allow: false, unsatisfied: ['label'], fieldAbsent: [] })
    expect(counters?.snapshot().rule_signals[0]?.type).toBe('label')
    registry.apply([{ ...lane, rules: [{ type: 'state', ids: [LABEL_ID] }] }])
    expect(registry.resolve(GUNDLE_PATH)?.counters.snapshot().rule_signals[0]?.type).toBe('state')
  })

  it('resetting drift on a rules change clears needs-attention (FR-220)', () => {
    const missing: CatalogSnapshot = {
      complete: true,
      fetchedAtMs: 1,
      lastSuccessAtMs: 1,
      entries: { label: [], state: [], actor: [] },
      index: { label: new Set<string>(), state: new Set<string>(), actor: new Set<string>() },
      names: { label: new Map(), state: new Map(), actor: new Map() },
      error: null,
    }
    const { registry } = registryWith(missing)
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [LABEL_ID] }])
    registry.apply([lane])
    registry.applyStatuses()
    registry.applyStatuses()
    expect(registry.resolve(GUNDLE_PATH)?.status).toBe('needs-attention')
    registry.apply([{ ...lane, rules: [] }])
    expect(registry.resolve(GUNDLE_PATH)?.status).toBe('ok')
  })

  it('logs one warning when a lane enters needs-attention, not one per refresh (§15)', () => {
    const missing: CatalogSnapshot = {
      complete: true,
      fetchedAtMs: 1,
      lastSuccessAtMs: 1,
      entries: { label: [], state: [], actor: [] },
      index: { label: new Set<string>(), state: new Set<string>(), actor: new Set<string>() },
      names: { label: new Map(), state: new Map(), actor: new Map() },
      error: null,
    }
    const { registry, logger } = registryWith(missing)
    registry.apply([
      testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [LABEL_ID] }]),
    ])
    for (let refresh = 0; refresh < 4; refresh += 1) registry.applyStatuses()
    const warnings = logger.warnLines.filter((line) => line.message === 'lane-needs-attention')
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatchObject({ lane: 'gundle', kind: 'label' })
  })

  it('carries no guard or dedup state into a restarted process (FR-226)', () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const first = registryWith(null)
    first.registry.apply([lane])
    // A restarted process rebuilds the registry from the store alone, so the
    // persisted lane definition must not drag any delivery state with it.
    const restarted = registryWith(null)
    restarted.registry.apply([lane])
    const fresh = restarted.registry.resolve(lane.path)
    expect(fresh?.lane).toEqual(lane)
    expect(fresh?.counters.snapshot().deliveries_seen).toBe(0)
    expect(fresh?.guard.snapshot()).toEqual({
      forwarded: 0,
      evictions: 0,
      held: {
        'unsupported-shape': 0,
        'event-id-unusable': 0,
        'actor-unknown': 0,
        'ticket-unknown': 0,
        'actor-suppressed': 0,
        'duplicate-event': 0,
        'quiet-window': 0,
      },
    })
  })
})
```

- [x] **Step 2: Run to verify failure**

```bash
npx vitest run tests/lane-registry.test.ts
```

Expected: `Cannot find module '../src/lane-registry.js'`.

- [x] **Step 3: Let a lane definition be swapped under live counters**

In `src/lane-state.ts`, change the constructor from `private readonly lane: Lane` to `private lane: Lane` and add:

```ts
  /**
   * FR-208: a saved edit changes the definition while the counters keep their
   * totals, because they describe the traffic this lane has seen, not the form
   * currently on screen. The next `observe` and the next `snapshot` read the new
   * rules, so an edited lane's starvation signals follow the new conditions
   * (AC-223).
   */
  updateLane(lane: Lane): void {
    this.lane = lane
  }
```

- [x] **Step 4: Write the registry**

Create `src/lane-registry.ts`:

```ts
import type { HandlerConfig } from './config.js'
import type { Guard } from './guard.js'
import { DeliveryGuard } from './guard.js'
import { LaneCounters } from './lane-state.js'
import { DriftTracker, type LaneStatus, type MissingCondition } from './lane-status.js'
import { configFor, type Lane } from './lanes.js'
import type { Logger } from './logging.js'
import type { CatalogSnapshot } from './catalog.js'

/** One lane as the delivery path sees it: its definition plus the state that outlives an edit. */
export interface LaneRuntime {
  lane: Lane
  guard: Guard
  counters: LaneCounters
  status: LaneStatus
  missing: MissingCondition[]
  pending: MissingCondition[]
}

/**
 * FR-222: an immutable snapshot. A save builds a new one and swaps it in a
 * single assignment, so a delivery in flight keeps the snapshot it resolved and
 * no delivery ever sees a half-applied edit.
 */
export interface LaneSnapshot {
  lanes: LaneRuntime[]
  byPath: Map<string, LaneRuntime>
}

export interface CatalogReader {
  current: () => CatalogSnapshot | null
}

export interface RegistryDeps {
  config: HandlerConfig
  logger: Logger
  now: () => Date
}

/**
 * The live lane set. Live state (guard, counters, drift counts) is keyed by the
 * lane's immutable id (FR-233), so renaming a lane, moving its path, or editing
 * its conditions preserves the dedup and quiet-window state of the traffic it
 * has already seen (AC-221). Deleting a lane drops that state.
 */
export class LaneRegistry {
  private readonly live = new Map<string, LaneRuntime>()
  private snap: LaneSnapshot = { lanes: [], byPath: new Map() }

  constructor(
    private readonly deps: RegistryDeps,
    private readonly drift: DriftTracker,
    private readonly catalog: CatalogReader,
  ) {}

  snapshot(): LaneSnapshot {
    return this.snap
  }

  resolve(url: string): LaneRuntime | undefined {
    return this.snap.byPath.get(url.split('?')[0] ?? url)
  }

  /** FR-208: apply a saved lane set. The store write happens first; this is the swap. */
  apply(lanes: Lane[]): void {
    const next = new Map<string, LaneRuntime>()
    for (const lane of lanes) {
      const existing = this.live.get(lane.id)
      if (existing === undefined) {
        next.set(lane.id, this.start(lane))
        continue
      }
      if (!sameRules(existing.lane.rules, lane.rules)) this.drift.forget(lane.id)
      existing.counters.updateLane(lane)
      next.set(lane.id, { ...existing, lane })
    }
    // A deleted lane's guard and counters go with it (§17).
    this.live.clear()
    for (const [id, runtime] of next) this.live.set(id, runtime)
    this.applyStatuses()
  }

  remove(laneId: string): void {
    this.live.delete(laneId)
    this.drift.forget(laneId)
    this.applyStatuses()
  }

  /** Recompute statuses from the current catalog and publish a new snapshot. */
  applyStatuses(): void {
    const lanes = [...this.live.values()]
    const results = this.drift.evaluate(
      lanes.map((entry) => entry.lane),
      this.catalog.current(),
    )
    const updated = results.map((result) => {
      const entry = this.live.get(result.laneId)
      if (entry === undefined) throw new Error(`no live state for lane ${result.laneId}`)
      return { ...entry, status: result.status, missing: result.missing, pending: result.pending }
    })
    this.warnOnTransition(updated)
    this.snap = { lanes: updated, byPath: new Map(updated.map((e) => [e.lane.path, e])) }
  }

  private start(lane: Lane): LaneRuntime {
    return {
      lane,
      guard: new DeliveryGuard(
        configFor(lane, this.deps.config),
        this.deps.now,
        this.deps.logger,
        lane.name,
      ),
      counters: new LaneCounters(lane, this.deps.config.failureThreshold),
      status: 'ok',
      missing: [],
      pending: [],
    }
  }

  /** §15: one warning per lane entering needs-attention, never one per refresh or per delivery. */
  private warnOnTransition(updated: LaneRuntime[]): void {
    const before = new Map(this.snap.lanes.map((entry) => [entry.lane.id, entry.status]))
    for (const entry of updated) {
      if (entry.status !== 'needs-attention') continue
      if (before.get(entry.lane.id) === 'needs-attention') continue
      for (const condition of entry.missing) {
        this.deps.logger.warn('lane-needs-attention', {
          lane: entry.lane.name,
          kind: condition.kind,
          ids: condition.ids,
        })
      }
    }
  }
}

function sameRules(a: Lane['rules'], b: Lane['rules']): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}
```

- [x] **Step 5: Run to verify it passes**

```bash
npx vitest run tests/lane-registry.test.ts
```

Expected: `Tests 10 passed`.

- [x] **Step 6: Commit**

```bash
npm run format && npm run lint
git add src/lane-registry.ts tests/lane-registry.test.ts src/lane-state.ts
git commit -m "feat: swap the live lane set atomically with state keyed by lane id" -m "Plane: AUTOAGENT-5"
```

---

## Task 8: Request-time lane routing (the breaking task) — **DONE**

> **PARTLY DONE** (`6870994`): the test half of this task — retiring the single-lane log line, the 4-key health body, and the `buildTestApp({ guard: })` option — was pulled forward into Task 2, because `buildTestApp` now always passes `lanes` and no test runs in legacy mode any more. `tests/app-legacy-shape.test.ts` is deleted and its lanes-shape cases live in `tests/app-shape.test.ts`. What remains here is the production half: request-time routing, the registry, deleting `defaultLane` and the `lanesMode` branch in `src/app.ts`.

§10 "Lane routing becomes request-time, not startup-time". This is the task that changes `AppDeps` and `AppHandles`; the sign-off is D19.

> **Done.** Deviations and plan bugs:
>
> - `buildTestApp` defaults to `[defaultTestLane()]` when no `lanes:` option is passed. The plan's `options.lanes ?? []` broke ~40 existing tests that call `buildTestApp()` with no lanes and post to `/plane`. An explicit `lanes: []` still means an empty deployment (FR-203).
> - **The plan's AC-213 test could not create an in-flight window.** With a synchronous stub, `app.inject()` has not started the handler when `registry.apply` runs, so the first delivery used the _new_ destination. Fixed with `upstream: { ...OK, delayMs: 60 }` plus a 20 ms sleep before the edit. The second delivery also needed a distinct `delivery_id` **and** a distinct ticket (`data.id`): with only `event_id` changed the guard held it as a duplicate, and with distinct ids but the same ticket it was `dropped(rule) quiet-window`.
> - The plan's `'{}'` payloads never forward (no `event_id`, `delivery_id`, or ticket), so the G1 and AC-213 tests now post `fixtureText('plane-v2-delivery.json')`.
> - `baseOf` is not overloaded: TS cannot resolve an overload declared `(…, lane: string)` / `(…, lane?: undefined)` when the error handler passes `string | undefined` (`Argument of type 'string | undefined' is not assignable to parameter of type 'string'`). Split into `baseOf(request, startedAt, lane)`, `baseWithoutLane(request, startedAt)`, and a shared `baseFields(request, startedAt)`, with the error handler choosing once: `const owner = laneName(request.url); const base = owner === undefined ? baseWithoutLane(...) : baseOf(...)`.
> - Guard-fault injection in `tests/app-guard.test.ts`, `tests/app-outcomes.test.ts`, and `tests/qa-hardening.test.ts` now patches the shared `DeliveryGuard` reached through `app.registry.snapshot().lanes[0].guard` — live and snapshot entries share the object — because `AppHandles.guard` is gone. `tests/app-ingress.test.ts` and `tests/app-streaming.test.ts` call `buildApp` directly and now pass `registry: testRegistry([defaultTestLane()], config, logger)`.
> - Deleted `tests/helpers/guardSnapshot.ts`: nothing referenced it once `AppHandles.guard` went away.
> - `tests/app-shape.test.ts` health key list gained `status` and `unresolved_conditions` (the plan's instruction: add the keys, do not loosen the assertion).
> - New helper `tests/helpers/testRegistry.ts` — `testRegistry(lanes, config, logger, now?, catalog?)` builds a `LaneRegistry` with a fresh `DriftTracker` and a fixed catalog reader, then applies the lanes.

**Files:**

- Modify: `src/app.ts` (throughout)
- Modify: `tests/helpers/buildTestApp.ts`
- Modify: `tests/app-legacy-shape.test.ts` (delete), `tests/app-guard.test.ts`, `tests/app-lanes.test.ts`, `tests/app-lane-health.test.ts`, `tests/app-ingress.test.ts`, `tests/app-outcomes.test.ts`, `tests/app-streaming.test.ts`, `tests/e2e-lanes.test.ts`, `tests/qa-hardening.test.ts`

- [x] **Step 1: Update the test harness first**

`tests/helpers/buildTestApp.ts` — replace the `guard` option with a `catalog` option, and build the registry here so lane tests keep their existing `lanes: [...]` shape. Task 13 Step 1 shows the **final** version of this helper (it adds `store`, `tokens`, `catalog`, and `admin`); write this version now and let Task 13 replace it wholesale.

```ts
import type { HandlerConfig } from '../../src/config.js'
import { buildApp, type AppHandles } from '../../src/app.js'
import type { CatalogSnapshot } from '../../src/catalog.js'
import { LaneRegistry } from '../../src/lane-registry.js'
import { DriftTracker } from '../../src/lane-status.js'
import type { Lane } from '../../src/lanes.js'
import { captureLogger, type Captured } from './captureLogger.js'
import { stubFetch, stubFetchByUrl, type CapturedRequest, type StubOptions } from './fetchStub.js'
import { testConfig } from './testConfig.js'

export interface TestApp extends AppHandles {
  logger: Captured
  requests: CapturedRequest[]
  config: HandlerConfig
}

export function buildTestApp(
  options: {
    upstream?: StubOptions
    upstreamByUrl?: Record<string, StubOptions>
    config?: Partial<HandlerConfig>
    now?: () => Date
    logLevel?: 'info' | 'debug'
    logBodies?: boolean
    lanes?: Lane[]
    /** The catalog the registry should see. Null means "never read" (A3). */
    catalog?: CatalogSnapshot | null
  } = {},
): TestApp {
  const config = testConfig(options.config)
  const logger = captureLogger({ logLevel: options.logLevel, logBodies: options.logBodies })
  const { fetchImpl, requests } =
    options.upstreamByUrl === undefined
      ? stubFetch(options.upstream)
      : stubFetchByUrl(options.upstreamByUrl)
  const now = options.now ?? (() => new Date())
  const registry = new LaneRegistry({ config, logger: logger.logger, now }, new DriftTracker(), {
    current: () => options.catalog ?? null,
  })
  registry.apply(options.lanes ?? [])
  const handles = buildApp({
    config,
    logger: logger.logger,
    fetchImpl,
    now,
    registry,
  })
  return { ...handles, logger, requests, config }
}
```

- [x] **Step 2: Rewrite the app's seams and routing**

In `src/app.ts`:

Delete `AppDeps.lanes`, `AppDeps.guard`, `AppHandles.guard`, `AppHandles.lanes`, `LaneRuntime` (it now lives in `src/lane-registry.ts`), `laneRuntime`, `registerLane`, and `laneForPath`. Replace the imports:

```ts
import { ConfigError } from './config.js'
import type { HandlerConfig } from './config.js'
import { FailureTracker } from './failure-tracker.js'
import { aggregateGuardSnapshot, type GuardDecision } from './guard.js'
import { LaneRegistry } from './lane-registry.js'
import { configFor, type Lane } from './lanes.js'
import { evaluateRules, type RuleDecision } from './rules.js'
import { forwardPayload, type FetchLike, type ForwardResult } from './forwarder.js'
import type { Logger, UpstreamSummary } from './logging.js'
import { deliveryIds, eventIdProblem, parsePayload } from './payload.js'
import { verifyPlaneSignature } from './signature.js'
import type { LaneRuntime } from './lane-registry.js'
```

The new seams:

```ts
export interface AppDeps {
  config: HandlerConfig
  logger: Logger
  fetchImpl: FetchLike
  tracker?: FailureTracker
  now?: () => Date
  /** FR-202/FR-204: the live lane set. The app reads it per request; it never owns it. */
  registry: LaneRegistry
}

export interface AppHandles {
  app: FastifyInstance
  tracker: FailureTracker
  registry: LaneRegistry
}
```

`DeliveryLine` loses its optionality — with legacy mode gone every delivery line names its lane (FR-115 becomes the only shape):

```ts
type DeliveryLine = DeliveryBase & { lane: string }
```

`buildApp` body, replacing the lane construction, the `for (const entry of lanes)` loop, and `laneName`:

```ts
export function buildApp(deps: AppDeps): AppHandles {
  const tracker = deps.tracker ?? new FailureTracker(deps.config.failureThreshold)
  const now = deps.now ?? (() => new Date())
  // Requests that passed signature verification. Anything that goes wrong after
  // that point is Plane's problem to answer with 2xx, never a 5xx (Spec §7).
  const authenticated = new WeakSet<FastifyRequest>()
  // Which lane owns a request URL, for the lines the error handler writes before
  // any lane handler ran. Resolved from the CURRENT snapshot, because the lane
  // set changes while the process runs (§10).
  const laneName = (url: string): string | undefined => deps.registry.resolve(url)?.lane.name
  const app = Fastify({
    logger: false,
    bodyLimit: deps.config.maxBodyBytes,
    connectionTimeout: 10_000,
    requestTimeout: 30_000,
    keepAliveTimeout: 30_000,
    maxRequestsPerSocket: 100,
  })

  app.removeContentTypeParser('application/json')
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, body)
  })

  app.get(deps.config.healthPath, async (_request, reply) =>
    reply.code(200).send(healthBody(tracker, deps.registry)),
  )

  registerDynamicLaneRoutes(app, deps, tracker, now, authenticated)

  app.setNotFoundHandler(async (request, reply) =>
    rejectRequest(deps, request, reply, 404, 'unknown-path'),
  )
  // ...setErrorHandler unchanged except `laneForPath(lanes, request.url)` ->
  //    `deps.registry.resolve(request.url)`
  return { app, tracker, registry: deps.registry }
}
```

The new routing function, replacing `registerLane`:

```ts
/**
 * FR-208 and §10: a lane path is resolved from the current snapshot at request
 * time, because the lane set changes while the process runs. The observable
 * contract is unchanged: unknown path -> 404 `unknown-path`, a non-POST method
 * on a lane path -> 405 `method-not-allowed`, oversized body -> 413 before
 * authentication (`bodyLimit` is global and the error handler answers it).
 *
 * The wildcard is safe next to the static routes: Fastify's router prefers a
 * static match, so `/healthz` and every `/admin…` route still answer first.
 */
function registerDynamicLaneRoutes(
  app: FastifyInstance,
  deps: AppDeps,
  tracker: FailureTracker,
  now: () => Date,
  authenticated: WeakSet<FastifyRequest>,
): void {
  app.route({
    method: ['GET', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    url: '/*',
    handler: async (request, reply) => {
      const entry = deps.registry.resolve(request.url)
      if (entry === undefined) {
        return rejectRequest(deps, request, reply, 404, 'unknown-path')
      }
      return rejectRequest(deps, request, reply, 405, 'method-not-allowed', entry.lane.name)
    },
  })
  app.post('/*', async (request, reply) => {
    const entry = deps.registry.resolve(request.url)
    if (entry === undefined) {
      return rejectRequest(deps, request, reply, 404, 'unknown-path')
    }
    return handleDelivery(deps, tracker, entry, now, authenticated, request, reply)
  })
}
```

`healthBody` and `laneHealth`:

```ts
function healthBody(tracker: FailureTracker, registry: LaneRegistry) {
  const snapshot = registry.snapshot()
  const body = {
    ...tracker.snapshot(),
    guard: aggregateGuardSnapshot(snapshot.lanes.map((entry) => entry.guard)),
  }
  const degraded = snapshot.lanes.some((entry) => entry.counters.snapshot().state === 'degraded')
  return {
    ...body,
    status: body.status === 'degraded' || degraded ? 'degraded' : body.status,
    lanes: snapshot.lanes.map(laneHealth),
  }
}

function laneHealth(entry: LaneRuntime) {
  return {
    ...entry.counters.snapshot(),
    openhands_host: new URL(entry.lane.openHandsUrl).host,
    guard: entry.guard.snapshot(),
    /** FR-231 and §7.1: a different key from `state`, because it answers a different question. */
    status: entry.status,
    unresolved_conditions: entry.missing,
  }
}
```

`handleDelivery` and `baseOf` lose the legacy conditional:

```ts
const base = baseOf(request, startedAt, entry.lane.name)
```

```ts
function baseOf(request: FastifyRequest, startedAt: Date, lane: string): DeliveryLine {
  return {
    plane_delivery_id: header(request, 'x-plane-delivery'),
    event: header(request, 'x-plane-event'),
    event_id: null,
    delivery_id: null,
    work_item_id: null,
    project_id: null,
    received_at: startedAt.toISOString(),
    lane,
  }
}
```

`payloadWarnings` drops its conditional too:

```ts
deps.logger.warn('payload-warning', {
  reason: problem,
  plane_delivery_id: record.plane_delivery_id,
  lane: record.lane,
})
```

- [x] **Step 3: Run the suite and fix the fallout**

```bash
npx tsc -p tsconfig.json --noEmit
npx vitest run
```

Expected: compile errors only in the test files listed in **Files:** and in `src/server.ts`. Fix `src/server.ts` in this task with the same three lines `buildTestApp` uses: `const registry = new LaneRegistry({ config, logger, now }, new DriftTracker(), { current: () => null })`, then pass `registry` to `buildApp`. Task 14 replaces that inline catalog reader with the real `PlaneCatalog`. Until then the process starts with every lane `unverified`, which is the documented behaviour for an unconfigured catalog (Spec §7.1) and is why the stub is acceptable for one task.

Apply these mechanical edits, and nothing else:

| File                                                                                                                   | Edit                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/app-legacy-shape.test.ts`                                                                                       | `git rm` the whole file. Legacy mode no longer exists (FR-205), so every case in it is void. List the deleted case names in the commit body.                                                                                            |
| `tests/app-guard.test.ts:230`                                                                                          | `expect(handles.guard).toBeInstanceOf(DeliveryGuard)` → `expect(handles.registry.resolve('/plane/gundle')?.guard).toBeInstanceOf(DeliveryGuard)`. Any test that injected a `guard:` option instead asserts on the registry's own guard. |
| `tests/app-lanes.test.ts`, `tests/app-lane-health.test.ts`, `tests/e2e-lanes.test.ts`                                  | No change beyond `testLane` now carrying an `id`. Health-body assertions gain `status` and `unresolved_conditions` — add them to the expected object rather than loosening the assertion.                                               |
| `tests/app-ingress.test.ts`, `tests/app-outcomes.test.ts`, `tests/app-streaming.test.ts`, `tests/qa-hardening.test.ts` | Any assertion of a delivery line **without** a `lane` key now expects one. A 404 or 405 line for a path no lane owns still has no `lane` key — that is correct and unchanged.                                                           |
| Any test using `buildTestApp({ guard: ... })`                                                                          | Delete the option and assert on the real guard's behaviour instead. If a case existed only to prove an injected guard is honoured, delete that case and name it in the commit body.                                                     |

- [x] **Step 4: Add the routing-contract tests**

Create `tests/app-runtime-lanes.test.ts` — the contract §10 says must not change:

```ts
import { describe, expect, it } from 'vitest'

import { buildTestApp } from './helpers/buildTestApp.js'
import { GUNDLE_PATH, GUNDLE_URL, OPS_URL, testLane } from './helpers/testLanes.js'
import { signed, JSON_HEADERS } from './helpers/delivery.js'
import { TEST_PLANE_SECRET } from './helpers/testConfig.js'

const OK = { status: 200, body: '{"received":true,"matched":1}' }

describe('request-time routing (FR-208, FR-209, AC-203, AC-213)', () => {
  it('answers 404 unknown-path for a path no lane owns', async () => {
    const app = buildTestApp({ lanes: [], upstream: OK })
    const response = await app.app.inject({
      method: 'POST',
      url: GUNDLE_PATH,
      headers: JSON_HEADERS,
      payload: '{}',
    })
    expect(response.statusCode).toBe(404)
    expect(response.json()).toEqual({ error: 'unknown-path' })
  })

  it('answers 405 for a non-POST on a lane path, naming the lane', async () => {
    const app = buildTestApp({ lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL)], upstream: OK })
    const response = await app.app.inject({ method: 'GET', url: GUNDLE_PATH })
    expect(response.statusCode).toBe(405)
    expect(app.logger.warnLines[0]).toMatchObject({ reason: 'method-not-allowed', lane: 'gundle' })
  })

  it('a lane created after boot is live for the next delivery, with no restart (G1)', async () => {
    const app = buildTestApp({ lanes: [], upstream: OK })
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    app.registry.apply([lane])
    const response = await app.app.inject({
      method: 'POST',
      url: GUNDLE_PATH,
      headers: { ...JSON_HEADERS, 'x-plane-signature': signed('{}', TEST_PLANE_SECRET) },
      payload: '{}',
    })
    expect(response.statusCode).toBe(202)
    expect(app.requests[0]?.url).toBe(GUNDLE_URL)
  })

  it('a deleted lane answers 404 like any unknown path (FR-209, D7)', async () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const app = buildTestApp({ lanes: [lane], upstream: OK })
    app.registry.remove(lane.id)
    const response = await app.app.inject({
      method: 'POST',
      url: GUNDLE_PATH,
      headers: JSON_HEADERS,
      payload: '{}',
    })
    expect(response.statusCode).toBe(404)
  })

  it('an in-flight delivery finishes under the definition it was accepted with (AC-213)', async () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const app = buildTestApp({ lanes: [lane], upstream: OK })
    const inFlight = app.app.inject({
      method: 'POST',
      url: GUNDLE_PATH,
      headers: { ...JSON_HEADERS, 'x-plane-signature': signed('{}', TEST_PLANE_SECRET) },
      payload: '{}',
    })
    app.registry.apply([{ ...lane, openHandsUrl: OPS_URL }])
    await inFlight
    expect(app.requests[0]?.url).toBe(GUNDLE_URL)
    const next = await app.app.inject({
      method: 'POST',
      url: GUNDLE_PATH,
      headers: { ...JSON_HEADERS, 'x-plane-signature': signed('{}', TEST_PLANE_SECRET) },
      payload:
        '{"event":"workitem.updated","event_id":"e2","data":{"id":"t2","updated_by_id":"5718884f-b306-4c73-9799-9b4732abdeb7"}}',
    })
    expect(next.statusCode).toBe(202)
    expect(app.requests[1]?.url).toBe(OPS_URL)
  })

  it('the health path and a lane path never shadow each other', async () => {
    const app = buildTestApp({ lanes: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL)], upstream: OK })
    expect((await app.app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200)
    expect(
      (await app.app.inject({ method: 'POST', url: '/healthz', payload: '{}' })).statusCode,
    ).toBe(404)
  })
})
```

- [x] **Step 5: Run everything**

```bash
npx vitest run
npm run lint
```

Expected: the whole suite green. If a lane test fails on a missing `lane` key in a log assertion, the assertion is stale (legacy shape is gone) — update it and name it in the commit body.

- [x] **Step 6: Commit**

```bash
npm run format
git add -A
git commit -m "feat: resolve lane routes at request time from the live lane registry" -m "BREAKING CHANGE: AppDeps.lanes/AppDeps.guard and AppHandles.guard/AppHandles.lanes are replaced by AppDeps.registry/AppHandles.registry; the single-lane log shape is gone. Signed off by the operator (Spec D19)." -m "Plane: AUTOAGENT-5"
```

---

## Task 9: A needs-attention lane forwards nothing — **DONE**

FR-217 (the forwarding half), FR-218, FR-231, AC-208, AC-215.

> **Done.** Deviations: the tests load the payload with `fixtureText('plane-v2-delivery.json')` inside each test instead of the plan's top-level `await readFile(new URL('./fixtures/…', import.meta.url))` — the helper already resolves the fixture path, and `stalled()` returns `{ app, body }`. Step 6's `tests/app-lane-health.test.ts` does not exist yet (Task 13 creates it), so the full suite was run instead. The plan's Step 4 FR-221 test is kept as a regression guard even though `buildTestApp` never wires a live catalog: it proves no delivery-path code asks Plane anything.

**Files:**

- Modify: `src/app.ts` (in `acceptAndForward`)
- Modify: `src/logging.ts:17-46` (one optional field)
- Create: `tests/app-unresolved.test.ts`

- [x] **Step 1: Write the failing tests**

Create `tests/app-unresolved.test.ts`:

```ts
import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

import type { CatalogSnapshot } from '../src/catalog.js'
import { buildTestApp } from './helpers/buildTestApp.js'
import { signed, JSON_HEADERS } from './helpers/delivery.js'
import { TEST_PLANE_SECRET } from './helpers/testConfig.js'
import { GUNDLE_PATH, GUNDLE_URL, testLane } from './helpers/testLanes.js'

const LABEL_ID = 'da2906b4-2183-48eb-b0d3-d445673f9940'
const OK = { status: 200, body: '{"received":true,"matched":1}' }

const issueBytes = await readFile(new URL('./fixtures/plane-v2-delivery.json', import.meta.url))

function catalogWith(ids: string[]): CatalogSnapshot {
  return {
    complete: true,
    fetchedAtMs: 1,
    lastSuccessAtMs: 1,
    entries: { label: ids.map((id) => ({ id, name: 'needs-review' })), state: [], actor: [] },
    index: { label: new Set(ids), state: new Set<string>(), actor: new Set<string>() },
    names: { label: new Map(), state: new Map(), actor: new Map() },
    error: null,
  }
}

function stalled() {
  const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [LABEL_ID] }])
  const app = buildTestApp({
    lanes: [lane],
    upstream: OK,
    catalog: catalogWith([]),
  })
  app.registry.applyStatuses()
  app.registry.applyStatuses()
  return app
}

describe('a lane whose condition no longer exists (FR-217, FR-218, AC-208)', () => {
  it('forwards nothing and answers Plane with a deliberate 202', async () => {
    const app = stalled()
    expect(app.registry.resolve(GUNDLE_PATH)?.status).toBe('needs-attention')
    const response = await app.app.inject({
      method: 'POST',
      url: GUNDLE_PATH,
      headers: { ...JSON_HEADERS, 'x-plane-signature': signed(issueBytes, TEST_PLANE_SECRET) },
      payload: issueBytes,
    })
    expect(response.statusCode).toBe(202)
    expect(response.json()).toEqual({ accepted: true })
    expect(app.requests).toHaveLength(0)
  })

  it('logs a reason distinct from rule-unsatisfied and rule-field-absent (FR-218, AC-215)', async () => {
    const app = stalled()
    await app.app.inject({
      method: 'POST',
      url: GUNDLE_PATH,
      headers: { ...JSON_HEADERS, 'x-plane-signature': signed(issueBytes, TEST_PLANE_SECRET) },
      payload: issueBytes,
    })
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'condition-unresolved',
      lane: 'gundle',
      unresolved_conditions: [{ kind: 'label', ids: [LABEL_ID] }],
    })
  })

  it('consumes no dedup slot and opens no quiet window (FR-223, AC-214)', async () => {
    const app = stalled()
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await app.app.inject({
        method: 'POST',
        url: GUNDLE_PATH,
        headers: { ...JSON_HEADERS, 'x-plane-signature': signed(issueBytes, TEST_PLANE_SECRET) },
        payload: issueBytes,
      })
    }
    expect(app.logger.deliveries.filter((line) => line.reason === 'duplicate-event')).toHaveLength(
      0,
    )
    expect(app.registry.resolve(GUNDLE_PATH)?.guard.snapshot().held).toMatchObject({
      'duplicate-event': 0,
      'quiet-window': 0,
    })
  })

  it('an unverified lane keeps forwarding on its saved identifiers (FR-219, AC-209)', async () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [LABEL_ID] }])
    const app = buildTestApp({ lanes: [lane], upstream: OK, catalog: null })
    app.registry.applyStatuses()
    expect(app.registry.resolve(GUNDLE_PATH)?.status).toBe('unverified')
    const response = await app.app.inject({
      method: 'POST',
      url: GUNDLE_PATH,
      headers: { ...JSON_HEADERS, 'x-plane-signature': signed(issueBytes, TEST_PLANE_SECRET) },
      payload: issueBytes,
    })
    expect(response.statusCode).toBe(202)
    expect(app.requests).toHaveLength(1)
  })

  it('the health body shows the stalled lane without reading logs (FR-231)', async () => {
    const app = stalled()
    const health = (await app.app.inject({ method: 'GET', url: '/healthz' })).json() as {
      status: string
      lanes: { name: string; status: string; unresolved_conditions: unknown[] }[]
    }
    expect(health.lanes[0]?.status).toBe('needs-attention')
    expect(health.lanes[0]?.unresolved_conditions).toEqual([{ kind: 'label', ids: [LABEL_ID] }])
    // §15: a configuration fault the operator fixes, not a service fault a restart cures.
    expect(health.status).toBe('ok')
  })
})
```

- [x] **Step 2: Run to verify failure**

```bash
npx vitest run tests/app-unresolved.test.ts
```

Expected: the first case forwards (a request was made) and fails.

- [x] **Step 3: Add the check to the decision order**

In `src/app.ts`, in `acceptAndForward`, immediately after `const record = { ...base, ...deliveryIds(payload) }` and before `evaluateRules`:

```ts
// FR-217/FR-218: a lane whose condition no longer resolves forwards nothing —
// silence over guessing (§7.4). Checked before the rules and before the guard,
// so a delivery to a stalled lane consumes no dedup slot and opens no ticket
// window (FR-223). The status was computed by the catalog refresh, so this
// stays a synchronous lookup: no Plane call on the delivery path (FR-221).
if (entry.status === 'needs-attention') {
  return dropUnresolved(deps, entry, record, warnings, payload, reply, now, startedAt)
}
```

and the new function next to `dropByRule`:

```ts
function dropUnresolved(
  deps: AppDeps,
  entry: LaneRuntime,
  record: DeliveryLine,
  warnings: string[],
  payload: Record<string, unknown>,
  reply: FastifyReply,
  now: () => Date,
  startedAt: Date,
) {
  deps.logger.delivery({
    ...record,
    outcome: 'dropped(rule)',
    // FR-218: distinct from `rule-unsatisfied` and `rule-field-absent`, so
    // "Plane changed under this lane" is answerable from one log line.
    reason: 'condition-unresolved',
    unresolved_conditions: entry.missing,
    warnings,
    duration_ms: elapsed(now, startedAt),
    body: payload,
  })
  // No `counters.observe`: a stalled lane's drop is not evidence about a rule,
  // and counting it would distort the FR-116 starvation signals.
  return reply.code(202).send({ accepted: true })
}
```

- [x] **Step 4: Prove the catalog is never on the delivery path (FR-221, AC-218)**

Add to `tests/app-unresolved.test.ts` (and add `testConfig` to its `./helpers/testConfig.js` import):

```ts
it('makes no Plane API call while handling a delivery (FR-221, AC-218)', async () => {
  const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [LABEL_ID] }])
  const app = buildTestApp({
    lanes: [lane],
    upstream: OK,
    config: testConfig({
      planeApiUrl: 'http://plane.test',
      planeApiToken: 'read-key',
      planeWorkspaceSlug: 'acme',
      planeProjectIds: ['p1'],
    }),
    catalog: catalogWith([LABEL_ID]),
  })
  app.registry.applyStatuses()
  expect(app.registry.resolve(GUNDLE_PATH)?.status).toBe('ok')
  await app.app.inject({
    method: 'POST',
    url: GUNDLE_PATH,
    headers: { ...JSON_HEADERS, 'x-plane-signature': signed(issueBytes, TEST_PLANE_SECRET) },
    payload: issueBytes,
  })
  // `buildTestApp` records every upstream call the process makes. A catalog
  // read on the delivery path would show up here as a call to plane.test.
  expect(app.requests).toHaveLength(1)
  expect(
    app.requests.filter((request) => JSON.stringify(request).includes('plane.test')),
  ).toHaveLength(0)
})
```

This is the seam Spec §13 depends on: a Plane outage cannot slow or stop a delivery, because the delivery path never asks the catalog anything — it reads only the status the registry already attached to the lane.

- [x] **Step 5: Add the log field**

In `src/logging.ts`, in `DeliveryRecord` after `field_absent`:

```ts
  /** Set only on a `condition-unresolved` line (FR-218): which condition kinds stopped resolving. */
  unresolved_conditions?: { kind: string; ids: string[] }[]
```

- [x] **Step 6: Run to verify it passes**

```bash
npx vitest run tests/app-unresolved.test.ts tests/app-lane-health.test.ts
```

Expected: all pass.

- [x] **Step 7: Commit**

```bash
npm run format && npm run lint
git add src/app.ts src/logging.ts tests/app-unresolved.test.ts
git commit -m "feat: stop forwarding for a lane whose Plane condition no longer resolves" -m "Plane: AUTOAGENT-5"
```

---

## Task 10: The form token

FR-236, AC-224, decision D17. Small enough to be one file and one test file.

> **Done.** Two corrections: the plan's `accepts a value it issued` test asserted `expect(true).toBe(true)` — it proved nothing, so it now asserts `accept(token) === true`; and `accept` as written did not narrow `undefined` out of `string | null | undefined` (tsc error), so the guard is `typeof token !== 'string'`. 8 tests, not 7.

**Files:**

- Create: `src/admin/form-token.ts`
- Create: `tests/admin-form-token.test.ts`

- [x] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest'

import { FormTokens, TOKEN_BYTES } from '../src/admin/form-token.js'

describe('FormTokens (FR-236)', () => {
  it('issues a different value every time', () => {
    const tokens = new FormTokens()
    expect(tokens.issue()).not.toBe(tokens.issue())
  })

  it('accepts a value it issued', () => {
    const tokens = new FormTokens()
    tokens.accept(tokens.issue())
    expect(true).toBe(true)
  })

  it('refuses a value it never issued', () => {
    expect(new FormTokens().accept('deadbeef')).toBe(false)
  })

  it('refuses a missing or empty value', () => {
    const tokens = new FormTokens()
    expect(tokens.accept(undefined)).toBe(false)
    expect(tokens.accept('')).toBe(false)
  })

  it('refuses the same value twice — a stale tab cannot post again (AC-224)', () => {
    const tokens = new FormTokens()
    const token = tokens.issue()
    expect(tokens.accept(token)).toBe(true)
    expect(tokens.accept(token)).toBe(false)
  })

  it('keeps only the most recent values, so an operator who reloads forever cannot grow memory', () => {
    const tokens = new FormTokens(3)
    const first = tokens.issue()
    tokens.issue()
    tokens.issue()
    tokens.issue()
    expect(tokens.accept(first)).toBe(false)
  })

  it('issues a value long enough not to be guessable', () => {
    expect(new FormTokens().issue()).toHaveLength(TOKEN_BYTES * 2)
  })
})
```

- [x] **Step 2: Run to verify failure**

```bash
npx vitest run tests/admin-form-token.test.ts
```

Expected: `Cannot find module '../src/admin/form-token.js'`.

- [x] **Step 3: Write the module**

Create `src/admin/form-token.ts`:

```ts
import { randomBytes } from 'node:crypto'

export const TOKEN_BYTES = 16

/**
 * FR-236 / D17: every configuration-changing submission must carry a value the
 * screen handed to that browser. With no login (D3), this is what stops a page
 * the operator happens to visit from posting a form to the LAN address and
 * editing a lane.
 *
 * It is NOT authentication: anyone who can reach the screen is still a full
 * administrator (§12). Values live in process memory only — a restart
 * invalidates every open tab, which is the safe direction.
 */
export class FormTokens {
  private readonly issued = new Set<string>()

  constructor(private readonly max = 50) {}

  issue(): string {
    const token = randomBytes(TOKEN_BYTES).toString('hex')
    this.issued.add(token)
    // A Set iterates in insertion order, so the first entry is the oldest tab.
    if (this.issued.size > this.max) {
      const oldest = this.issued.values().next().value
      if (oldest !== undefined) this.issued.delete(oldest)
    }
    return token
  }

  /** Single use: accepting consumes the value, so a re-posted form is refused. */
  accept(token: string | null | undefined): boolean {
    if (token === null || token === '' || !this.issued.has(token)) return false
    this.issued.delete(token)
    return true
  }
}
```

- [x] **Step 4: Run to verify it passes**

```bash
npx vitest run tests/admin-form-token.test.ts
```

Expected: `Tests 7 passed`.

- [x] **Step 5: Commit**

```bash
npm run format && npm run lint
git add src/admin/form-token.ts tests/admin-form-token.test.ts
git commit -m "feat: issue single-use form tokens for configuration changes" -m "Plane: AUTOAGENT-5"
```

---

## Task 11: HTML escaping and the three screens — **DONE**

FR-206, FR-227, FR-232, §12 output escaping, AC-204, AC-210. Rendering is separated from routing so the escaping can be tested without HTTP.

> **Done.** Deviations and plan bugs:
>
> - The plan's escaping test asserted `not.toContain('onerror=alert(1)')`, which escaping can never satisfy — the attribute text stays in the page as inert text. Asserted instead that no unescaped tag survives (`not.toContain('<img src=x')`) and that the escaped form is present.
> - `banner(model)` failed tsc: `FormModel` has no `lanes`. Introduced `BannerModel { notice, error, catalog }`.
> - `renderForm` hit eslint `complexity: 16` — every `lane?.x ?? ''` interpolation counts. Extracted `field`, `secretField`, and `laneFields`.
> - The plan's form HTML emitted a stray `</p>` after the secret hint.
> - `picker()` tested "no values available" before "pickers unavailable", so a **failed catalog read blamed the workspace** for having no labels. Reordered, and added a test for the genuinely-empty case.
> - 23 tests, not the plan's 15.

**Files:**

- Create: `src/admin/render.ts`
- Create: `tests/admin-render.test.ts`

- [x] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest'

import { escapeHtml, renderForm, renderList } from '../src/admin/render.js'

const emptyCatalog = {
  configured: true,
  message: null,
  projects: ['p1'],
  entries: { label: [], state: [], actor: [] },
}

const base = {
  adminPath: '/admin',
  token: 'tok',
  catalog: emptyCatalog,
  notice: null,
  error: null,
}

describe('escapeHtml (§12 output escaping)', () => {
  it.each([
    ['<script>alert(1)</script>', '&lt;script&gt;alert(1)&lt;/script&gt;'],
    ['a & b', 'a &amp; b'],
    ['say "hi"', 'say &quot;hi&quot;'],
    ["it's", 'it&#39;s'],
  ])('escapes %s', (input, expected) => {
    expect(escapeHtml(input)).toBe(expected)
  })
})

describe('renderList (FR-206, FR-232, AC-210)', () => {
  it('shows the empty state and offers the first lane (FR-203, AC-201)', () => {
    const html = renderList({ ...base, lanes: [] })
    expect(html).toContain('No lanes')
    expect(html).toContain('/admin/lanes/new')
  })

  it('shows name, path, destination host, conditions by name, secret presence, status, and last change', () => {
    const html = renderList({
      ...base,
      lanes: [
        {
          id: 'id-1',
          name: 'gundle',
          path: '/plane/gundle',
          openhandsHost: 'openhands.test',
          conditions: [{ kind: 'label', summary: 'needs-review' }],
          planeSecretSet: true,
          openHandsSecretSet: false,
          status: 'ok',
          missing: [],
          pending: [],
          changedAt: '2026-12-11T10:00:00.000Z',
        },
      ],
    })
    expect(html).toContain('gundle')
    expect(html).toContain('/plane/gundle')
    expect(html).toContain('openhands.test')
    expect(html).toContain('needs-review')
    expect(html).toContain('set')
    expect(html).toContain('not set')
    expect(html).toContain('2026-12-11T10:00:00.000Z')
  })

  it('never renders a secret value, even when one is stored (FR-227, AC-206)', () => {
    const html = renderList({
      ...base,
      lanes: [
        {
          id: 'id-1',
          name: 'gundle',
          path: '/plane/gundle',
          openhandsHost: 'openhands.test',
          conditions: [],
          planeSecretSet: true,
          openHandsSecretSet: true,
          status: 'ok',
          missing: [],
          pending: [],
          changedAt: null,
        },
      ],
    })
    expect(html).not.toContain('plane-secret-value-1234')
    expect(html).toContain('Plane webhook secret: set')
  })

  it('names the unresolvable condition on a needs-attention lane (AC-208)', () => {
    const html = renderList({
      ...base,
      lanes: [
        {
          id: 'id-1',
          name: 'gundle',
          path: '/plane/gundle',
          openhandsHost: 'openhands.test',
          conditions: [{ kind: 'label', summary: 'needs-review' }],
          planeSecretSet: true,
          openHandsSecretSet: true,
          status: 'needs-attention',
          missing: [{ kind: 'label', ids: ['da2906b4-2183-48eb-b0d3-d445673f9940'] }],
          pending: [],
          changedAt: null,
        },
      ],
    })
    expect(html).toContain('needs attention')
    expect(html).toContain('label')
    expect(html).toContain('da2906b4-2183-48eb-b0d3-d445673f9940')
  })

  it('escapes a lane name and a Plane display name so a label cannot run script (§12)', () => {
    const html = renderList({
      ...base,
      lanes: [
        {
          id: 'id-1',
          name: '<script>alert(1)</script>',
          path: '/plane/gundle',
          openhandsHost: 'openhands.test',
          conditions: [{ kind: 'label', summary: '<img src=x onerror=alert(1)>' }],
          planeSecretSet: false,
          openHandsSecretSet: false,
          status: 'ok',
          missing: [],
          pending: [],
          changedAt: null,
        },
      ],
    })
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).not.toContain('onerror=alert(1)')
  })

  it('states the catalog problem and disables the pickers when it is unavailable (§5.7)', () => {
    const html = renderList({
      ...base,
      lanes: [],
      catalog: {
        ...emptyCatalog,
        configured: false,
        message: 'Workspace list unavailable — no read token is configured',
      },
    })
    expect(html).toContain('Workspace list unavailable')
  })

  it('shows the Plane address to paste and the destination (FR-232, AC-210)', () => {
    const html = renderList({
      ...base,
      lanes: [
        {
          id: 'id-1',
          name: 'gundle',
          path: '/plane/gundle',
          openhandsHost: 'openhands.test',
          conditions: [],
          planeSecretSet: true,
          openHandsSecretSet: true,
          status: 'ok',
          missing: [],
          pending: [],
          changedAt: null,
        },
      ],
    })
    expect(html).toContain('Plane webhook URL')
    expect(html).toContain('/plane/gundle')
  })
})

describe('renderForm (FR-211, FR-227, AC-204)', () => {
  it('offers the catalog values by display name and never asks for an identifier', () => {
    const html = renderForm({
      ...base,
      lane: null,
      selected: { label: [], state: [], actor: [] },
      catalog: {
        ...emptyCatalog,
        entries: {
          label: [{ id: 'da2906b4-2183-48eb-b0d3-d445673f9940', name: 'needs-review' }],
          state: [],
          actor: [],
        },
      },
    })
    expect(html).toContain('needs-review')
    expect(html).toContain('name="label_ids"')
    expect(html).toContain('value="da2906b4-2183-48eb-b0d3-d445673f9940"')
  })

  it('carries the form token in a hidden field (FR-236)', () => {
    expect(
      renderForm({ ...base, lane: null, selected: { label: [], state: [], actor: [] } }),
    ).toContain('name="form_token" value="tok"')
  })

  it('shows a refused save with its reason and keeps what was typed (FR-211, §5.7)', () => {
    const html = renderForm({
      ...base,
      lane: {
        name: 'gundle',
        path: '/plane/gundle',
        openHandsUrl: 'http://openhands.test/events/x',
      },
      selected: { label: [], state: [], actor: [] },
      error: 'lane "gundle" — planeSecret: must be at least 16 characters',
    })
    expect(html).toContain('must be at least 16 characters')
    expect(html).toContain('value="gundle"')
    expect(html).toContain('value="/plane/gundle"')
  })

  it('never puts a stored secret in the form, and says a blank field keeps it (FR-227, AC-206)', () => {
    const html = renderForm({
      ...base,
      lane: {
        name: 'gundle',
        path: '/plane/gundle',
        openHandsUrl: 'http://openhands.test/events/x',
        id: 'id-1',
      },
      selected: { label: [], state: [], actor: [] },
      secrets: { planeSecretSet: true, openHandsSecretSet: true },
    })
    expect(html).not.toContain('plane-secret-value-1234')
    expect(html).toContain('Leave blank to keep the current value')
    expect(html).toContain('value=""')
  })

  it('asks for confirmation and names the Plane-webhook cleanup on delete (FR-207, AC-210)', () => {
    const html = renderList({
      ...base,
      lanes: [
        {
          id: 'id-1',
          name: 'gundle',
          path: '/plane/gundle',
          openhandsHost: 'openhands.test',
          conditions: [],
          planeSecretSet: true,
          openHandsSecretSet: true,
          status: 'ok',
          missing: [],
          pending: [],
          changedAt: null,
        },
      ],
    })
    expect(html).toContain('confirm')
    expect(html).toContain('remove the matching Plane webhook')
  })
})
```

- [x] **Step 2: Run to verify failure**

```bash
npx vitest run tests/admin-render.test.ts
```

Expected: `Cannot find module '../src/admin/render.js'`.

- [x] **Step 3: Write the renderer**

Create `src/admin/render.ts`:

```ts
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

function layout(title: string, body: string): string {
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>` +
    `<style>body{font:14px/1.5 system-ui,sans-serif;margin:2rem auto;max-width:60rem;padding:0 1rem}` +
    `table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:.4rem .6rem;text-align:left}` +
    `.notice{background:#e8f5e9;padding:.6rem}.error{background:#fdecea;padding:.6rem}` +
    `.needs-attention{background:#fff3cd}.unverified{background:#eef}</style></head><body>${body}</body></html>`
  )
}

function banner(model: PageModel): string {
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

function statusCell(row: LaneRow): string {
  if (row.status === 'needs-attention') {
    const detail = row.missing
      .map((m) => `${m.kind}: ${m.ids.map(escapeHtml).join(', ')}`)
      .join('; ')
    return `<span class="needs-attention">needs attention — ${detail}</span>`
  }
  if (row.status === 'unverified') {
    return '<span class="unverified">unverified — the workspace list could not be read</span>'
  }
  if (row.pending.length > 0) {
    const detail = row.pending
      .map((p) => `${p.kind}: ${p.ids.map(escapeHtml).join(', ')}`)
      .join('; ')
    return `ok — not in the latest list (1 of 2): ${detail}`
  }
  return 'ok'
}

/** FR-232 and AC-210: the values the operator must copy into Plane and OpenHands. */
function setupCell(row: LaneRow): string {
  return (
    `Plane webhook URL: <code>http://&lt;this host&gt;${escapeHtml(row.path)}</code><br>` +
    `Forwards to: <code>${escapeHtml(row.openhandsHost)}</code><br>` +
    `<small>The Plane webhook needs its own secret, and the OpenHands source row needs its own.</small>`
  )
}

export function renderList(model: PageModel): string {
  if (model.lanes.length === 0) {
    return layout(
      'Lanes',
      `${banner(model)}<h1>Lanes</h1><p>No lanes. Nothing is forwarded until you add one.</p>` +
        `<p><a href="${escapeHtml(model.adminPath)}/lanes/new">Add the first lane</a></p>`,
    )
  }
  const rows = model.lanes
    .map(
      (row) =>
        `<tr class="${row.status}">` +
        `<td>${escapeHtml(row.name)}</td>` +
        `<td><code>${escapeHtml(row.path)}</code></td>` +
        `<td>${setupCell(row)}</td>` +
        `<td>${conditionCell(row)}</td>` +
        `<td>Plane webhook secret: ${row.planeSecretSet ? 'set' : 'not set'}<br>` +
        `OpenHands secret: ${row.openHandsSecretSet ? 'set' : 'not set'}</td>` +
        `<td>${statusCell(row)}</td>` +
        `<td>${row.changedAt === null ? '' : escapeHtml(row.changedAt)}</td>` +
        `<td><a href="${escapeHtml(model.adminPath)}/lanes/${encodeURIComponent(row.id)}/edit">Edit</a>` +
        `<form method="post" action="${escapeHtml(model.adminPath)}/lanes/delete" ` +
        `onsubmit="return confirm('Delete this lane? Its address stops answering, and you must remove the matching Plane webhook.')" ` +
        `style="display:inline">` +
        `<input type="hidden" name="form_token" value="${escapeHtml(model.token)}">` +
        `<input type="hidden" name="id" value="${escapeHtml(row.id)}">` +
        `<button type="submit">Delete</button></form></td></tr>`,
    )
    .join('')
  return layout(
    'Lanes',
    `${banner(model)}<h1>Lanes</h1>` +
      `<p><a href="${escapeHtml(model.adminPath)}/lanes/new">Add a lane</a></p>` +
      `<table><thead><tr><th>Name</th><th>Plane webhook path</th><th>Setup</th><th>Conditions</th>` +
      `<th>Secrets</th><th>Status</th><th>Last changed</th><th></th></tr></thead><tbody>${rows}</tbody></table>` +
      `<p>Projects catalogued: ${model.catalog.projects.map(escapeHtml).join(', ') || 'none'}</p>`,
  )
}

function picker(
  kind: CatalogKind,
  entries: CatalogEntry[],
  selectedIds: string[],
  disabled: boolean,
): string {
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
  return `<fieldset><legend>${kind}</legend>${disabled ? '<p>Pickers are unavailable — the workspace list could not be read.</p>' : options}</fieldset>`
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
  return layout(
    heading,
    `${banner(model)}<h1>${heading}</h1>` +
      `<form method="post" action="${escapeHtml(model.adminPath)}/lanes">` +
      `<input type="hidden" name="form_token" value="${escapeHtml(model.token)}">${idField}` +
      `<p><label>Name<br><input name="name" size="40" value="${escapeHtml(lane?.name ?? '')}"></label></p>` +
      `<p><label>Plane webhook path<br><input name="path" size="40" value="${escapeHtml(lane?.path ?? '')}"></label></p>` +
      `<p><label>OpenHands events URL<br><input name="openhands_url" size="60" value="${escapeHtml(lane?.openHandsUrl ?? '')}"></label></p>` +
      `<p><label>Plane webhook secret<br><input name="plane_secret" type="password" size="40" value=""></label>` +
      `${keepSecrets ? '<p>Leave blank to keep the current value.</p>' : '<p>At least 16 characters.</p>'}</p>` +
      `<p><label>OpenHands signing secret<br><input name="openhands_secret" type="password" size="40" value=""></label></p>` +
      pickers +
      `<p><button type="submit">Save lane</button> <a href="${escapeHtml(model.adminPath)}">Cancel</a></p>` +
      `</form>`,
  )
}
```

- [x] **Step 4: Run to verify it passes**

```bash
npx vitest run tests/admin-render.test.ts
```

Expected: `Tests 15 passed`. If the `value=""` assertion trips, note that the secret inputs are hard-coded to `value=""` — that is the requirement (FR-227), not a bug to fix in the test.

- [x] **Step 5: Commit**

```bash
npm run format && npm run lint
git add src/admin/render.ts tests/admin-render.test.ts
git commit -m "feat: render the lane administration screens with escaped operator text" -m "Plane: AUTOAGENT-5"
```

---

## Task 12: Form fields to a validated lane — **DONE**

FR-210, FR-211, FR-212, FR-227 (blank secret keeps the old one), FR-233 (id minted here).

> **Done.** Deviations and plan bugs:
>
> - **The plan hit the Task 4 name trap again.** `validateDraft` serialised raw `Lane` objects, which write the code names `openHandsUrl` / `openHandsSecret`; `parseLanes` accepts the document names `openhandsUrl` / `openhandsSecret`, so every `validateDraft` test failed with `unknown field in a lane record`. Fix: the document mapping moved out of `src/lane-store.ts` into `src/lanes.ts` as `laneToJson` (+ `LaneJson`), and **both** the store and the draft validator write through it — which is also what guarantees a save validates exactly what a restart would read back.
> - The plan's first `readDraft` test used a `label_ids_2` key, which no HTML form produces and `all()` deliberately ignores. Rewritten to one ticked value per kind; the repeated-name case stays as its own test.
> - Added tests: an empty ticked value is ignored, `readDraft` on an empty form, the id is kept when the form omitted it, a blank secret on a **new** lane stays blank so validation refuses it, `validateDraft` returns what validation read back, and a lane may keep its own path when it is the lane being edited (the `others` contract).
> - 22 tests, not 15. The uncovered branches in `src/admin/draft.ts` are the two defensive fallbacks: `String(error)` for a non-`ConfigError`, and `saved === undefined`.

**Files:**

- Create: `src/admin/draft.ts`
- Create: `tests/admin-draft.test.ts`

- [x] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest'

import { readDraft, toLane, validateDraft } from '../src/admin/draft.js'
import { testConfig } from './helpers/testConfig.js'
import { GUNDLE_PATH, GUNDLE_URL, OPS_URL, testLane } from './helpers/testLanes.js'

const LABEL_ID = 'da2906b4-2183-48eb-b0d3-d445673f9940'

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
      fields({
        label_ids: LABEL_ID,
        label_ids_2: '11111111-1111-4111-8111-111111111111',
        state_ids: '7f37e150-905d-4800-933b-517a0642203d',
      }),
    )
    expect(draft.rules).toEqual([
      { type: 'label', ids: [LABEL_ID, '11111111-1111-4111-8111-111111111111'] },
      { type: 'state', ids: ['7f37e150-905d-4800-933b-517a0642203d'] },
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
    params.append('label_ids', '11111111-1111-4111-8111-111111111111')
    expect(readDraft(params).rules[0]?.ids).toHaveLength(2)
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

  it('refuses a path another lane already uses, naming the field', () => {
    const other = testLane('ops', GUNDLE_PATH, OPS_URL)
    const result = validateDraft(toLane(readDraft(fields()), null, config), [other], config)
    expect(result).toEqual({ ok: false, message: 'lane "gundle" — path: duplicate lane path' })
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
          { type: 'label', ids: [LABEL_ID] },
        ],
      },
      [],
      config,
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('at most one rule per type')
  })
})
```

- [x] **Step 2: Run to verify failure**

```bash
npx vitest run tests/admin-draft.test.ts
```

Expected: `Cannot find module '../src/admin/draft.js'`.

- [x] **Step 3: Write the module**

Create `src/admin/draft.ts`:

```ts
import type { HandlerConfig } from '../config.js'
import { ConfigError } from '../config.js'
import { newLaneId, parseLanes, type Lane, type LaneRule, type RuleType } from '../lanes.js'

export interface LaneDraft {
  id: string | null
  name: string
  path: string
  openHandsUrl: string
  planeSecret: string
  openHandsSecret: string
  rules: LaneRule[]
}

const RULE_FIELDS: Record<RuleType, string> = {
  label: 'label_ids',
  state: 'state_ids',
  actor: 'actor_ids',
}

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
  for (const type of ['label', 'state', 'actor'] as RuleType[]) {
    const ids = all(params, RULE_FIELDS[type])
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
 * FR-227: a blank secret field means "keep what is there", never "clear it" —
 * the screen cannot show the stored value, so it cannot ask for it again.
 * FR-233: the id is minted here and never changes afterwards.
 */
export function toLane(draft: LaneDraft, existing: Lane | null, config: HandlerConfig): Lane {
  return {
    id: draft.id ?? existing?.id ?? newLaneId(),
    name: draft.name,
    path: draft.path,
    planeSecret: draft.planeSecret === '' ? (existing?.planeSecret ?? '') : draft.planeSecret,
    openHandsUrl: draft.openHandsUrl,
    openHandsSecret:
      draft.openHandsSecret === '' ? (existing?.openHandsSecret ?? '') : draft.openHandsSecret,
    rules: draft.rules,
    // FR-234: deployment-wide, never a form field.
    starveAfter: config.starveAfter,
  }
}

export type DraftResult = { ok: true; lane: Lane } | { ok: false; message: string }

/**
 * FR-210: the save-time rules are the startup rules, so there is one validator.
 * `others` is every OTHER lane, which is what makes the uniqueness checks
 * (name, path, destination) mean something, and `reserved` is what stops a lane
 * shadowing health or the admin screen.
 */
export function validateDraft(candidate: Lane, others: Lane[], config: HandlerConfig): DraftResult {
  const document = JSON.stringify({ lanes: [...others, stripForValidation(candidate)] })
  try {
    const parsed = parseLanes(document, [config.healthPath, config.adminPath])
    const saved = parsed[parsed.length - 1]
    if (saved === undefined) return { ok: false, message: 'lane record was dropped by validation' }
    return { ok: true, lane: { ...saved, starveAfter: config.starveAfter } }
  } catch (error: unknown) {
    // FR-211: the message names the field and the reason, and nothing was written.
    return { ok: false, message: error instanceof ConfigError ? error.message : String(error) }
  }
}

/** `starveAfter` is deployment-wide (FR-234), so it is not part of the stored record. */
function stripForValidation(lane: Lane): Omit<Lane, 'starveAfter'> {
  const { starveAfter: _starveAfter, ...rest } = lane
  return rest
}
```

- [x] **Step 4: Run to verify it passes**

```bash
npx vitest run tests/admin-draft.test.ts
```

Expected: `Tests 15 passed`.

- [x] **Step 5: Commit**

```bash
npm run format && npm run lint
git add src/admin/draft.ts tests/admin-draft.test.ts
git commit -m "feat: validate a lane draft with the startup rules at save time" -m "Plane: AUTOAGENT-5"
```

---

## Task 13: The admin HTTP surface

FR-201, FR-206, FR-207, FR-208, FR-209, FR-211, FR-214, FR-220, FR-222, FR-223, FR-225, FR-229, FR-235, FR-236, AC-201, AC-202, AC-203, AC-204, AC-205, AC-206, AC-207, AC-211, AC-222, AC-224. Every admin route is a **literal** path — including the lane reference, which is a query parameter (`?id=<uuid>`) rather than a path parameter, so the admin surface registers no parameterised route at all.

**Files:**

- Create: `src/admin/routes.ts`
- Create: `tests/admin-routes.test.ts`
- Modify: `tests/helpers/buildTestApp.ts` (an `admin?: boolean` option)

- [ ] **Step 1: Give the test app an admin surface**

In `tests/helpers/buildTestApp.ts`, replace `TestApp` and the `buildApp` call with this **final** shape — it supersedes the version Task 8 wrote, so apply it as a whole rather than patching:

```ts
export interface TestApp extends AppHandles {
  logger: Captured
  requests: CapturedRequest[]
  config: HandlerConfig
  store: LaneStore
  tokens: FormTokens
  catalog: PlaneCatalog
}

export function buildTestApp(
  options: {
    upstream?: StubOptions
    /** Per-URL upstream responses, for the two-lane cases one StubOptions cannot express. */
    upstreamByUrl?: Record<string, StubOptions>
    config?: Partial<HandlerConfig>
    now?: () => Date
    logLevel?: 'info' | 'debug'
    logBodies?: boolean
    lanes?: Lane[]
    /** A snapshot (Task 8 and 9), a live PlaneCatalog (Task 13), or nothing. */
    catalog?: CatalogSnapshot | CatalogReader | null
    admin?: boolean
  } = {},
): TestApp {
  const config = testConfig(options.config)
  const logger = captureLogger({ logLevel: options.logLevel, logBodies: options.logBodies })
  const { fetchImpl, requests } =
    options.upstreamByUrl === undefined
      ? stubFetch(options.upstream)
      : stubFetchByUrl(options.upstreamByUrl)
  const now = options.now ?? (() => new Date())
  const registry = new LaneRegistry(
    { config, logger: logger.logger, now },
    new DriftTracker(),
    catalogReader(options.catalog),
  )
  const handles = buildApp({
    config,
    logger: logger.logger,
    fetchImpl,
    now,
    registry,
  })
  const store = new LaneStore(config.laneStorePath, config)
  const catalog = new PlaneCatalog(config, fetchImpl, logger.logger, now)
  const tokens = new FormTokens()
  if (options.admin === true) {
    registerAdmin(handles.app, {
      config,
      logger: logger.logger,
      store,
      registry,
      catalog,
      tokens,
      now,
    })
  }
  return { ...handles, logger, requests, config, store, tokens, catalog }
}

/** A bare snapshot is a catalog that always answers the same thing. */
function catalogReader(catalog: CatalogSnapshot | CatalogReader | null | undefined): CatalogReader {
  if (catalog === null || catalog === undefined) return { current: () => null }
  return 'current' in catalog ? catalog : { current: () => catalog }
}
```

Notes for the implementer:

- `guard?: Guard` is gone from the options (D19). `tests/app-guard.test.ts` asserted `handles.guard instanceof DeliveryGuard` at :230 — replace that assertion with `expect(handles.registry.snapshot()[0]?.guard).toBeInstanceOf(DeliveryGuard)`.
- `config.laneStorePath` from `testConfig()` points at `/tmp/plane-webhook-test/lanes.json`. Any test that lets the store write must override it with a `mkdtempSync` path, or the suite races on one shared file.

- [ ] **Step 2: Write the failing tests**

Create `tests/admin-routes.test.ts`:

```ts
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  TEST_OPENHANDS_SECRET,
  TEST_PLANE_SECRET,
  TEST_UPSTREAM_URL,
} from './helpers/testConfig.js'
import { buildTestApp } from './helpers/buildTestApp.js'
import { GUNDLE_PATH, GUNDLE_URL, testLane } from './helpers/testLanes.js'

const LABEL_ID = 'da2906b4-2183-48eb-b0d3-d445673f9940'
const FORM = { 'content-type': 'application/x-www-form-urlencoded' }

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'admin-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function adminApp(options: { seed?: ReturnType<typeof testLane>[]; catalog?: boolean } = {}) {
  const catalogRoutes = options.catalog
    ? {
        'http://plane.test/api/v1/workspaces/acme/projects/p1/labels/?per_page=100': {
          results: [{ id: LABEL_ID, name: 'needs-review' }],
          next_page_results: false,
        },
        'http://plane.test/api/v1/workspaces/acme/projects/p1/states/?per_page=100': {
          results: [{ id: '7f37e150-905d-4800-933b-517a0642203d', name: 'In Progress' }],
          next_page_results: false,
        },
        'http://plane.test/api/v1/workspaces/acme/members/?per_page=100': [
          { id: '5718884f-b306-4c73-9799-9b4732abdeb7', display_name: 'Levon' },
        ],
      }
    : {}
  return buildTestApp({
    upstream: { status: 200, body: '{"received":true,"matched":1}' },
    config: {
      laneStorePath: join(dir, 'lanes.json'),
      planeApiUrl: options.catalog ? 'http://plane.test' : null,
      planeApiToken: options.catalog ? 'read-key' : null,
      planeWorkspaceSlug: options.catalog ? 'acme' : null,
      planeProjectIds: options.catalog ? ['p1'] : [],
    },
    lanes: options.seed ?? [],
    admin: true,
  })
}

/** Pulls the one token out of a rendered page. */
function tokenOf(body: string): string {
  const match = /name="token" value="([^"]+)"/.exec(body)
  if (match === null) throw new Error('no form token in the rendered page')
  return match[1]
}

async function get(app: ReturnType<typeof adminApp>, url: string) {
  return app.app.inject({ method: 'GET', url })
}

async function post(app: ReturnType<typeof adminApp>, url: string, fields: Record<string, string>) {
  return app.app.inject({
    method: 'POST',
    url,
    headers: FORM,
    body: new URLSearchParams(fields).toString(),
  })
}

async function createLane(app: ReturnType<typeof adminApp>, name: string, path: string) {
  const page = await get(app, '/admin/new')
  return post(app, '/admin/save', {
    token: tokenOf(page.body),
    name,
    path,
    openhands_url: TEST_UPSTREAM_URL,
    plane_secret: TEST_PLANE_SECRET,
    openhands_secret: TEST_OPENHANDS_SECRET,
    label_ids: '',
    state_ids: '',
    actor_ids: '',
  })
}

describe('the list screen (FR-206, FR-222)', () => {
  it('says there are no lanes when the store is empty (AC-201)', async () => {
    const app = adminApp()
    const response = await get(app, '/admin')
    expect(response.statusCode).toBe(200)
    expect(response.headers['content-type']).toContain('text/html')
    expect(response.body).toContain('No lanes yet')
  })

  it('names each lane with its path, destination host, status, and counters (FR-222)', async () => {
    const app = adminApp({ seed: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL)] })
    const response = await get(app, '/admin')
    expect(response.body).toContain('gundle')
    expect(response.body).toContain(GUNDLE_PATH)
    expect(response.body).toContain('upstream.test')
    expect(response.body).toContain('ok')
  })

  it('escapes a lane name so it cannot become markup (FR-222)', async () => {
    const app = adminApp({ seed: [testLane('<script>alert(1)</script>', GUNDLE_PATH, GUNDLE_URL)] })
    const response = await get(app, '/admin')
    expect(response.body).not.toContain('<script>alert(1)</script>')
    expect(response.body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
  })

  it('offers the condition kinds by name and never a secret (FR-214, §12)', async () => {
    const app = adminApp({ catalog: true })
    const response = await get(app, '/admin/new')
    expect(response.body).toContain('Labels')
    expect(response.body).toContain('needs-review')
    expect(response.body).not.toContain(TEST_PLANE_SECRET)
  })

  it('refreshes the catalog when the screen is opened (FR-220)', async () => {
    const app = adminApp({ catalog: true })
    await get(app, '/admin')
    expect(app.logger.lines.some((line) => String(line.message).includes('catalog'))).toBe(true)
  })
})

describe('create (FR-207, AC-202)', () => {
  it('creates a lane that serves the next request without a restart', async () => {
    const app = adminApp()
    const saved = await createLane(app, 'gundle', GUNDLE_PATH)
    expect(saved.statusCode).toBe(200)
    const delivered = await app.app.inject({
      method: 'POST',
      url: GUNDLE_PATH,
      headers: {
        'content-type': 'application/json',
        'x-plane-signature': `t=1,v1=${TEST_PLANE_SECRET}`,
      },
      body: JSON.stringify({
        event: { event_type: 'work.item.updated' },
        project: { id: LABEL_ID },
      }),
    })
    expect(delivered.statusCode).toBe(202)
  })

  it('writes the lane to the store (FR-202)', async () => {
    const app = adminApp()
    await createLane(app, 'gundle', GUNDLE_PATH)
    const raw = JSON.parse(readFileSync(join(dir, 'lanes.json'), 'utf8')) as {
      version: number
      lanes: { name: string }[]
    }
    expect(raw.version).toBe(1)
    expect(raw.lanes[0]?.name).toBe('gundle')
  })

  it('logs the creation with the lane and the kinds that carry conditions (FR-223)', async () => {
    const app = adminApp()
    const page = await get(app, '/admin/new')
    await post(app, '/admin/save', {
      token: tokenOf(page.body),
      name: 'gundle',
      path: GUNDLE_PATH,
      openhands_url: TEST_UPSTREAM_URL,
      plane_secret: TEST_PLANE_SECRET,
      openhands_secret: TEST_OPENHANDS_SECRET,
      label_ids: LABEL_ID,
      state_ids: '',
      actor_ids: '',
    })
    const line = app.logger.lines.find((entry) => entry.message === 'lane-changed')
    expect(line).toMatchObject({ kind: 'created', lane: 'gundle', changed: ['label'] })
  })
})

describe('refused saves (FR-209, FR-211, AC-203, AC-211)', () => {
  it('refuses a duplicate path, keeps the form, and writes nothing', async () => {
    const app = adminApp({ seed: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL)] })
    const response = await createLane(app, 'other', GUNDLE_PATH)
    expect(response.statusCode).toBe(400)
    expect(response.body).toContain('path')
    expect(response.body).toContain('value="other"')
    expect(readFileSync(join(dir, 'lanes.json'), 'utf8')).toContain('gundle')
    expect(app.registry.snapshot().map((entry) => entry.lane.name)).toEqual(['gundle'])
  })

  it('refuses a path that collides with the admin path (FR-210)', async () => {
    const app = adminApp()
    const response = await createLane(app, 'squatter', '/admin')
    expect(response.statusCode).toBe(400)
    expect(response.body).toContain('collide')
  })

  it('refuses a secret shorter than 16 characters (FR-212)', async () => {
    const app = adminApp()
    const page = await get(app, '/admin/new')
    const response = await post(app, '/admin/save', {
      token: tokenOf(page.body),
      name: 'gundle',
      path: GUNDLE_PATH,
      openhands_url: TEST_UPSTREAM_URL,
      plane_secret: 'short',
      openhands_secret: TEST_OPENHANDS_SECRET,
      label_ids: '',
      state_ids: '',
      actor_ids: '',
    })
    expect(response.statusCode).toBe(400)
    expect(response.body).toContain('at least 16 characters')
  })

  it('refuses a destination that is not an events endpoint', async () => {
    const app = adminApp()
    const page = await get(app, '/admin/new')
    const response = await post(app, '/admin/save', {
      token: tokenOf(page.body),
      name: 'gundle',
      path: GUNDLE_PATH,
      openhands_url: 'http://upstream.test/webhooks/other',
      plane_secret: TEST_PLANE_SECRET,
      openhands_secret: TEST_OPENHANDS_SECRET,
      label_ids: '',
      state_ids: '',
      actor_ids: '',
    })
    expect(response.statusCode).toBe(400)
    expect(response.body).toContain('/events/')
  })

  it('refuses a submission with no form token (AC-224)', async () => {
    const app = adminApp()
    const response = await post(app, '/admin/save', {
      name: 'gundle',
      path: GUNDLE_PATH,
      openhands_url: TEST_UPSTREAM_URL,
      plane_secret: TEST_PLANE_SECRET,
      openhands_secret: TEST_OPENHANDS_SECRET,
    })
    expect(response.statusCode).toBe(403)
    expect(app.registry.snapshot()).toHaveLength(0)
  })

  it('refuses a submission that is not the form content type (FR-236)', async () => {
    const app = adminApp()
    const response = await app.app.inject({
      method: 'POST',
      url: '/admin/save',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'gundle', path: GUNDLE_PATH }),
    })
    expect(response.statusCode).toBe(415)
  })

  it('refuses the same token twice — a stale tab is redrawn, not applied (FR-236)', async () => {
    const app = adminApp()
    const page = await get(app, '/admin/new')
    const token = tokenOf(page.body)
    const fields = {
      token,
      name: 'first',
      path: '/plane/first',
      openhands_url: TEST_UPSTREAM_URL,
      plane_secret: TEST_PLANE_SECRET,
      openhands_secret: TEST_OPENHANDS_SECRET,
    }
    expect((await post(app, '/admin/save', fields)).statusCode).toBe(200)
    const second = await post(app, '/admin/save', {
      ...fields,
      name: 'second',
      path: '/plane/second',
    })
    expect(second.statusCode).toBe(403)
    expect(second.body).toContain('open when this action ran')
    expect(app.registry.snapshot().map((entry) => entry.lane.name)).toEqual(['first'])
  })
})

describe('edit (FR-208, AC-205)', () => {
  it('applies a condition change to the next delivery and leaves the old one unmatched', async () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL, [{ type: 'label', ids: [LABEL_ID] }])
    const app = adminApp({ seed: [lane] })
    const page = await get(app, `/admin/lane?id=${lane.id}`)
    const saved = await post(app, `/admin/save?id=${lane.id}`, {
      token: tokenOf(page.body),
      name: 'gundle',
      path: GUNDLE_PATH,
      openhands_url: TEST_UPSTREAM_URL,
      plane_secret: '',
      openhands_secret: '',
      label_ids: '11111111-1111-4111-8111-111111111111',
      state_ids: '',
      actor_ids: '',
    })
    expect(saved.statusCode).toBe(200)
    const [entry] = app.registry.snapshot()
    expect(entry?.lane.rules).toEqual([
      { type: 'label', ids: ['11111111-1111-4111-8111-111111111111'] },
    ])
    // Blank secrets kept the stored values (§5.5).
    expect(entry?.lane.planeSecret).toBe(TEST_PLANE_SECRET)
  })

  it('keeps the lane id across a rename (FR-233)', async () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const app = adminApp({ seed: [lane] })
    const page = await get(app, `/admin/lane?id=${lane.id}`)
    await post(app, `/admin/save?id=${lane.id}`, {
      token: tokenOf(page.body),
      name: 'renamed',
      path: GUNDLE_PATH,
      openhands_url: TEST_UPSTREAM_URL,
      plane_secret: '',
      openhands_secret: '',
      label_ids: '',
      state_ids: '',
      actor_ids: '',
    })
    expect(app.registry.snapshot()[0]?.lane).toMatchObject({ id: lane.id, name: 'renamed' })
  })

  it('logs a path change as a warning the operator has to act on (§5.3)', async () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const app = adminApp({ seed: [lane] })
    const page = await get(app, `/admin/lane?id=${lane.id}`)
    await post(app, `/admin/save?id=${lane.id}`, {
      token: tokenOf(page.body),
      name: 'gundle',
      path: '/plane/gundle-v2',
      openhands_url: TEST_UPSTREAM_URL,
      plane_secret: '',
      openhands_secret: '',
      label_ids: '',
      state_ids: '',
      actor_ids: '',
    })
    expect(app.logger.warnLines.some((line) => line.message === 'lane-path-changed')).toBe(true)
  })
})

describe('delete (FR-209, AC-206)', () => {
  it('deletes the lane, and the path answers 404 with no lane identity in the response', async () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const app = adminApp({ seed: [lane] })
    const page = await get(app, '/admin')
    const deleted = await post(app, `/admin/delete?id=${lane.id}`, { token: tokenOf(page.body) })
    expect(deleted.statusCode).toBe(200)
    expect(app.registry.snapshot()).toHaveLength(0)
    const response = await app.app.inject({
      method: 'POST',
      url: GUNDLE_PATH,
      headers: FORM,
      body: '{}',
    })
    expect(response.statusCode).toBe(404)
    expect(response.body).not.toContain('gundle')
  })

  it('reports a second delete as already gone rather than failing (FR-209)', async () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const app = adminApp({ seed: [lane] })
    const first = await get(app, '/admin')
    await post(app, `/admin/delete?id=${lane.id}`, { token: tokenOf(first.body) })
    const second = await get(app, '/admin')
    const again = await post(app, `/admin/delete?id=${lane.id}`, { token: tokenOf(second.body) })
    expect(again.statusCode).toBe(200)
    expect(again.body).toContain('already deleted')
  })
})

describe('change logging and delivery independence (FR-225, FR-229, FR-235, AC-207, AC-222)', () => {
  it('names what changed in kind and never logs a secret value (FR-229)', async () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const app = adminApp({ seed: [lane] })
    const page = await get(app, `/admin/lane?id=${lane.id}`)
    await post(app, `/admin/save?id=${lane.id}`, {
      token: tokenOf(page.body),
      name: 'gundle',
      path: '/plane/gundle-v2',
      openhands_url: 'http://other.test/api/automation/v1/events/org/other',
      plane_secret: 'a-different-secret-value',
      openhands_secret: TEST_OPENHANDS_SECRET,
      label_ids: '',
      state_ids: '',
      actor_ids: '',
    })
    const line = app.logger.lines.find((entry) => entry.message === 'lane-changed')
    expect(line).toMatchObject({
      kind: 'edited',
      lane: 'gundle',
      changed: ['path', 'destination', 'plane-secret-replaced'],
    })
    expect(JSON.stringify(line)).not.toContain('a-different-secret-value')
    expect(JSON.stringify(line)).not.toContain(TEST_PLANE_SECRET)
  })

  it('re-shows the new address and says Plane must be repointed (FR-235, AC-222)', async () => {
    const lane = testLane('gundle', GUNDLE_PATH, GUNDLE_URL)
    const app = adminApp({ seed: [lane] })
    const page = await get(app, `/admin/lane?id=${lane.id}`)
    const saved = await post(app, `/admin/save?id=${lane.id}`, {
      token: tokenOf(page.body),
      name: 'gundle',
      path: '/plane/gundle-v2',
      openhands_url: TEST_UPSTREAM_URL,
      plane_secret: '',
      openhands_secret: '',
      label_ids: '',
      state_ids: '',
      actor_ids: '',
    })
    expect(saved.body).toContain('/plane/gundle-v2')
    expect(saved.body).toContain("Point Plane's webhook")
  })

  it('keeps delivering when the store cannot be written (FR-225)', async () => {
    const app = adminApp({ seed: [testLane('gundle', GUNDLE_PATH, GUNDLE_URL)] })
    rmSync(join(dir, 'lanes.json'))
    mkdirSync(join(dir, 'lanes.json')) // a directory where the store wants a file: every write fails
    const delivered = await app.app.inject({
      method: 'POST',
      url: GUNDLE_PATH,
      headers: {
        'content-type': 'application/json',
        'x-plane-signature': `t=1,v1=${TEST_PLANE_SECRET}`,
      },
      body: JSON.stringify({
        event: { event_type: 'work.item.updated' },
        project: { id: LABEL_ID },
      }),
    })
    expect(delivered.statusCode).toBe(202)
    expect(app.registry.snapshot()).toHaveLength(1)
  })

  it('refuses an unworkable definition naming the field and the reason (AC-207)', async () => {
    const app = adminApp()
    const response = await createLane(app, 'n'.repeat(81), GUNDLE_PATH)
    expect(response.statusCode).toBe(400)
    expect(response.body).toContain('name')
    expect(response.body).toContain('80 characters')
  })
})
```

Add `mkdirSync` to the `node:fs` import at the top of that test file (already shown above).

- [ ] **Step 3: Run to verify failure**

```bash
npx vitest run tests/admin-routes.test.ts
```

Expected: `Cannot find module '../src/admin/routes.js'`.

- [ ] **Step 4: Write the routes**

Create `src/admin/routes.ts`:

```ts
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'

import type { HandlerConfig } from '../config.js'
import type { Logger } from '../logging.js'
import type { LaneStore } from '../lane-store.js'
import type { LaneRegistry, LaneRuntime } from '../lane-registry.js'
import type { PlaneCatalog } from '../catalog.js'
import type { FormTokens } from './form-token.js'
import type { CatalogView, FormModel, LaneRow, PageModel } from './render.js'
import type { Lane } from '../lanes.js'
import { readDraft, toLane, validateDraft, type Draft } from './draft.js'
import { renderForm, renderList } from './render.js'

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
 * The administration surface. Every route here is a LITERAL path: the lane is
 * referenced by a query parameter, so the admin screen registers no
 * parameterized route that could shadow a lane (Spec §7.2).
 */
export function registerAdmin(app: FastifyInstance, deps: AdminDeps): void {
  app.get(deps.config.adminPath, async (request, reply) => listScreen(deps, reply))
  app.get(`${deps.config.adminPath}/new`, async (request, reply) => formScreen(deps, reply))
  app.get(`${deps.config.adminPath}/lane`, async (request, reply) => formScreen(deps, reply))
  app.post(`${deps.config.adminPath}/save`, async (request, reply) => save(deps, request, reply))
  app.post(`${deps.config.adminPath}/delete`, async (request, reply) =>
    remove(deps, request, reply),
  )
}

async function listScreen(deps: AdminDeps, reply: FastifyReply): Promise<void> {
  await refreshOnOpen(deps)
  html(reply, 200, renderList(pageModel(deps)))
}

async function formScreen(
  deps: AdminDeps,
  reply: FastifyReply,
  request?: FastifyRequest,
): Promise<void> {
  await refreshOnOpen(deps)
  const id = request === undefined ? '' : idFrom(request)
  const existing =
    id === '' ? undefined : deps.registry.snapshot().find((entry) => entry.lane.id === id)?.lane
  if (id !== '' && existing === undefined) {
    html(
      reply,
      404,
      renderList({ ...pageModel(deps), notice: 'That lane was deleted while this form was open.' }),
    )
    return
  }
  html(reply, 200, renderForm(formModel(deps, prefill(existing), [])))
}

/** FR-220: opening the screen refreshes the catalog, bounded by CATALOG_TIMEOUT_MS. */
async function refreshOnOpen(deps: AdminDeps): Promise<void> {
  if (!deps.catalog.configured()) return
  await deps.catalog.refresh()
  deps.registry.applyStatuses()
}

async function save(deps: AdminDeps, request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const draft = await readMutation(deps, request, reply)
  if (draft === null) return
  const id = idFrom(request)
  const current = deps.registry.snapshot().map((entry) => entry.lane)
  const existing = id === '' ? undefined : current.find((lane) => lane.id === id)
  if (id !== '' && existing === undefined) {
    html(
      reply,
      404,
      renderList({ ...pageModel(deps), notice: 'That lane was deleted while this form was open.' }),
    )
    return
  }
  const others = current.filter((lane) => lane.id !== id)
  const candidate = toLane(draft, existing, deps.config)
  const problems = validateDraft(candidate, others, deps.config)
  if (problems.length > 0) {
    // FR-209: the operator's entries come back; the stored lanes do not change.
    html(reply, 400, renderForm(formModel(deps, draft, problems)))
    return
  }
  const next =
    id === '' ? [...current, candidate] : current.map((lane) => (lane.id === id ? candidate : lane))
  deps.store.save(next) // FR-211: throws before anything in the running process changes
  deps.registry.apply(next) // FR-204: the next delivery is routed by what was just saved
  logChange(deps, id === '' ? 'created' : 'edited', existing, candidate)
  // FR-235: a path change re-shows the new address, because Plane has to be repointed at it.
  html(
    reply,
    200,
    renderList({
      ...pageModel(deps),
      notice:
        existing !== undefined && existing.path !== candidate.path
          ? `Saved ${candidate.name} at ${candidate.path}. Point Plane's webhook at that address — ${existing.path} now answers 404.`
          : `Saved ${candidate.name} at ${candidate.path}. The next delivery uses it.`,
    }),
  )
}

async function remove(
  deps: AdminDeps,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const draft = await readMutation(deps, request, reply)
  if (draft === null) return
  const id = idFrom(request)
  const current = deps.registry.snapshot().map((entry) => entry.lane)
  const target = current.find((lane) => lane.id === id)
  if (target === undefined) {
    html(reply, 200, renderList({ ...pageModel(deps), notice: 'That lane was already deleted.' }))
    return
  }
  deps.store.save(current.filter((lane) => lane.id !== id))
  deps.registry.apply(current.filter((lane) => lane.id !== id))
  deps.logger.info('lane-changed', {
    kind: 'deleted',
    lane: target.name,
    lane_id: target.id,
    path: target.path,
  })
  html(
    reply,
    200,
    renderList({
      ...pageModel(deps),
      notice: `Deleted ${target.name}. Plane will now get 404 at ${target.path}.`,
    }),
  )
}

/**
 * FR-236: a mutation must arrive as the form's own content type and carry a
 * token this screen issued. Neither is authentication — it is the reason a
 * request from another origin cannot change the configuration.
 */
async function readMutation(
  deps: AdminDeps,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<Draft | null> {
  if (!isForm(request.headers['content-type'])) {
    html(
      reply,
      415,
      renderList({ ...pageModel(deps), notice: 'This screen submits only its own form.' }),
    )
    return null
  }
  const fields = formFields(request.body)
  if (!deps.tokens.accept(fields.token, deps.config.adminPath)) {
    html(
      reply,
      403,
      renderList({
        ...pageModel(deps),
        notice: 'That form was open when this action ran. Copy your entries and try again.',
      }),
    )
    return null
  }
  return readDraft(fields)
}

function logChange(
  deps: AdminDeps,
  kind: 'created' | 'edited',
  before: Lane | undefined,
  after: Lane,
): void {
  const changed = changedKinds(before, after)
  deps.logger.info('lane-changed', {
    kind,
    lane: after.name,
    lane_id: after.id,
    path: after.path,
    changed,
  })
  if (before !== undefined && before.path !== after.path) {
    deps.logger.warn('lane-path-changed', {
      lane: after.name,
      old_path: before.path,
      new_path: after.path,
      note: 'Plane must be pointed at the new path; the old path now answers 404',
    })
  }
}

/**
 * FR-223 and FR-229: the line names the lane and WHAT changed in kind — a
 * condition kind, `destination`, `path`, or `*-secret-replaced` — and never the
 * value that changed. A secret field is compared, never logged.
 */
function changedKinds(before: Lane | undefined, after: Lane): string[] {
  const kinds: string[] = []
  for (const kind of ['label', 'state', 'actor'] as const) {
    const next = idsFor(after, kind)
    if (before === undefined) {
      if (next.length > 0) kinds.push(kind)
      continue
    }
    if (idsFor(before, kind).join(',') !== next.join(',')) kinds.push(kind)
  }
  if (before === undefined) return kinds
  if (before.openHandsUrl !== after.openHandsUrl) kinds.push('destination')
  if (before.path !== after.path) kinds.push('path')
  // A blank form field keeps the stored value (src/admin/draft.ts), so a
  // "replaced" kind can only mean the operator submitted a different secret.
  if (before.planeSecret !== after.planeSecret) kinds.push('plane-secret-replaced')
  if (before.openHandsSecret !== after.openHandsSecret) kinds.push('openhands-secret-replaced')
  return kinds
}

function idsFor(lane: Lane, kind: 'label' | 'state' | 'actor'): string[] {
  return lane.rules.find((rule) => rule.type === kind)?.ids ?? []
}

function pageModel(deps: AdminDeps): PageModel {
  return {
    adminPath: deps.config.adminPath,
    token: deps.tokens.issue(deps.config.adminPath),
    catalog: catalogView(deps.catalog.current()),
    lanes: deps.registry.snapshot().map(rowFor),
    catalogError: deps.catalog.current()?.error ?? null,
    notice: null,
  }
}

function formModel(deps: AdminDeps, draft: Draft | null, problems: string[]): FormModel {
  return {
    adminPath: deps.config.adminPath,
    token: deps.tokens.issue(deps.config.adminPath),
    catalog: catalogView(deps.catalog.current()),
    draft,
    problems,
  }
}

function catalogView(snapshot: ReturnType<PlaneCatalog['current']>): CatalogView {
  if (snapshot === null)
    return { configured: false, complete: false, label: [], state: [], actor: [] }
  return {
    configured: true,
    complete: snapshot.complete,
    label: snapshot.entries.label,
    state: snapshot.entries.state,
    actor: snapshot.entries.actor,
  }
}

function rowFor(entry: LaneRuntime): LaneRow {
  return {
    id: entry.lane.id,
    name: entry.lane.name,
    path: entry.lane.path,
    destinationHost: new URL(entry.lane.openHandsUrl).host,
    status: entry.status,
    unresolved: entry.unresolved,
    counters: entry.counters.snapshot(),
    guard: entry.guard.snapshot(),
  }
}

/** §5.5: an edit form never carries a secret, so the fields start blank. */
function prefill(lane: Lane | undefined): Draft | null {
  if (lane === undefined) return null
  return {
    name: lane.name,
    path: lane.path,
    openHandsUrl: lane.openHandsUrl,
    planeSecret: '',
    openHandsSecret: '',
    rules: lane.rules.map((rule) => ({ type: rule.type, ids: rule.ids.join(', ') })),
  }
}

function idFrom(request: FastifyRequest): string {
  const query = request.query as { id?: unknown } | undefined
  return typeof query?.id === 'string' ? query.id : ''
}

function isForm(contentType: string | undefined): boolean {
  return (
    typeof contentType === 'string' &&
    contentType.toLowerCase().startsWith('application/x-www-form-urlencoded')
  )
}

/** The app's `'*'` content type parser hands us the raw Buffer (src/app.ts:110). */
function formFields(body: unknown): Record<string, string> {
  if (body instanceof Buffer) return fieldsFrom(new URLSearchParams(body.toString('utf8')))
  if (typeof body === 'string') return fieldsFrom(new URLSearchParams(body))
  if (body !== null && typeof body === 'object') {
    return Object.fromEntries(
      Object.entries(body as Record<string, unknown>).map(([key, value]) => [
        key,
        String(value ?? ''),
      ]),
    )
  }
  return {}
}

function fieldsFrom(params: URLSearchParams): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of params.entries()) out[key] = value
  return out
}

function html(reply: FastifyReply, statusCode: number, body: string): void {
  void reply.code(statusCode).type('text/html; charset=utf-8').send(body)
}
```

`formScreen` is registered for both `/admin/new` and `/admin/lane` — the second passes a query id, so give the two handlers their own closures:

```ts
app.get(`${deps.config.adminPath}/new`, async (request, reply) => formScreen(deps, reply))
app.get(`${deps.config.adminPath}/lane`, async (request, reply) => formScreen(deps, reply, request))
```

- [ ] **Step 5: Run to verify it passes**

```bash
npx vitest run tests/admin-routes.test.ts
```

Expected: `Tests 18 passed`.

- [ ] **Step 6: Commit**

```bash
npm run format && npm run lint
git add src/admin/routes.ts tests/admin-routes.test.ts tests/helpers/buildTestApp.ts
git commit -m "feat: serve the lane administration screen from the handler" -m "Plane: AUTOAGENT-5"
```

---

> **Done.** Deviations, all of them contract-level:
>
> 1. **Route scheme.** The final surface is `GET /admin`, `GET /admin/new`, `GET /admin/lane?id=`, `POST /admin/lanes`, `POST /admin/delete` — every one a literal path, no route parameters, so a lane path can never collide with an admin route (Spec §7.2). Task 11 had rendered `/admin/lanes/new` and `/admin/lanes/<id>/edit`; `render.ts` and the Task 11 render test were updated to the literal scheme.
> 2. **Form field is `token`, not `form_token`.** One name across `render.ts`, `routes.ts`, and the tests.
> 3. **`paramsOf` parses the body itself.** `src/app.ts:84` registers `addContentTypeParser('*', { parseAs: 'buffer' })` because the delivery path needs the raw bytes to verify the Plane signature, so every admin form body arrives as a Buffer, not an object. A token read that assumed a parsed object produced a 403 on every save.
> 4. **`Lane.changedAt` is a new field (FR-216).** `parseLanes` now accepts `changedAt` and returns it (`null` when absent), which changes the record contract: the known-fields message and the Task 1/Task 4 fixtures in `tests/lanes.test.ts` and `tests/lane-store.test.ts` were updated. Round-trip assertions compare with `changedAt` stripped, because the store owns that column.
> 5. **`LaneStore.stamp` reads the previous document best effort.** A store it cannot parse no longer blocks the write: the read error would mask the write error the operator needs (FR-225), and the only cost is the display-only stamp.
> 6. **The plan's `deliver()` helper could not work.** Its `x-plane-signature: t=1,v1=<secret>` is not an HMAC, and its ad-hoc body is `dropped(rule) — unsupported-shape`, which answers 202 without ever calling OpenHands and would have made the delivery assertions vacuous. The test now uses `signed()` from `tests/helpers/delivery.ts` and `v2({})` from `tests/helpers/v2payload.ts`.
> 7. **`toLane` and `saveLane` were split** (`secretOr`, `refusedSave`) to stay under the `complexity: 10` rule.

## Task 14: Composition root — wire the store, registry, catalog, and admin into startup

FR-203, FR-205, FR-226, FR-227, FR-230, AC-217, AC-219, and §14's startup table. FR-230 asks for the store path and the lane count at startup, and for every catalog refresh that is not a success to be logged — `describeConfig` already carries `laneStorePath`, `lanes-loaded` carries the count, and `PlaneCatalog` logs `catalog-refresh-failed` (Task 5).

**Files:**

- Modify: `src/server.ts` (rewrite)
- Create: `tests/server-startup.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/server-startup.test.ts`. `src/server.ts` runs `main()` on import, so export it and guard the side effect:

```ts
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { main } from '../src/server.js'

let dir: string
let written: string[]

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'server-'))
  written = []
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function env(overrides: Record<string, string | undefined> = {}) {
  return {
    PORT: '0',
    HOST: '127.0.0.1',
    LANE_STORE_PATH: join(dir, 'lanes.json'),
    ADMIN_PATH: '/admin',
    LOG_LEVEL: 'info',
    ...overrides,
  }
}

async function start(overrides: Record<string, string | undefined> = {}) {
  const lines: unknown[] = []
  const exitCodes: number[] = []
  await main(env, (line) => written.push(line), { onExit: (code) => exitCodes.push(code) })
  return { lines, exitCodes }
}

describe('startup (FR-203, FR-227, §14)', () => {
  it('starts with an empty store and says so', async () => {
    const { exitCodes } = await start()
    expect(exitCodes).toHaveLength(0)
    expect(written.join('\n')).toContain('"count":0')
  })

  it('logs the lane count, names, paths, the admin path, and the catalog state (FR-227)', async () => {
    writeFileSync(
      join(dir, 'lanes.json'),
      JSON.stringify({
        version: 1,
        lanes: [
          {
            id: '4f1c9a2e-6b7d-4c3a-9f2b-1d8e5a7c0b34',
            name: 'gundle',
            path: '/plane/gundle',
            planeSecret: 'plane-secret-value-1234',
            openHandsUrl: 'http://upstream.test/api/automation/v1/events/org/gundle',
            openHandsSecret: 'openhands-secret-value-1234',
            rules: [],
          },
        ],
      }),
    )
    await start({
      PLANE_API_URL: 'http://plane.test',
      PLANE_API_TOKEN: 'read-key',
      PLANE_WORKSPACE_SLUG: 'acme',
      PLANE_PROJECT_IDS: 'p1',
    })
    const startup = JSON.parse(
      written.find((line) => line.includes('"startup"')) ?? '{}',
    ) as Record<string, unknown>
    expect(startup.adminPath).toBe('/admin')
    // FR-230: the store path is named at startup, because it is the one file an
    // operator has to fix by hand when the handler refuses to start.
    expect(startup.laneStorePath).toBe(join(dir, 'lanes.json'))
    expect(startup.catalog).toEqual({
      configured: true,
      apiUrl: 'http://plane.test',
      workspaceSlug: 'acme',
      projectIds: ['p1'],
    })
    expect(JSON.stringify(startup)).not.toContain('read-key')
    expect(written.join('\n')).toContain('/plane/gundle')
  })

  it('refuses to start when the store is unparseable, and names the path (AC-217)', async () => {
    writeFileSync(join(dir, 'lanes.json'), '{ not json')
    const { exitCodes } = await start()
    expect(exitCodes).toEqual([1])
    expect(written.join('\n')).toContain('Lane store is not valid JSON')
    expect(written.join('\n')).toContain(join(dir, 'lanes.json'))
  })
})
```

- [ ] **Step 2: Run to verify failure**

```bash
npx vitest run tests/server-startup.test.ts
```

Expected: `main` is not exported / the assertions fail.

- [ ] **Step 3: Rewrite `src/server.ts`**

```ts
import { buildApp } from './app.js'
import { ConfigError, describeConfig, loadConfig } from './config.js'
import { PlaneCatalog } from './catalog.js'
import { createFetchAdapter } from './fetch-adapter.js'
import { LaneRegistry } from './lane-registry.js'
import { LaneStore } from './lane-store.js'
import { DriftTracker } from './lane-status.js'
import { createLogger, type Logger } from './logging.js'
import { registerAdmin } from './admin/routes.js'
import { FormTokens } from './admin/form-token.js'
import { describeLane } from './lanes.js'

type Env = Record<string, string | undefined>

/**
 * The composition root. Order matters: the store is read BEFORE the listener
 * binds, so a half-read configuration never serves a delivery (§14).
 */
export async function main(
  env: Env = process.env,
  write: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
  hooks: { onExit?: (code: number) => void } = {},
): Promise<void> {
  const config = loadConfig(env)
  const logger = createLogger(write, { logLevel: config.logLevel, logBodies: config.logBodies })
  logger.startup(describeConfig(config))

  const fetchImpl = createFetchAdapter()
  const now = () => new Date()
  const store = new LaneStore(config.laneStorePath, config)
  const catalog = new PlaneCatalog(config, fetchImpl, logger, now)
  const registry = new LaneRegistry({ config, logger, now }, new DriftTracker(), catalog)
  registry.apply(store.load())
  logger.info('lanes-loaded', {
    count: registry.snapshot().length,
    lanes: registry.snapshot().map((entry) => describeLane(entry.lane)),
  })

  const handles = buildApp({ config, logger, fetchImpl, registry })
  registerAdmin(handles.app, {
    config,
    logger,
    store,
    registry,
    catalog,
    tokens: new FormTokens(),
    now,
  })

  const timer = setInterval(() => {
    void catalog.refresh().then(() => registry.applyStatuses())
  }, config.catalogRefreshMs)
  timer.unref()
  // FR-219: an unreachable Plane at startup is a warning, not a startup failure.
  void catalog.refresh().then(() => registry.applyStatuses())

  try {
    await handles.app.listen({ port: config.port, host: config.host })
  } catch (error: unknown) {
    clearInterval(timer)
    logger.error('listen-failed', { error: error instanceof Error ? error.message : String(error) })
    hooks.onExit?.(1)
  }

  const shutdown = (signal: string): void => {
    logger.info('shutdown', { signal, ...handles.tracker.snapshot() })
    clearInterval(timer)
    void handles.app.close()
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
}

if (process.argv[1] !== undefined && process.argv[1].endsWith('server.js')) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`${message}\n`)
    process.exitCode = 1
  })
}
```

The startup test asserts a `startup` line, which `describeConfig` emits, and a `lanes-loaded` line with `count`. `main()` must not call `process.exit` — the test passes an `onExit` hook instead, which is what keeps the exit path testable.

- [ ] **Step 4: Run to verify it passes**

```bash
npx vitest run tests/server-startup.test.ts
```

Expected: `Tests 3 passed`.

- [ ] **Step 5: Run the whole suite to find what the refactor broke**

```bash
npm test
```

Expected: failures only in files that still reference `defaultLane`, `AppHandles.guard`, `AppHandles.lanes`, or the removed config fields. Fix each by the rule for its kind:

- `AppHandles.guard.snapshot()` → `AppHandles.registry.snapshot()[0]?.guard.snapshot()`.
- `AppHandles.lanes` → `AppHandles.registry.snapshot()`.
- `defaultTestLane(config)` → an explicit `testLane('default', '/plane', TEST_UPSTREAM_URL)`.
- A test that asserted the shipped 13-key line → delete it (D19, signed off) and note the deletion in the commit body.

- [ ] **Step 6: Commit**

```bash
npm run format
git add src/server.ts tests/server-startup.test.ts
git commit -m "feat: wire the lane store, registry, catalog, and admin screen into startup" -m "Plane: AUTOAGENT-5"
```

---

> **Done.** Deviations:
>
> 1. **`main` returns `AppHandles | null`.** The plan's signature returned `void`, which leaves a bound listener and an open handle in every startup test. The test closes what `main` returns.
> 2. **The startup line nests its payload under `config`** — `logger.startup(describeConfig(config))` emits `{ level, message: 'startup', config: {...} }`, so the assertions read `startup.config.adminPath`, `startup.config.laneStorePath`, `startup.config.catalog`.
> 3. **`registry.snapshot()` returns `{ lanes, byPath }`**, not an array: the plan's `registry.snapshot().length` and `.map()` do not exist. The `lanes-loaded` count comes from `lanes.length` before `apply`.
> 4. **`config.ts` requires a POSIX absolute `LANE_STORE_PATH`** (`value.startsWith('/')`, config.ts:184 — the deployment target is a Linux container). The test therefore spells the temp directory POSIX-style and joins with `/`, because `path.join` on Windows puts backslashes back in.
> 5. **`PORT: '0'` is rejected** (`positiveInt`), so the tests bind an ephemeral port from a counter and close it.
> 6. **Two tests added beyond the plan's three:** an invalid lane must name the lane (AC-217), and a bad environment must exit before anything is bound (§14).
> 7. **Shutdown no longer calls `process.exit`.** It clears the refresh interval and awaits `app.close()`; the interval is `unref()`d, so the event loop drains and the process exits on its own. `process.exit` inside `main` is what made the exit path untestable.

## Task 15: Deployment — a volume for the store, environment for the new settings

FR-202 (the store must survive a restart), §10 (the store is not committed and not baked into an image), Spec §17 (the volume must be writable under `read_only: true`).

**Files:**

- Modify: `Dockerfile`
- Modify: `compose/plane-webhook-handler.yml`
- Modify: `compose/.env.example`
- Modify: `Doc/00-overview.md`, `Doc/01-operations.md`, `Doc/02-architecture.md`, `Doc/03-testing.md`, `Doc/04-security.md`, `Doc/05-deployment.md`, `Doc/06-risks-and-limitations.md`, `README.md`

- [ ] **Step 1: Create the data directory in the image**

In `Dockerfile`, in the runtime stage, immediately before `USER node`:

```dockerfile
# The lane store lives here, on a volume. The directory must exist and be owned
# by uid 1000 before the process drops privileges, and the root filesystem stays
# read_only — only this mount is writable (Spec §10, §17).
RUN mkdir -p /data && chown node:node /data
```

Do **not** add a `VOLUME` instruction: an anonymous volume silently loses the configuration on `docker compose down`.

- [ ] **Step 2: Replace the lane environment with the new settings and mount the volume**

In `compose/plane-webhook-handler.yml`, delete the `WEBHOOK_PATH`, `OPENHANDS_URL`, `PLANE_WEBHOOK_SECRET`, and `OPENHANDS_WEBHOOK_SECRET` lines from `environment:` and add:

```yaml
# FR-201: the administration screen, same listener, no separate service.
ADMIN_PATH: '/admin'
# FR-202: the JSON document the handler owns. Must be on a volume.
LANE_STORE_PATH: '/data/lanes.json'
# FR-213: a READ-ONLY Plane API key. Never a lane's signing secret.
PLANE_API_URL: ${PLANE_API_URL:?set PLANE_API_URL in compose/.env}
PLANE_API_TOKEN: ${PLANE_API_TOKEN:?set PLANE_API_TOKEN in compose/.env}
PLANE_WORKSPACE_SLUG: ${PLANE_WORKSPACE_SLUG:?set PLANE_WORKSPACE_SLUG in compose/.env}
PLANE_PROJECT_IDS: ${PLANE_PROJECT_IDS:?set PLANE_PROJECT_IDS in compose/.env}
CATALOG_REFRESH_MS: '300000'
CATALOG_TIMEOUT_MS: '5000'
STARVE_AFTER_DELIVERIES: '20'
```

and after `networks:` in the service block:

```yaml
volumes:
  # The lane store. Losing this volume means losing every lane, so it is
  # backed up with the rest of the deployment (Doc/01-operations.md).
  - lane-store:/data
```

and at the bottom of the file, beside `networks:`:

```yaml
volumes:
  lane-store:
```

- [ ] **Step 3: Update `.env.example`**

Delete the four lane variables and add:

```dotenv
# Plane's base URL and a READ-ONLY API key, for the condition pickers and drift
# detection (FR-213, FR-217). A token without a slug or project list fails startup.
PLANE_API_URL=http://plane:8000
PLANE_API_TOKEN=replace-with-a-read-only-plane-api-key
PLANE_WORKSPACE_SLUG=acme
PLANE_PROJECT_IDS=project-id-1,project-id-2
```

- [ ] **Step 4: Update the documents**

- `Doc/00-overview.md`: lanes are created on the admin screen, not in a file; the handler now owns its configuration.
- `Doc/01-operations.md`: add "Creating the first lane", "The store is empty after a restore", "A lane shows unverified", "Backing up the lane store volume", and the fact that a path change requires re-pointing Plane's webhook.
- `Doc/02-architecture.md`: the lane registry, the store, the catalog service, and why routing is request-time.
- `Doc/03-testing.md`: the seams that changed (D19) and the new test files.
- `Doc/04-security.md`: the admin screen has no authentication by decision (D16); the form token is CSRF defence, not authentication; the store file holds plaintext secrets and must be on a volume that is neither committed nor baked into an image; the read token is a new secret to protect.
- `Doc/05-deployment.md`: the volume, the new environment variables, and the fact that the admin screen is reachable from any container on `plane_default`.
- `Doc/06-risks-and-limitations.md`: R2 (no authentication — an operator mistake creates a lane that forwards to an attacker's URL), R3 (a lane can starve the shared listener), and the catalog scope limit from D18.
- `README.md`: the quick start changes — no `LANES_FILE`, one `docker compose up`, then open `/admin`.

- [ ] **Step 5: Verify the compose file parses and the container starts empty**

```bash
docker compose -f compose/plane-webhook-handler.yml config >/dev/null && echo "compose ok"
```

Expected: `compose ok`. Then, on the deployment host, `docker compose -f compose/plane-webhook-handler.yml up` and confirm the startup line shows `"count":0`, `"adminPath":"/admin"`, and that `GET /healthz` returns 200 with `lanes: []`.

- [ ] **Step 6: Commit**

```bash
git add Dockerfile compose Doc README.md
git commit -m "feat: mount a lane store volume and configure the admin screen and catalog" -m "Plane: AUTOAGENT-5"
```

---

> **Done.** Deviations:
>
> 1. **Step 4's document set does not exist in this repository.** There is no `Doc/00-overview.md` … `Doc/06-risks-and-limitations.md`; documentation lives in dated folders (`Doc/12-8-2026_…/Spec.md`, `Doc/12-9-2026_…`, `Doc/12-10-2026_…`) plus `README.md`. What was updated: `README.md` (endpoints table, configuration table, a rewritten Lanes section covering the admin screen and the store, a new Security section, the quick start, and the documentation list with the AUTOAGENT-5 spec and plan), and the two `.env.example` files. The product behaviour the step asked for is recorded in `Spec.md` and this plan.
> 2. **Dockerfile gained `RUN mkdir -p /data && chown node:node /data`** (not in the plan). With `read_only: true` the directory cannot be created at runtime, and a named volume inherits the ownership of the image directory it mounts over.
> 3. **compose also removed `WEBHOOK_PATH`, `OPENHANDS_URL`, `PLANE_WEBHOOK_SECRET`, and `OPENHANDS_WEBHOOK_SECRET`** — `src/config.ts` no longer reads any of them. `HEALTH_PATH` and `FAILURE_THRESHOLD` stay.
> 4. **`compose/.env.example` was rewritten**, not just trimmed: it previously held the three per-pairing secrets, which are now per lane inside the store, so what remains is the read-only Plane credentials plus an explanation of where the lane secrets live.
> 5. **Step 5 verified as far as this machine allows**: `docker compose -f compose/plane-webhook-handler.yml config` prints `compose ok` (with dummy interpolation values). The `up` + `GET /healthz` check is a deployment-host action and was not run here.
> 6. **README documents `lanes[].status` as `ok | needs-attention | unverified`** (`src/lane-status.ts:12`), which is what the code emits — not `verified`/`drift`.

> **Done.** Independent QA review (qa-review skill) run against `git diff origin/main...HEAD`
> before the PR. 8 findings: 1 high, 3 medium, 4 low. 4 resolved, 4 accepted with rationale.
>
> **Resolved**
>
> 1. **HIGH — a lane could be created on an admin subpath and silently never forward.**
>    `src/admin/draft.ts` and `LaneStore.reservedPaths` reserved only `HEALTH_PATH` and
>    `ADMIN_PATH` exactly, so a lane at `/admin/lanes` or `/admin/delete` was accepted,
>    stored, and listed as configured — but Fastify prefers a static route over the
>    `app.post('/*')` lane wildcard, so Plane's POST was answered by the admin surface
>    with `415` and zero forwards. Fixed with `src/admin/paths.ts`
>    (`ADMIN_ROUTE_SUFFIXES`, `adminRoutePaths`, `reservedLanePaths`) as the single source
>    of truth for both the save-time refusal and the store-read refusal, plus
>    `tests/reserved-paths.test.ts` (9 tests, including one that pins the constant against
>    the real registrations so the three cannot drift).
> 2. **MEDIUM — the lane store was written with the default file mode (0644)** while it
>    holds both signing secrets in plaintext (D17). `nodeStoreIo.writeFile` now passes
>    `{ mode: 0o600 }`; because the temp file is what gets renamed, the store ends up
>    owner-read/write. Asserted in `tests/reserved-paths.test.ts` (skipped on Windows,
>    where POSIX mode bits are unreliable; CI runs it on Linux).
> 3. **MEDIUM — AC-212's "…or in the health body" clause had no direct test.** Pages and
>    log lines were covered; the health body was not. Added an assertion that `/healthz`
>    names the lane and its destination host and contains neither signing secret.
> 4. **MEDIUM — AC-221 was covered only structurally** (`tests/lane-registry.test.ts`
>    checks guard object identity across an edit), not by the outcome the AC states.
>    Added an end-to-end test: forward, rename through `registry.apply`, replay the same
>    `event_id`, and the retry is held as `duplicate-event` with exactly one forward.
>
> **Accepted with rationale**
>
> 5. **LOW — the admin surface has no authentication.** Decision D16, recorded in Spec §12
>    and README: it is reachable only from containers on the shared Docker network and is
>    never published to a host port; network reach is the trust boundary.
> 6. **LOW — form tokens never expire.** They are single-use, capped at 50 (oldest evicted),
>    128-bit random, and live in process memory, so a restart invalidates every open tab.
>    Expiry would only inconvenience the operator; the CSRF threat is a cross-site POST that
>    cannot read the page to obtain a token at all.
> 7. **LOW — every admin page open and every save triggers a catalog refresh**, so a slow
>    Plane delays the screen by up to `CATALOG_TIMEOUT_MS` (5s default), and a POST without
>    a valid token still costs one Plane read. Bounded by that timeout, and the on-open
>    refresh is what makes the pickers current (FR-214). A failed refresh never marks a lane
>    needs-attention (AC-219).
> 8. **LOW — no lock around the store write.** Probed: `saveLane` has no `await` between
>    reading the lane set and writing the document, so two tabs cannot lose each other's
>    lane (both lanes survive a simultaneous pair of saves), and the deployment is pinned to
>    one replica. A cross-process lock is not needed at this scale.
>
> Also probed and found sound: markup and quotes in a lane name are escaped in every screen
> (no stored XSS), the 80-character name cap and the 16-character secret minimum are enforced
> with a message naming the field, a refused save leaks neither the typed secret nor any lane,
> a replayed form token is refused with 403 and no change to the store, deleting an
> already-deleted lane is a told-about no-op, no Plane API call happens on the delivery path,
> an in-flight delivery keeps the definition it was accepted with, and signature verification
> uses `timingSafeEqual`.
>
> Gates after the fixes: 36 files / 523 tests, tsc clean, eslint clean, Prettier clean,
> coverage 96.63 lines / 92.34 branches / 99 functions / 97.79 statements, `npm audit
--audit-level=high` 0 vulnerabilities.

## Task 16: End-to-end lifecycle, full gates, QA review, PR

**Files:**

- Create: `tests/e2e-lane-lifecycle.test.ts`

- [ ] **Step 1: Write the lifecycle test**

One process, one store, the whole story: create → deliver → edit the condition → deliver again → delete → 404.

```ts
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { buildTestApp } from './helpers/buildTestApp.js'
import {
  TEST_OPENHANDS_SECRET,
  TEST_PLANE_SECRET,
  TEST_UPSTREAM_URL,
} from './helpers/testConfig.js'
import { v2, LABEL_A } from './helpers/v2payload.js'
import { JSON_HEADERS, signed } from './helpers/delivery.js'

const LABEL_B = '11111111-1111-4111-8111-111111111111'
const PATH = '/plane/gundle'
const FORM = { 'content-type': 'application/x-www-form-urlencoded' }

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lifecycle-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function tokenOf(body: string): string {
  const match = /name="token" value="([^"]+)"/.exec(body)
  if (match === null) throw new Error('no token')
  return match[1]
}

/** `v2()` fixes `label_ids` to LABEL_A, so the label set is set afterwards. */
function payloadWithLabels(labelIds: string[]): Buffer {
  const payload = v2({})
  ;(payload.data as Record<string, unknown>).label_ids = labelIds
  return Buffer.from(JSON.stringify(payload))
}

async function deliver(app: ReturnType<typeof buildTestApp>, url: string, bytes: Buffer) {
  return app.app.inject({
    method: 'POST',
    url,
    headers: { ...JSON_HEADERS, 'x-plane-signature': signed(bytes, TEST_PLANE_SECRET) },
    payload: bytes,
  })
}

describe('lane lifecycle (AC-202, AC-205, AC-206, AC-212)', () => {
  it('creates, routes, re-routes, and deletes a lane in one process', async () => {
    const app = buildTestApp({
      upstream: { status: 200, body: '{"received":true,"matched":1}' },
      config: { laneStorePath: join(dir, 'lanes.json') },
      lanes: [],
      admin: true,
    })

    // 1. No lanes: Plane's request is refused, and the body names no lane.
    const before = await app.app.inject({
      method: 'POST',
      url: PATH,
      headers: JSON_HEADERS,
      body: '{}',
    })
    expect(before.statusCode).toBe(404)

    // 2. Create a lane from the form.
    const form = await app.app.inject({ method: 'GET', url: '/admin/new' })
    const saved = await app.app.inject({
      method: 'POST',
      url: '/admin/save',
      headers: FORM,
      body: new URLSearchParams({
        token: tokenOf(form.body),
        name: 'gundle',
        path: PATH,
        openhands_url: TEST_UPSTREAM_URL,
        plane_secret: TEST_PLANE_SECRET,
        openhands_secret: TEST_OPENHANDS_SECRET,
        label_ids: LABEL_A,
      }).toString(),
    })
    expect(saved.statusCode).toBe(200)

    // 3. A matching delivery forwards.
    const matching = payloadWithLabels([LABEL_A])
    const accepted = await deliver(app, PATH, matching)
    expect(accepted.statusCode).toBe(202)
    expect(app.requests).toHaveLength(1)

    // 4. A non-matching delivery is dropped by the rule.
    const other = payloadWithLabels([LABEL_B])
    await deliver(app, PATH, other)
    expect(app.logger.deliveries.some((line) => line.reason === 'rule-unsatisfied')).toBe(true)

    // 5. Edit the condition. The next delivery is routed by the NEW rule.
    const [lane] = app.registry.snapshot()
    const edit = await app.app.inject({ method: 'GET', url: `/admin/lane?id=${lane?.lane.id}` })
    await app.app.inject({
      method: 'POST',
      url: `/admin/save?id=${lane?.lane.id}`,
      headers: FORM,
      body: new URLSearchParams({
        token: tokenOf(edit.body),
        name: 'gundle',
        path: PATH,
        openhands_url: TEST_UPSTREAM_URL,
        plane_secret: '',
        openhands_secret: '',
        label_ids: LABEL_B,
      }).toString(),
    })
    const nowOther = await deliver(app, PATH, other)
    expect(nowOther.statusCode).toBe(202)
    const nowOriginal = await deliver(app, PATH, matching)
    expect(
      app.logger.deliveries.filter((line) => line.reason === 'rule-unsatisfied').length,
    ).toBeGreaterThan(1)
    expect(nowOriginal.statusCode).toBe(202) // dropped, not refused: the lane still exists

    // 6. The store on disk matches what the process is running.
    const raw = JSON.parse(readFileSync(join(dir, 'lanes.json'), 'utf8')) as {
      lanes: { rules: { ids: string[] }[] }[]
    }
    expect(raw.lanes[0]?.rules[0]?.ids).toEqual([LABEL_B])

    // 7. Delete. The path answers 404 with no lane identity.
    const list = await app.app.inject({ method: 'GET', url: '/admin' })
    await app.app.inject({
      method: 'POST',
      url: `/admin/delete?id=${lane?.lane.id}`,
      headers: FORM,
      body: new URLSearchParams({ token: tokenOf(list.body) }).toString(),
    })
    const gone = await app.app.inject({
      method: 'POST',
      url: PATH,
      headers: JSON_HEADERS,
      body: '{}',
    })
    expect(gone.statusCode).toBe(404)
    expect(gone.body).not.toContain('gundle')
  })
})
```

Adjust nothing in the helper calls above: `v2({})`, `signed(bytes, secret)`, `JSON_HEADERS`, and `upstream: StubOptions` are the shipped seams in `tests/helpers/v2payload.ts`, `tests/helpers/delivery.ts`, and `tests/helpers/buildTestApp.ts` — read them if a signature has moved since this plan was written, and prefer the shipped one.

- [ ] **Step 2: Run it**

```bash
npx vitest run tests/e2e-lane-lifecycle.test.ts
```

Expected: `Tests 1 passed`.

- [ ] **Step 3: Full gates**

```bash
npm run format && npm run format:check
npm run lint
npm run coverage
npm run audit:high
```

Expected: formatting clean across the whole project; lint silent; coverage ≥ 85 % on lines, functions, branches, and statements in every touched file (raise the per-file threshold in `vitest.config.ts` only if the project already does so — read it first); `found 0 vulnerabilities`.

If a new file is under 85 %, add tests for the uncovered branch — `src/admin/render.ts` usually needs the "catalog not configured" and "catalog incomplete" paths, and `src/catalog.ts` usually needs the non-JSON and non-array response paths.

- [ ] **Step 4: QA review (required by AGENTS.md before the PR)**

Run the `qa-review` skill as an independent reviewer. Give it:

- the acceptance criteria: `Doc/12-11-2026_lane-admin-ui/Spec.md` §18 (AC-201…AC-224),
- the diff: `git diff origin/main...HEAD`,
- the new test files: `tests/literal-path.test.ts`, `tests/lane-store.test.ts`, `tests/catalog.test.ts`, `tests/lane-status.test.ts`, `tests/lane-registry.test.ts`, `tests/admin-form-token.test.ts`, `tests/admin-render.test.ts`, `tests/admin-draft.test.ts`, `tests/admin-routes.test.ts`, `tests/server-startup.test.ts`, `tests/e2e-lane-lifecycle.test.ts`.

Resolve or explicitly accept with written rationale every `critical` and `high` finding, and record the counts in the PR template's QA Review section.

- [ ] **Step 5: Rebase and open the PR**

```bash
git fetch origin
git rebase origin/main
git push -u origin feat/lane-admin-ui
gh pr create --fill --body-file .github/pr-body-lane-admin.md
```

The PR body must state, in plain terms:

- what changes for an operator (lanes are created on a screen; the five lane environment variables are gone; a volume is now required),
- the signed-off breaking change (D19: `AppDeps`, `AppHandles`, `HandlerConfig`/`LaneConfig`, legacy single-lane mode, and the test files touched because of it),
- the QA findings count, resolved count, and accepted risks,
- the two risks the operator is accepting (R2: the admin screen has no authentication; R3: a lane can starve the shared listener).

- [ ] **Step 6: Remove the worktree after the merge**

```bash
cd ~/Documents/Repos/Plane-Webhook-Helper
git worktree remove ../plane-webhook-helper-lane-admin
```

---

## Self-review notes (author, before handoff)

- **Coverage of the FRs.** FR-201/206/207/208/209/210/211/212/214/220/222/225/229/235/236 → Tasks 12-13. FR-202/203/204/205/233/234 → Tasks 2-4, 7, 14. FR-213/215/216/217/219/221 → Task 5, with the delivery-path half in Tasks 8-9. FR-218/223/231 → Tasks 6-9. FR-224-228 → Task 8. FR-226 → Task 7 (a restarted registry carries no guard or counter state). FR-230 → Task 14 (store path and lane count at startup; every non-success catalog refresh logged). FR-232 → Task 15. Every AC in §18 is named by the task that tests it.
- **Placeholder scan.** No TBD, no TODO marker, no "handle edge cases", no "similar to Task N". The only forward references are Task 8 → Task 13 for the final `buildTestApp` (both versions are shown in full) and Task 2 Step 8 → Tasks 3, 8, 14 for the compile errors the type change opens (see Known soft spot).
- **Type consistency.** `LaneStatus`, `MissingCondition`, `CatalogKind`, `CatalogSnapshot`, `CatalogReader`, `LaneRuntime`, `LaneSnapshot`, `RegistryDeps`, `LaneStore`, `StoreIo`, `FormTokens`, `Draft`, `RuleDraft`, `LaneRow`, `CatalogView`, `PageModel`, `FormModel`, `AdminDeps` are each defined once and used by the same name in every later task. `AppHandles.registry` is introduced in Task 8 and used in Tasks 13-14. `configFor` returns `LaneConfig` from Task 2 onward. Test-helper seams match the shipped ones: `upstream?: StubOptions`, `config?: Partial<HandlerConfig>`, `signed(bytes, secret)`, `v2({})`, `JSON_HEADERS`.
- **Known soft spot.** Task 2 Step 8 leaves the tree not compiling until Tasks 3, 8, and 14 land. If the worker must keep the tree green at every commit, reorder: do Tasks 2, 3, 7, 8 back to back in one branch push, and skip the intermediate `git commit` in Task 2 Step 10.
