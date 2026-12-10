# Plane → OpenHands Webhook Handler Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a lightweight Node/TypeScript service that becomes self-hosted Plane's only webhook destination, proves each delivery is authentic, re-encodes the payload without loss, and forwards it to the existing self-hosted OpenHands automation events endpoint.

**Architecture:** One container, one process, no storage. A Fastify route captures the raw request bytes under a streaming size cap, an HMAC gate verifies Plane's signature over those exact bytes, a single allow-everything decision seam sits between verification and forwarding (the future `AUTOAGENT-3` / `AUTOAGENT-4` hook), and a forwarder serializes the payload once, signs those exact bytes, and POSTs them with a bounded timeout. Every delivery produces exactly one structured log line; an in-memory consecutive-failure counter drives a health endpoint that reports `degraded` without ever making the container unhealthy.

**Tech Stack:** Node 22 LTS, TypeScript (ESM, `NodeNext`), Fastify 5, Vitest + `@vitest/coverage-v8`, ESLint (flat config, `complexity: 10`), Prettier, Docker Compose.

**Spec:** `Doc/12-8-2026_plane-openhands-webhook-handler/Spec.md` (FR-001…FR-017, AC-001…AC-018). Ground truth for payload/HMAC/ingestion behaviour: `Doc/plane-webhook-ingestion.md`.

---

## Plan-level notes (read before starting)

**Plan location.** The writing-plans default is `docs/superpowers/plans/…`; this repo keeps planning artifacts next to the spec (`AGENTS.md` names `Doc/` and `*_PLAN.md`), so the plan lives at `Doc/12-8-2026_plane-openhands-webhook-handler/PLAN.md`.

**Three deliberate departures from the spec text** (all recorded in Task 13):

1. The outbound signature header **is** `X-Plane-Signature`. OpenHands' `custom_webhooks` row for source `plane-selfhosted` is configured with `signature_header = X-Plane-Signature`, `signature_scheme = hmac_sha256_hex` (`Doc/plane-webhook-ingestion.md` §1). Spec FR-017/AC-017 were amended to say "no `X-Plane-Delivery` / `X-Plane-Event` forwarded" rather than "no `X-Plane-*` headers".
2. `dropped(rule)` is a **reserved** outcome used only by the decision seam when a future rule denies a delivery. It is not in Spec §7's outcome list because no rule exists yet; it is unreachable with the default seam and is exercised only by injecting a denying seam in a test.
3. `src/server.ts` (the 20-line composition root) is excluded from the coverage denominator; it is verified by the container smoke test in Task 12 instead. Rationale is recorded in the PR description.

**Branch and commit discipline** (`AGENTS.md`): work happens in a git worktree on a feature branch; every commit is a conventional commit whose body contains `Plane: AUTOAGENT-2`. Task 0 creates the branch. Each task ends with exactly one commit.

**Test secrets are not real secrets.** Every test uses `test-plane-secret` / `test-openhands-secret`. Real secrets only ever come from the environment (AC-012).

**File structure** (created by this plan; each file has one responsibility):

| Path                                                                               | Responsibility                                                                                                                                    |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/config.ts`                                                                    | Read/validate all settings from `process.env`; fail fast naming the missing setting; produce a secret-free config summary (FR-011)                |
| `src/signature.ts`                                                                 | HMAC-SHA256 hex sign/verify over exact bytes, constant-time compare (FR-002, FR-006)                                                              |
| `src/payload.ts`                                                                   | Parse raw bytes to a JSON object; classify body failures; classify unusable `event_id`; extract identity fields (FR-003, FR-005, §7)              |
| `src/decision.ts`                                                                  | The FR-014 seam — the only place a future filter/dedup rule can deny a delivery                                                                   |
| `src/failure-tracker.ts`                                                           | Consecutive forward-failure counter + health snapshot (FR-010, FR-016)                                                                            |
| `src/forwarder.ts`                                                                 | Serialize once, sign those bytes, POST with bounded timeout, classify the outcome, read OpenHands' response body (FR-006, FR-007, FR-015, FR-017) |
| `src/logging.ts`                                                                   | Structured single-line delivery log with the FR-009 field set; level and body-logging policy; startup summary (§8, §15)                           |
| `src/app.ts`                                                                       | HTTP wiring: routes, raw-byte capture under the cap, check order, status codes, outcome mapping (FR-001, FR-004, FR-008, FR-009, FR-010, FR-014)  |
| `src/server.ts`                                                                    | Composition root: config → logger → app → listen                                                                                                  |
| `tests/helpers/*.ts`                                                               | Test config factory, capturing logger, fetch stubs, signing helper                                                                                |
| `tests/fixtures/*`                                                                 | Recorded Plane payload bytes + precomputed signature                                                                                              |
| `Dockerfile`, `.dockerignore`, `compose/plane-webhook-handler.yml`, `.env.example` | Deployment contract (AC-011, AC-016)                                                                                                              |

**Conventions used by every task:**

- ESM only: relative imports end in `.js` (`import { loadConfig } from './config.js'`).
- Tests live in `tests/**/*.test.ts`, run with `npx vitest run <file>`.
- Never use `as any`. Narrow with `unknown` + type guards.
- Keep every function at cyclomatic complexity ≤ 10 (`AGENTS.md`); the handlers in `src/app.ts` are split into `handleDelivery` / `acceptAndForward` for exactly this reason.

---

## Task 0: Repository scaffold and toolchain

**Files:**

- Create: `package.json`, `tsconfig.json`, `tsconfig.build.json`, `vitest.config.ts`, `eslint.config.js`, `.prettierrc.json`, `.prettierignore`, `.gitignore`, `.env.example`

- [x] **Step 1: Create the worktree and feature branch**

```bash
cd "C:/Users/levon/Documents/Repos/Plane-Webhook-Helper"
git fetch origin
git worktree add ../Plane-Webhook-Helper--feat-webhook-handler -b feat/webhook-handler origin/main
cd ../Plane-Webhook-Helper--feat-webhook-handler
```

Expected: `Preparing worktree (new branch 'feat/webhook-handler')`. All later tasks run inside `../Plane-Webhook-Helper--feat-webhook-handler`.

- [x] **Step 2: Write `package.json`**

```json
{
  "name": "plane-webhook-handler",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "engines": {
    "node": ">=22"
  },
  "scripts": {
    "build": "tsc -p tsconfig.build.json",
    "dev": "tsx watch src/server.ts",
    "start": "node dist/server.js",
    "test": "vitest run",
    "test:watch": "vitest",
    "coverage": "vitest run --coverage",
    "lint": "eslint .",
    "format": "prettier --write .",
    "format:check": "prettier --check .",
    "audit:high": "npm audit --audit-level=high",
    "check": "npm run lint && npm run format:check && npm run coverage && npm run audit:high"
  },
  "dependencies": {
    "fastify": "^5.2.1"
  },
  "devDependencies": {
    "@eslint/js": "^9.19.0",
    "@types/node": "^22.13.0",
    "@vitest/coverage-v8": "^3.0.5",
    "eslint": "^9.19.0",
    "prettier": "^3.4.2",
    "tsx": "^4.19.2",
    "typescript": "^5.7.3",
    "typescript-eslint": "^8.23.0",
    "vitest": "^3.0.5"
  }
}
```

- [x] **Step 3: Install and record the resolved versions**

```bash
npm install
npm ls fastify vitest typescript
```

Expected: install exits 0 with no vulnerabilities reported at high severity. Note the resolved versions; they go in the commit body.

- [x] **Step 4: Write `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "lib": ["ES2023"],
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "outDir": "dist",
    "sourceMap": true,
    "skipLibCheck": true,
    "types": ["node"]
  },
  "include": ["src", "tests", "vitest.config.ts"]
}
```

- [x] **Step 5: Write `tsconfig.build.json`**

```json
{
  "extends": "./tsconfig.json",
  "compilerOptions": {
    "rootDir": "src",
    "noEmit": false
  },
  "include": ["src"]
}
```

- [x] **Step 6: Write `vitest.config.ts`**

```ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // Thin composition root: verified by the container smoke test (Task 12).
      exclude: ['src/server.ts'],
      thresholds: {
        lines: 85,
        functions: 85,
        branches: 85,
        statements: 85,
      },
      reporter: ['text', 'html'],
    },
  },
})
```

- [x] **Step 7: Write `eslint.config.js`**

```js
import js from '@eslint/js'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['dist/', 'coverage/', 'node_modules/', 'Doc/'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      complexity: ['error', 10],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
)
```

- [x] **Step 8: Write `.prettierrc.json`, `.prettierignore`, `.gitignore`, `.env.example`**

`.prettierrc.json`:

```json
{
  "semi": false,
  "singleQuote": true,
  "printWidth": 100,
  "trailingComma": "all"
}
```

`.prettierignore`:

```
dist/
coverage/
node_modules/
package-lock.json
```

`.gitignore`:

```
node_modules/
dist/
coverage/
.env
*.log
```

`.env.example` (values are placeholders; never commit real secrets):

```dotenv
PORT=8080
HOST=0.0.0.0
WEBHOOK_PATH=/plane
HEALTH_PATH=/healthz
OPENHANDS_URL=https://openhands.lsvelocity.org/api/automation/v1/events/46d09c5c-7d7d-585f-8c37-a6b45a3de738/plane-selfhosted
PLANE_WEBHOOK_SECRET=replace-with-regenerated-plane-secret
OPENHANDS_WEBHOOK_SECRET=replace-with-rotated-openhands-plane-source-secret
FORWARD_TIMEOUT_MS=5000
MAX_BODY_BYTES=1048576
FAILURE_THRESHOLD=3
LOG_LEVEL=info
LOG_BODIES=false
```

- [x] **Step 9: Verify the toolchain runs on an empty project**

```bash
npx tsc -p tsconfig.json --noEmit
npm run lint
npm run format
npm run format:check
```

Expected: `tsc` exits 0 (no sources yet is fine), `eslint .` exits 0, Prettier formats the config files and `format:check` reports "All matched files use Prettier code style!".

- [x] **Step 10: Commit**

```bash
git add -A
git commit -m "chore: scaffold TypeScript Fastify service with test and lint gates" -m "Plane: AUTOAGENT-2"
```

---

## Task 1: Configuration (`src/config.ts`) — FR-011, AC-012

**Files:**

- Create: `src/config.ts`
- Test: `tests/config.test.ts`

- [x] **Step 1: Write the failing test** — `tests/config.test.ts`

```ts
import { describe, expect, it } from 'vitest'

import { ConfigError, describeConfig, loadConfig } from '../src/config.js'

const base = {
  PORT: '8080',
  OPENHANDS_URL: 'http://upstream.test/events/plane-selfhosted',
  PLANE_WEBHOOK_SECRET: 'plane-secret-value',
  OPENHANDS_WEBHOOK_SECRET: 'openhands-secret-value',
}

describe('loadConfig', () => {
  it('applies the documented defaults', () => {
    const config = loadConfig(base)
    expect(config).toEqual({
      port: 8080,
      host: '0.0.0.0',
      webhookPath: '/plane',
      healthPath: '/healthz',
      openHandsUrl: 'http://upstream.test/events/plane-selfhosted',
      planeSecret: 'plane-secret-value',
      openHandsSecret: 'openhands-secret-value',
      forwardTimeoutMs: 5000,
      maxBodyBytes: 1048576,
      failureThreshold: 3,
      logLevel: 'info',
      logBodies: false,
      userAgent: 'plane-webhook-handler',
    })
  })

  it.each(['PORT', 'OPENHANDS_URL', 'PLANE_WEBHOOK_SECRET', 'OPENHANDS_WEBHOOK_SECRET'])(
    'names the missing required setting %s',
    (key) => {
      const env: Record<string, string> = { ...base }
      delete env[key]
      expect(() => loadConfig(env)).toThrowError(ConfigError)
      expect(() => loadConfig(env)).toThrowError(new RegExp(`Missing required setting: ${key}`))
    },
  )

  it('treats an empty required value as missing', () => {
    expect(() => loadConfig({ ...base, PLANE_WEBHOOK_SECRET: '' })).toThrowError(
      /Missing required setting: PLANE_WEBHOOK_SECRET/,
    )
  })

  it('names an invalid PORT', () => {
    expect(() => loadConfig({ ...base, PORT: 'abc' })).toThrowError(
      /Invalid setting: PORT must be a positive integer/,
    )
  })

  it('names a non-positive FORWARD_TIMEOUT_MS', () => {
    expect(() => loadConfig({ ...base, FORWARD_TIMEOUT_MS: '0' })).toThrowError(
      /Invalid setting: FORWARD_TIMEOUT_MS must be a positive integer/,
    )
  })

  it('names a malformed OPENHANDS_URL', () => {
    expect(() => loadConfig({ ...base, OPENHANDS_URL: 'not-a-url' })).toThrowError(
      /Invalid setting: OPENHANDS_URL must be an absolute URL/,
    )
  })

  it('names an unknown LOG_LEVEL', () => {
    expect(() => loadConfig({ ...base, LOG_LEVEL: 'trace' })).toThrowError(
      /Invalid setting: LOG_LEVEL must be "info" or "debug"/,
    )
  })

  it('names a non-boolean LOG_BODIES', () => {
    expect(() => loadConfig({ ...base, LOG_BODIES: 'yes' })).toThrowError(
      /Invalid setting: LOG_BODIES must be "true" or "false"/,
    )
  })

  it('accepts debug logging and opt-in body logging', () => {
    const config = loadConfig({ ...base, LOG_LEVEL: 'debug', LOG_BODIES: 'true' })
    expect(config.logLevel).toBe('debug')
    expect(config.logBodies).toBe(true)
  })
})

describe('describeConfig', () => {
  it('reports secret presence by name and never the values', () => {
    const safe = describeConfig(loadConfig(base))
    expect(safe.secrets).toEqual({
      planeWebhookSecret: true,
      openHandsWebhookSecret: true,
    })
    expect(safe.openHandsHost).toBe('upstream.test')
    expect(JSON.stringify(safe)).not.toContain('plane-secret-value')
    expect(JSON.stringify(safe)).not.toContain('openhands-secret-value')
  })
})
```

- [x] **Step 2: Run the test to verify it fails**

```bash
npx vitest run tests/config.test.ts
```

Expected: FAIL — `Cannot find module '../src/config.js'`.

- [x] **Step 3: Write minimal implementation** — `src/config.ts`

```ts
export type LogLevel = 'info' | 'debug'

export interface HandlerConfig {
  port: number
  host: string
  webhookPath: string
  healthPath: string
  openHandsUrl: string
  planeSecret: string
  openHandsSecret: string
  forwardTimeoutMs: number
  maxBodyBytes: number
  failureThreshold: number
  logLevel: LogLevel
  logBodies: boolean
  userAgent: string
}

export interface SafeConfig {
  port: number
  host: string
  webhookPath: string
  healthPath: string
  openHandsHost: string
  forwardTimeoutMs: number
  maxBodyBytes: number
  failureThreshold: number
  logLevel: LogLevel
  logBodies: boolean
  userAgent: string
  secrets: { planeWebhookSecret: boolean; openHandsWebhookSecret: boolean }
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]
  if (value === undefined || value === '') {
    throw new ConfigError(`Missing required setting: ${name}`)
  }
  return value
}

function positiveInt(raw: string, name: string): number {
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0) {
    throw new ConfigError(`Invalid setting: ${name} must be a positive integer`)
  }
  return value
}

function optionalInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  return positiveInt(env[name] ?? String(fallback), name)
}

function absoluteUrl(env: NodeJS.ProcessEnv, name: string): string {
  const raw = required(env, name)
  try {
    new URL(raw)
  } catch {
    throw new ConfigError(`Invalid setting: ${name} must be an absolute URL`)
  }
  return raw
}

function boolean(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const raw = env[name]
  if (raw === undefined || raw === '') return fallback
  if (raw === 'true') return true
  if (raw === 'false') return false
  throw new ConfigError(`Invalid setting: ${name} must be "true" or "false"`)
}

function logLevel(env: NodeJS.ProcessEnv): LogLevel {
  const raw = env.LOG_LEVEL ?? 'info'
  if (raw !== 'info' && raw !== 'debug') {
    throw new ConfigError('Invalid setting: LOG_LEVEL must be "info" or "debug"')
  }
  return raw
}

export function loadConfig(env: NodeJS.ProcessEnv): HandlerConfig {
  return {
    port: positiveInt(required(env, 'PORT'), 'PORT'),
    host: env.HOST ?? '0.0.0.0',
    webhookPath: env.WEBHOOK_PATH ?? '/plane',
    healthPath: env.HEALTH_PATH ?? '/healthz',
    openHandsUrl: absoluteUrl(env, 'OPENHANDS_URL'),
    planeSecret: required(env, 'PLANE_WEBHOOK_SECRET'),
    openHandsSecret: required(env, 'OPENHANDS_WEBHOOK_SECRET'),
    forwardTimeoutMs: optionalInt(env, 'FORWARD_TIMEOUT_MS', 5000),
    maxBodyBytes: optionalInt(env, 'MAX_BODY_BYTES', 1048576),
    failureThreshold: optionalInt(env, 'FAILURE_THRESHOLD', 3),
    logLevel: logLevel(env),
    logBodies: boolean(env, 'LOG_BODIES', false),
    userAgent: env.USER_AGENT ?? 'plane-webhook-handler',
  }
}

export function describeConfig(config: HandlerConfig): SafeConfig {
  return {
    port: config.port,
    host: config.host,
    webhookPath: config.webhookPath,
    healthPath: config.healthPath,
    openHandsHost: new URL(config.openHandsUrl).host,
    forwardTimeoutMs: config.forwardTimeoutMs,
    maxBodyBytes: config.maxBodyBytes,
    failureThreshold: config.failureThreshold,
    logLevel: config.logLevel,
    logBodies: config.logBodies,
    userAgent: config.userAgent,
    secrets: {
      planeWebhookSecret: config.planeSecret !== '',
      openHandsWebhookSecret: config.openHandsSecret !== '',
    },
  }
}
```

- [x] **Step 4: Run the test to verify it passes**

```bash
npx vitest run tests/config.test.ts
```

Expected: PASS — 11 tests.

- [x] **Step 5: Commit**

```bash
git add src/config.ts tests/config.test.ts
git commit -m "feat: validate handler settings from the environment" -m "Plane: AUTOAGENT-2"
```

---

## Task 2: HMAC signature module (`src/signature.ts`) — FR-002, FR-006, AC-014

**Files:**

- Create: `src/signature.ts`
- Test: `tests/signature.test.ts`

- [x] **Step 1: Write the failing test** — `tests/signature.test.ts`

```ts
import { createHmac } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { SIGNATURE_HEADER, signBody, verifyPlaneSignature } from '../src/signature.js'

const SECRET = 'test-plane-secret'

function hmac(body: Buffer, secret = SECRET): string {
  return createHmac('sha256', secret).update(body).digest('hex')
}

describe('signBody', () => {
  it('produces the hex HMAC-SHA256 of the exact bytes', () => {
    const body = Buffer.from('{"event":"workitem.updated"}', 'utf8')
    expect(signBody(body, SECRET)).toBe(hmac(body))
  })

  it('is sensitive to a single changed byte', () => {
    const a = Buffer.from('{"a":1}', 'utf8')
    const b = Buffer.from('{"a":2}', 'utf8')
    expect(signBody(a, SECRET)).not.toBe(signBody(b, SECRET))
  })
})

describe('verifyPlaneSignature', () => {
  const body = Buffer.from('{"event":"workitem.updated","event_id":"x"}', 'utf8')

  it('accepts a matching hex signature', () => {
    expect(verifyPlaneSignature(body, hmac(body), SECRET)).toBe(true)
  })

  it('accepts a sha256= prefixed signature', () => {
    expect(verifyPlaneSignature(body, `sha256=${hmac(body)}`, SECRET)).toBe(true)
  })

  it('rejects a missing header', () => {
    expect(verifyPlaneSignature(body, undefined, SECRET)).toBe(false)
  })

  it('rejects an empty header', () => {
    expect(verifyPlaneSignature(body, '', SECRET)).toBe(false)
  })

  it('rejects a tampered body', () => {
    expect(verifyPlaneSignature(Buffer.from('{}', 'utf8'), hmac(body), SECRET)).toBe(false)
  })

  it('rejects the wrong secret', () => {
    expect(verifyPlaneSignature(body, hmac(body, 'other-secret'), SECRET)).toBe(false)
  })

  it('rejects a signature of the wrong length without throwing', () => {
    expect(verifyPlaneSignature(body, 'deadbeef', SECRET)).toBe(false)
  })

  it('rejects a non-hex signature of the right length', () => {
    expect(verifyPlaneSignature(body, 'z'.repeat(64), SECRET)).toBe(false)
  })
})

describe('SIGNATURE_HEADER', () => {
  it('is the header OpenHands is configured to read', () => {
    expect(SIGNATURE_HEADER).toBe('X-Plane-Signature')
  })
})
```

- [x] **Step 2: Run the test to verify it fails**

```bash
npx vitest run tests/signature.test.ts
```

Expected: FAIL — `Cannot find module '../src/signature.js'`.

- [x] **Step 3: Write minimal implementation** — `src/signature.ts`

```ts
import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * OpenHands' `custom_webhooks` row for source `plane-selfhosted` reads this
 * header with scheme `hmac_sha256_hex` (Doc/plane-webhook-ingestion.md §1).
 * Plane signs inbound deliveries with the same header and scheme.
 */
export const SIGNATURE_HEADER = 'X-Plane-Signature'

const PREFIX = 'sha256='

export function signBody(body: Buffer, secret: string): string {
  return createHmac('sha256', secret).update(body).digest('hex')
}

export function verifyPlaneSignature(
  body: Buffer,
  header: string | undefined,
  secret: string,
): boolean {
  if (header === undefined || header === '') return false
  const provided = header.startsWith(PREFIX) ? header.slice(PREFIX.length) : header
  const expected = signBody(body, secret)
  // timingSafeEqual throws on length mismatch, so the length gate comes first.
  if (provided.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(expected, 'utf8'))
}
```

- [x] **Step 4: Run the test to verify it passes**

```bash
npx vitest run tests/signature.test.ts
```

Expected: PASS — 11 tests.

- [x] **Step 5: Commit**

```bash
git add src/signature.ts tests/signature.test.ts
git commit -m "feat: verify and produce Plane HMAC signatures in constant time" -m "Plane: AUTOAGENT-2"
```

---

## Task 3: Payload module (`src/payload.ts`) — FR-003, FR-004, FR-005, §7 last row, AC-003, AC-013

**Files:**

- Create: `src/payload.ts`, `tests/fixtures/plane-v2-delivery.json`, `tests/fixtures/plane-shape-b.json`
- Test: `tests/payload.test.ts`

- [x] **Step 1: Create the recorded fixtures**

`tests/fixtures/plane-v2-delivery.json` — the real stored v2 envelope copied verbatim from `Doc/plane-webhook-ingestion.md` §2 Shape A. **Replace this file with bytes captured from a real delivery at cutover** (Spec §17 "Test fixtures"); the shape below is the documented real payload, not hand-written JSON.

```json
{
  "version": "v2",
  "delivery_id": "033bae2a-52b5-47c0-804c-9c84df926d26",
  "event_id": "a9e9befa-dfa7-45af-b786-6156c30dad14",
  "entity_id": "709afc6a-4b8a-4b66-9c74-0c05a62ae19c",
  "entity_type": "issue",
  "event": "workitem.updated",
  "webhook_id": "66deb43f-518a-4d1e-a13b-ae42f799d03d",
  "workspace_id": "e1e4e926-c506-4542-8459-a4a128fdd09b",
  "data": {
    "id": "709afc6a-4b8a-4b66-9c74-0c05a62ae19c",
    "name": "connection test",
    "project_id": "36563f2b-b8d0-40dd-9511-ad776f387342",
    "workspace_id": "e1e4e926-c506-4542-8459-a4a128fdd09b",
    "state_id": "7f37e150-905d-4800-933b-517a0642203d",
    "state_group": "started",
    "label_ids": ["da2906b4-2183-48eb-b0d3-d445673f9940"],
    "assignee_ids": ["5718884f-b306-4c73-9799-9b4732abdeb7"],
    "min_label_name": "openhands",
    "created_by_id": "5718884f-b306-4c73-9799-9b4732abdeb7",
    "updated_by_id": "5718884f-b306-4c73-9799-9b4732abdeb7",
    "priority": "none",
    "priority_rank": 4,
    "sequence_id": 1,
    "sort_order": 65535,
    "created_at": "2026-12-05T22:37:26.546891+00:00",
    "updated_at": "2026-12-06T00:45:15.718232+00:00",
    "last_activity_at": "2026-12-06T00:45:15.713963+00:00",
    "description_json": {},
    "parent_id": null,
    "type_id": null,
    "estimate_point_id": null,
    "target_date": null,
    "start_date": "2026-12-05",
    "archived_at": null,
    "deleted_at": null,
    "completed_at": null,
    "is_draft": false
  },
  "previous_attributes": { "state_id": "a744efc0-fc73-446d-bee0-dca96fb3f922" }
}
```

`tests/fixtures/plane-shape-b.json` — the alternate `issue`/`updated` shape from `Doc/plane-webhook-ingestion.md` §2 Shape B. It has **no `event_id`**, which is what exercises Spec §7's last row.

```json
{
  "event": "issue",
  "action": "updated",
  "data": {
    "id": "709afc6a-4b8a-4b66-9c74-0c05a62ae19c",
    "labels": [
      { "id": "da2906b4-2183-48eb-b0d3-d445673f9940", "name": "test", "color": "#9900EF" }
    ],
    "state": { "id": "7f37e150-905d-4800-933b-517a0642203d", "name": "Todo", "group": "unstarted" },
    "description_html": "<p>body</p>",
    "description_stripped": "body",
    "created_by": "5718884f-b306-4c73-9799-9b4732abdeb7",
    "updated_by": "5718884f-b306-4c73-9799-9b4732abdeb7",
    "project": "36563f2b-b8d0-40dd-9511-ad776f387342"
  },
  "activity": {
    "field": "label_ids",
    "new_value": ["da2906b4-2183-48eb-b0d3-d445673f9940"],
    "old_value": [],
    "actor": {
      "id": "5718884f-b306-4c73-9799-9b4732abdeb7",
      "first_name": "Levon",
      "email": "levon@example.test",
      "display_name": "levonswenson"
    },
    "new_identifier": "b5ac4004-0000-0000-0000-000000000000"
  },
  "triggered_via": null
}
```

- [x] **Step 2: Write the failing test** — `tests/payload.test.ts`

```ts
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import {
  deliveryIds,
  eventIdProblem,
  MAX_EVENT_ID_LENGTH,
  parsePayload,
  type JsonObject,
} from '../src/payload.js'

function fixture(name: string): Buffer {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url))
}

function parsed(name: string): JsonObject {
  const result = parsePayload(fixture(name))
  if (!result.ok) throw new Error(`fixture ${name} should parse`)
  return result.payload
}

describe('parsePayload', () => {
  it('rejects an empty body', () => {
    expect(parsePayload(Buffer.alloc(0))).toEqual({ ok: false, reason: 'empty' })
  })

  it('rejects a body that is not valid JSON', () => {
    expect(parsePayload(Buffer.from('not json', 'utf8'))).toEqual({
      ok: false,
      reason: 'invalid-json',
    })
  })

  it.each(['[]', '"x"', '123', 'null', 'true'])('rejects JSON that is not an object: %s', (raw) => {
    expect(parsePayload(Buffer.from(raw, 'utf8'))).toEqual({ ok: false, reason: 'not-an-object' })
  })

  it('parses the recorded Plane fixture into an object', () => {
    const result = parsePayload(fixture('plane-v2-delivery.json'))
    expect(result.ok).toBe(true)
  })

  it('keeps unknown fields (FR-004 semantic equality)', () => {
    const payload = parsed('plane-v2-delivery.json')
    expect(JSON.parse(JSON.stringify(payload))).toEqual(
      JSON.parse(fixture('plane-v2-delivery.json').toString('utf8')),
    )
  })
})

describe('eventIdProblem', () => {
  it('returns null for a usable event_id', () => {
    expect(eventIdProblem({ event_id: 'a9e9befa-dfa7-45af-b786-6156c30dad14' })).toBeNull()
  })

  it('flags a missing event_id', () => {
    expect(eventIdProblem({})).toBe('event_id-missing')
  })

  it('flags an empty event_id', () => {
    expect(eventIdProblem({ event_id: '' })).toBe('event_id-empty')
  })

  it('flags a non-string event_id', () => {
    expect(eventIdProblem({ event_id: 42 })).toBe('event_id-not-a-string')
  })

  it(`flags an event_id longer than ${MAX_EVENT_ID_LENGTH} chars`, () => {
    expect(eventIdProblem({ event_id: 'x'.repeat(MAX_EVENT_ID_LENGTH + 1) })).toBe(
      'event_id-too-long',
    )
  })

  it('flags the Shape B fixture, which carries no event_id', () => {
    expect(eventIdProblem(parsed('plane-shape-b.json'))).toBe('event_id-missing')
  })
})

describe('deliveryIds', () => {
  it('extracts the identity fields from the v2 fixture', () => {
    expect(deliveryIds(parsed('plane-v2-delivery.json'))).toEqual({
      event_id: 'a9e9befa-dfa7-45af-b786-6156c30dad14',
      delivery_id: '033bae2a-52b5-47c0-804c-9c84df926d26',
      event: 'workitem.updated',
      work_item_id: '709afc6a-4b8a-4b66-9c74-0c05a62ae19c',
      project_id: '36563f2b-b8d0-40dd-9511-ad776f387342',
    })
  })

  it('returns nulls for fields that are absent or the wrong type', () => {
    expect(deliveryIds({ event_id: 7, data: 'nope' })).toEqual({
      event_id: null,
      delivery_id: null,
      event: null,
      work_item_id: null,
      project_id: null,
    })
  })
})
```

- [x] **Step 3: Run the test to verify it fails**

```bash
npx vitest run tests/payload.test.ts
```

Expected: FAIL — `Cannot find module '../src/payload.js'`.

- [x] **Step 4: Write minimal implementation** — `src/payload.ts`

```ts
export type JsonObject = Record<string, unknown>

export type ParseFailure = 'empty' | 'invalid-json' | 'not-an-object'

export type ParseResult = { ok: true; payload: JsonObject } | { ok: false; reason: ParseFailure }

/** OpenHands requires the value of `event_id_expr` to be a non-empty string of at most 255 chars. */
export const MAX_EVENT_ID_LENGTH = 255

export function parsePayload(raw: Buffer): ParseResult {
  if (raw.length === 0) return { ok: false, reason: 'empty' }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.toString('utf8'))
  } catch {
    return { ok: false, reason: 'invalid-json' }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'not-an-object' }
  }
  return { ok: true, payload: parsed as JsonObject }
}

export function eventIdProblem(payload: JsonObject): string | null {
  const value = payload.event_id
  if (value === undefined) return 'event_id-missing'
  if (typeof value !== 'string') return 'event_id-not-a-string'
  if (value === '') return 'event_id-empty'
  if (value.length > MAX_EVENT_ID_LENGTH) return 'event_id-too-long'
  return null
}

export interface DeliveryIds {
  event_id: string | null
  delivery_id: string | null
  event: string | null
  work_item_id: string | null
  project_id: string | null
}

/**
 * Keys are snake_case so the result can be spread straight into the FR-009 log
 * record without a renaming step.
 */
export function deliveryIds(payload: JsonObject): DeliveryIds {
  const data =
    typeof payload.data === 'object' && payload.data !== null ? (payload.data as JsonObject) : {}
  return {
    event_id: asString(payload.event_id),
    delivery_id: asString(payload.delivery_id),
    event: asString(payload.event),
    work_item_id: asString(payload.entity_id),
    project_id: asString(data.project_id),
  }
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}
```

- [x] **Step 5: Run the test to verify it passes**

```bash
npx vitest run tests/payload.test.ts
```

Expected: PASS — 15 tests.

- [x] **Step 6: Commit**

```bash
git add src/payload.ts tests/payload.test.ts tests/fixtures
git commit -m "feat: parse and classify Plane webhook payloads without losing fields" -m "Plane: AUTOAGENT-2"
```

---

## Task 4: Decision seam (`src/decision.ts`) — FR-014

**Files:**

- Create: `src/decision.ts`
- Test: `tests/decision.test.ts`

- [x] **Step 1: Write the failing test** — `tests/decision.test.ts`

```ts
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { decide } from '../src/decision.js'

describe('decide (FR-014 seam)', () => {
  it('allows every payload today', () => {
    const payload = JSON.parse(
      readFileSync(new URL('./fixtures/plane-v2-delivery.json', import.meta.url), 'utf8'),
    )
    expect(decide(payload)).toEqual({ allow: true })
  })

  it('is a pure function of the payload — no I/O, no state', () => {
    const first = decide({ event: 'workitem.updated' })
    const second = decide({ event: 'workitem.updated' })
    expect(second).toEqual(first)
  })
})
```

- [x] **Step 2: Run the test to verify it fails**

```bash
npx vitest run tests/decision.test.ts
```

Expected: FAIL — `Cannot find module '../src/decision.js'`.

- [x] **Step 3: Write minimal implementation** — `src/decision.ts`

```ts
import type { JsonObject } from './payload.js'

export interface Decision {
  allow: boolean
  reason?: string
}

/**
 * FR-014: the single seam where AUTOAGENT-3 (label/status filtering, routing) and
 * AUTOAGENT-1 / AUTOAGENT-4 (event_id dedup, quiet-period debounce, per-ticket
 * lock, bot-account filter) will hook in.
 *
 * This function is the ONLY place a delivery may be denied for a business reason.
 * It must stay synchronous, side-effect free, and independent of verification
 * (src/signature.ts) and forwarding (src/forwarder.ts). Today it allows
 * everything; `allow: false` is reachable only through a test-injected seam.
 */
export function decide(_payload: JsonObject): Decision {
  return { allow: true }
}
```

- [x] **Step 4: Run the test to verify it passes**

```bash
npx vitest run tests/decision.test.ts
```

Expected: PASS — 2 tests.

- [x] **Step 5: Commit**

```bash
git add src/decision.ts tests/decision.test.ts
git commit -m "feat: add the decision seam reserved for filtering and dedup rules" -m "Plane: AUTOAGENT-2"
```

---

## Task 5: Failure tracker (`src/failure-tracker.ts`) — FR-010, FR-016, AC-009

**Files:**

- Create: `src/failure-tracker.ts`
- Test: `tests/failure-tracker.test.ts`

- [x] **Step 1: Write the failing test** — `tests/failure-tracker.test.ts`

```ts
import { describe, expect, it } from 'vitest'

import { FailureTracker } from '../src/failure-tracker.js'

describe('FailureTracker', () => {
  it('starts ok with no history', () => {
    expect(new FailureTracker(3).snapshot()).toEqual({
      status: 'ok',
      consecutive_forward_failures: 0,
      last_upstream_status: null,
    })
  })

  it('stays ok below the threshold', () => {
    const tracker = new FailureTracker(3)
    tracker.recordFailure(401)
    tracker.recordFailure(401)
    expect(tracker.snapshot()).toEqual({
      status: 'ok',
      consecutive_forward_failures: 2,
      last_upstream_status: 401,
    })
  })

  it('goes degraded at the threshold', () => {
    const tracker = new FailureTracker(3)
    for (let attempt = 0; attempt < 3; attempt += 1) tracker.recordFailure(401)
    expect(tracker.snapshot()).toEqual({
      status: 'degraded',
      consecutive_forward_failures: 3,
      last_upstream_status: 401,
    })
  })

  it('records null status for timeouts and unreachable upstreams', () => {
    const tracker = new FailureTracker(1)
    tracker.recordFailure(null)
    expect(tracker.snapshot()).toEqual({
      status: 'degraded',
      consecutive_forward_failures: 1,
      last_upstream_status: null,
    })
  })

  it('clears on the next success', () => {
    const tracker = new FailureTracker(2)
    tracker.recordFailure(502)
    tracker.recordFailure(502)
    expect(tracker.snapshot().status).toBe('degraded')
    tracker.recordSuccess(200)
    expect(tracker.snapshot()).toEqual({
      status: 'ok',
      consecutive_forward_failures: 0,
      last_upstream_status: 200,
    })
  })

  it('does not count a 200 with matched = 0 as a failure', () => {
    const tracker = new FailureTracker(1)
    tracker.recordSuccess(200)
    expect(tracker.snapshot().status).toBe('ok')
  })
})
```

- [x] **Step 2: Run the test to verify it fails**

```bash
npx vitest run tests/failure-tracker.test.ts
```

Expected: FAIL — `Cannot find module '../src/failure-tracker.js'`.

- [x] **Step 3: Write minimal implementation** — `src/failure-tracker.ts`

```ts
export interface HealthSnapshot {
  status: 'ok' | 'degraded'
  consecutive_forward_failures: number
  last_upstream_status: number | null
}

/**
 * FR-016: counts consecutive forward failures (non-2xx, timeout, or connection
 * failure) and reports degraded health once the threshold is reached. A 2xx from
 * OpenHands always clears the counter, including `200 / matched = 0`, which is a
 * normal accepted delivery (Doc/plane-webhook-ingestion.md §3 step 5).
 *
 * In-memory only (FR-012). A process restart resets it, which is why the health
 * endpoint must never answer non-2xx for `degraded` (FR-010).
 */
export class FailureTracker {
  private failures = 0
  private lastStatus: number | null = null

  constructor(private readonly threshold: number) {}

  recordSuccess(status: number): void {
    this.failures = 0
    this.lastStatus = status
  }

  recordFailure(status: number | null): void {
    this.failures += 1
    this.lastStatus = status
  }

  snapshot(): HealthSnapshot {
    return {
      status: this.failures >= this.threshold ? 'degraded' : 'ok',
      consecutive_forward_failures: this.failures,
      last_upstream_status: this.lastStatus,
    }
  }
}
```

- [x] **Step 4: Run the test to verify it passes**

```bash
npx vitest run tests/failure-tracker.test.ts
```

Expected: PASS — 6 tests.

- [x] **Step 5: Commit**

```bash
git add src/failure-tracker.ts tests/failure-tracker.test.ts
git commit -m "feat: count consecutive forward failures for degraded health" -m "Plane: AUTOAGENT-2"
```

---

## Task 6: Test helpers and the structured logger (`src/logging.ts`) — FR-009, §8, §15, AC-018

**Files:**

- Create: `tests/helpers/testConfig.ts`, `tests/helpers/captureLogger.ts`, `src/logging.ts`
- Test: `tests/logging.test.ts`

- [x] **Step 1: Write the shared test config factory** — `tests/helpers/testConfig.ts`

```ts
import type { HandlerConfig } from '../../src/config.js'

export const TEST_PLANE_SECRET = 'test-plane-secret'
export const TEST_OPENHANDS_SECRET = 'test-openhands-secret'
export const TEST_UPSTREAM_URL =
  'http://upstream.test/api/automation/v1/events/org/plane-selfhosted'

export function testConfig(overrides: Partial<HandlerConfig> = {}): HandlerConfig {
  return {
    port: 0,
    host: '127.0.0.1',
    webhookPath: '/plane',
    healthPath: '/healthz',
    openHandsUrl: TEST_UPSTREAM_URL,
    planeSecret: TEST_PLANE_SECRET,
    openHandsSecret: TEST_OPENHANDS_SECRET,
    forwardTimeoutMs: 200,
    maxBodyBytes: 1024,
    failureThreshold: 3,
    logLevel: 'info',
    logBodies: false,
    userAgent: 'plane-webhook-handler-test',
    ...overrides,
  }
}
```

- [x] **Step 2: Write the capturing logger helper** — `tests/helpers/captureLogger.ts`

```ts
import { createLogger, type DeliveryRecord } from '../../src/logging.js'

export interface Captured {
  logger: ReturnType<typeof createLogger>
  lines: Record<string, unknown>[]
  deliveries: DeliveryRecord[]
  warnLines: Record<string, unknown>[]
}

/**
 * Wraps the real logger so app tests assert on the exact lines the operator
 * would see, instead of on a fake logger that could drift from src/logging.ts.
 */
export function captureLogger(options?: {
  logLevel?: 'info' | 'debug'
  logBodies?: boolean
}): Captured {
  const lines: Record<string, unknown>[] = []
  const logger = createLogger(
    (line) => {
      lines.push(JSON.parse(line) as Record<string, unknown>)
    },
    {
      logLevel: options?.logLevel ?? 'info',
      logBodies: options?.logBodies ?? false,
    },
  )
  return {
    logger,
    lines,
    get deliveries() {
      return lines.filter((line) => line.message === 'delivery') as unknown as DeliveryRecord[]
    },
    get warnLines() {
      return lines.filter((line) => line.level === 'warn')
    },
  }
}
```

- [x] **Step 3: Write the failing test** — `tests/logging.test.ts`

```ts
import { describe, expect, it } from 'vitest'

import { describeConfig, loadConfig } from '../src/config.js'
import { createLogger, type DeliveryRecord } from '../src/logging.js'

const base: DeliveryRecord = {
  outcome: 'forwarded',
  plane_delivery_id: 'plane-delivery-1',
  event: 'workitem.updated',
  event_id: 'event-1',
  delivery_id: 'body-delivery-1',
  work_item_id: 'issue-1',
  project_id: 'project-1',
  received_at: '2026-12-08T10:00:00.000Z',
  duration_ms: 12,
}

function capture(options?: { logLevel?: 'info' | 'debug'; logBodies?: boolean }) {
  const lines: Record<string, unknown>[] = []
  const logger = createLogger(
    (line) => {
      lines.push(JSON.parse(line) as Record<string, unknown>)
    },
    { logLevel: options?.logLevel ?? 'info', logBodies: options?.logBodies ?? false },
  )
  return { lines, logger }
}

describe('logger.delivery', () => {
  it('emits one JSON line per delivery with every FR-009 field', () => {
    const { lines, logger } = capture()
    logger.delivery({
      ...base,
      upstream_status: 200,
      upstream: { received: true, matched: 1, runs_created: 1, conversations_continued: 0 },
    })
    expect(lines).toHaveLength(1)
    expect(lines[0]).toEqual({
      level: 'info',
      message: 'delivery',
      outcome: 'forwarded',
      plane_delivery_id: 'plane-delivery-1',
      event: 'workitem.updated',
      event_id: 'event-1',
      delivery_id: 'body-delivery-1',
      work_item_id: 'issue-1',
      project_id: 'project-1',
      received_at: '2026-12-08T10:00:00.000Z',
      duration_ms: 12,
      upstream_status: 200,
      upstream: { received: true, matched: 1, runs_created: 1, conversations_continued: 0 },
    })
  })

  it('logs a forwarded delivery at info level', () => {
    const { lines, logger } = capture()
    logger.delivery(base)
    expect(lines[0]?.level).toBe('info')
  })

  it('logs rejections and drops at warn level with the reason', () => {
    const { lines, logger } = capture()
    logger.delivery({ ...base, outcome: 'rejected(auth)', reason: 'missing-signature' })
    logger.delivery({
      ...base,
      outcome: 'dropped(upstream-timeout)',
      reason: 'forward timed out after 200ms',
    })
    expect(lines.map((line) => [line.level, line.outcome, line.reason])).toEqual([
      ['warn', 'rejected(auth)', 'missing-signature'],
      ['warn', 'dropped(upstream-timeout)', 'forward timed out after 200ms'],
    ])
  })

  it('omits the payload body unless body logging is opted in', () => {
    const off = capture()
    off.logger.delivery({ ...base, body: { secret_ticket_text: 'do not log' } })
    expect(JSON.stringify(off.lines)).not.toContain('do not log')

    const on = capture({ logBodies: true })
    on.logger.delivery({ ...base, body: { ticket: 'log me' } })
    expect(JSON.stringify(on.lines)).toContain('log me')
  })

  it('emits payload warnings as their own warn line', () => {
    const { lines, logger } = capture()
    logger.warn('payload-warning', { reason: 'event_id-missing', plane_delivery_id: 'p1' })
    expect(lines[0]).toEqual({
      level: 'warn',
      message: 'payload-warning',
      reason: 'event_id-missing',
      plane_delivery_id: 'p1',
    })
  })

  it('suppresses debug lines at info level', () => {
    const { lines, logger } = capture({ logLevel: 'info' })
    logger.debug('raw-body', { bytes: 10 })
    expect(lines).toHaveLength(0)
  })

  it('emits debug lines at debug level', () => {
    const { lines, logger } = capture({ logLevel: 'debug' })
    logger.debug('raw-body', { bytes: 10 })
    expect(lines[0]).toEqual({ level: 'debug', message: 'raw-body', bytes: 10 })
  })
})

describe('logger.startup', () => {
  it('logs effective non-secret settings and secret presence only', () => {
    const { lines, logger } = capture()
    const config = loadConfig({
      PORT: '8080',
      OPENHANDS_URL: 'http://upstream.test/events/plane-selfhosted',
      PLANE_WEBHOOK_SECRET: 'super-secret-inbound',
      OPENHANDS_WEBHOOK_SECRET: 'super-secret-outbound',
    })
    logger.startup(describeConfig(config))
    expect(lines).toHaveLength(1)
    const line = lines[0] as { level: string; message: string; config: Record<string, unknown> }
    expect(line.level).toBe('info')
    expect(line.message).toBe('startup')
    expect(line.config.webhookPath).toBe('/plane')
    expect(line.config.healthPath).toBe('/healthz')
    expect(line.config.forwardTimeoutMs).toBe(5000)
    expect(line.config.maxBodyBytes).toBe(1048576)
    expect(line.config.failureThreshold).toBe(3)
    expect(line.config.secrets).toEqual({
      planeWebhookSecret: true,
      openHandsWebhookSecret: true,
    })
    expect(JSON.stringify(lines)).not.toContain('super-secret-inbound')
    expect(JSON.stringify(lines)).not.toContain('super-secret-outbound')
  })
})
```

- [x] **Step 4: Run the test to verify it fails**

```bash
npx vitest run tests/logging.test.ts
```

Expected: FAIL — `Cannot find module '../src/logging.js'`.

- [x] **Step 5: Write minimal implementation** — `src/logging.ts`

```ts
import type { SafeConfig } from './config.js'
import type { ForwardOutcome } from './forwarder.js'

/**
 * The terminal outcome vocabulary of Spec §7, plus `dropped(rule)`, which is
 * reserved for the FR-014 decision seam and unreachable until a rule exists.
 */
export type Outcome = 'rejected(auth)' | 'rejected(body)' | 'dropped(rule)' | ForwardOutcome

export interface UpstreamSummary {
  received?: boolean
  matched?: number | null
  runs_created?: number
  conversations_continued?: number
}

export interface DeliveryRecord {
  outcome: Outcome
  plane_delivery_id: string | null
  event: string | null
  event_id: string | null
  delivery_id: string | null
  work_item_id: string | null
  project_id: string | null
  received_at: string
  duration_ms: number
  reason?: string
  warnings?: string[]
  upstream_status?: number | null
  upstream?: UpstreamSummary
  body?: unknown
}

type Level = 'debug' | 'info' | 'warn' | 'error'

export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void
  info(message: string, fields?: Record<string, unknown>): void
  warn(message: string, fields?: Record<string, unknown>): void
  error(message: string, fields?: Record<string, unknown>): void
  delivery(record: DeliveryRecord): void
  startup(config: SafeConfig): void
}

export function createLogger(
  write: (line: string) => void,
  options: { logLevel: 'info' | 'debug'; logBodies: boolean },
): Logger {
  const emit = (level: Level, message: string, fields: Record<string, unknown> = {}): void => {
    if (level === 'debug' && options.logLevel !== 'debug') return
    write(JSON.stringify({ level, message, ...fields }))
  }

  return {
    debug: (message, fields) => emit('debug', message, fields),
    info: (message, fields) => emit('info', message, fields),
    warn: (message, fields) => emit('warn', message, fields),
    error: (message, fields) => emit('error', message, fields),
    delivery: (record) => {
      const level: Level = record.outcome === 'forwarded' ? 'info' : 'warn'
      const fields = { ...record } as Record<string, unknown>
      if (!options.logBodies) delete fields.body
      emit(level, 'delivery', fields)
    },
    startup: (config) => emit('info', 'startup', { config }),
  }
}
```

- [x] **Step 6: Run the test to verify it passes**

```bash
npx vitest run tests/logging.test.ts
```

Expected: PASS — 8 tests. (`src/logging.ts` imports `ForwardOutcome` from `src/forwarder.js`, which does not exist yet — that is fine for Vitest, which erases type-only imports. `npx tsc -p tsconfig.json --noEmit` will fail until Task 7 creates it, so do not run the build gate before Task 7.)

- [x] **Step 7: Commit**

```bash
git add src/logging.ts tests/logging.test.ts tests/helpers
git commit -m "feat: emit one structured log line per delivery" -m "Plane: AUTOAGENT-2"
```

---

## Task 7: Forwarder (`src/forwarder.ts`) — FR-006, FR-007, FR-015, FR-017, AC-014, AC-017

**Files:**

- Create: `src/forwarder.ts`, `tests/helpers/fetchStub.ts`
- Test: `tests/forwarder.test.ts`

- [x] **Step 1: Write the fetch stub helper** — `tests/helpers/fetchStub.ts`

```ts
import type { FetchLike, UpstreamRequest } from '../../src/forwarder.js'

export interface CapturedRequest {
  url: string
  method: string
  headers: Record<string, string>
  body: Buffer
}

export interface StubOptions {
  status?: number
  body?: string
  error?: Error
  /** Resolve only after this many ms; combined with a short forward timeout it produces a real abort. */
  delayMs?: number
}

/**
 * Stands in for OpenHands. Records the exact bytes and headers the handler sent,
 * which is what AC-014 (signature over transmitted bytes) and AC-017 (outbound
 * header set) are checked against.
 */
export function stubFetch(options: StubOptions = {}) {
  const requests: CapturedRequest[] = []

  const fetchImpl: FetchLike = async (url, init: UpstreamRequest) => {
    requests.push({
      url,
      method: init.method,
      headers: init.headers,
      body: Buffer.from(init.body),
    })
    if (options.error !== undefined) throw options.error
    if (options.delayMs !== undefined) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => resolve(), options.delayMs)
        init.signal.addEventListener('abort', () => {
          clearTimeout(timer)
          const abortError = new Error('This operation was aborted')
          abortError.name = 'TimeoutError'
          reject(abortError)
        })
      })
    }
    return {
      status: options.status ?? 200,
      text: async () => options.body ?? '',
    }
  }

  return { fetchImpl, requests }
}

export function timeoutError(): Error {
  const error = new Error('The operation was timed out')
  error.name = 'TimeoutError'
  return error
}

export function unreachableError(): Error {
  return new TypeError('fetch failed')
}
```

- [x] **Step 2: Write the failing test** — `tests/forwarder.test.ts`

```ts
import { createHmac } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { buildOutbound, forwardPayload, SIGNATURE_HEADER } from '../src/forwarder.js'
import { stubFetch, timeoutError, unreachableError } from './helpers/fetchStub.js'
import { TEST_OPENHANDS_SECRET, TEST_UPSTREAM_URL, testConfig } from './helpers/testConfig.js'

const payload = {
  event: 'workitem.updated',
  event_id: 'event-1',
  data: { label_ids: ['label-1'] },
}

describe('buildOutbound', () => {
  it('serializes once and signs the exact bytes it will send (FR-006)', () => {
    const { body, headers } = buildOutbound(payload, testConfig())
    const expected = createHmac('sha256', TEST_OPENHANDS_SECRET).update(body).digest('hex')
    expect(headers[SIGNATURE_HEADER]).toBe(expected)
    expect(JSON.parse(body.toString('utf8'))).toEqual(payload)
  })

  it('sends exactly the outbound header set (FR-017, AC-017)', () => {
    const { headers } = buildOutbound(payload, testConfig({ userAgent: 'ua-test' }))
    expect(Object.keys(headers).sort()).toEqual(['content-type', 'user-agent', 'x-plane-signature'])
    expect(headers['content-type']).toBe('application/json')
    expect(headers['user-agent']).toBe('ua-test')
  })
})

describe('forwardPayload', () => {
  it('posts to the configured URL and reports forwarded on 2xx', async () => {
    const { fetchImpl, requests } = stubFetch({
      status: 200,
      body: '{"received":true,"matched":1,"runs_created":["run-1"],"conversations_continued":[]}',
    })
    const result = await forwardPayload(payload, testConfig(), fetchImpl)
    expect(requests[0]?.url).toBe(TEST_UPSTREAM_URL)
    expect(requests[0]?.method).toBe('POST')
    expect(result.outcome).toBe('forwarded')
    expect(result.status).toBe(200)
    expect(result.body).toEqual({
      received: true,
      matched: 1,
      runs_created: ['run-1'],
      conversations_continued: [],
    })
  })

  it('the signature verifies against the transmitted bytes (AC-014)', async () => {
    const { fetchImpl, requests } = stubFetch({ status: 200 })
    await forwardPayload(payload, testConfig(), fetchImpl)
    const sent = requests[0]
    if (!sent) throw new Error('no request captured')
    const recomputed = createHmac('sha256', TEST_OPENHANDS_SECRET).update(sent.body).digest('hex')
    expect(sent.headers[SIGNATURE_HEADER]).toBe(recomputed)
  })

  it('reports dropped(upstream-status) with the status on non-2xx', async () => {
    const { fetchImpl } = stubFetch({ status: 401, body: '{"detail":"Invalid signature"}' })
    const result = await forwardPayload(payload, testConfig(), fetchImpl)
    expect(result.outcome).toBe('dropped(upstream-status)')
    expect(result.status).toBe(401)
    expect(result.reason).toBe('upstream returned 401')
  })

  it('treats 200 with matched = 0 as a normal accepted delivery', async () => {
    const { fetchImpl } = stubFetch({
      status: 200,
      body: '{"received":true,"matched":0,"runs_created":[],"conversations_continued":[]}',
    })
    const result = await forwardPayload(payload, testConfig(), fetchImpl)
    expect(result.outcome).toBe('forwarded')
    expect(result.body?.matched).toBe(0)
  })

  it('reports dropped(upstream-timeout) when the deadline aborts', async () => {
    const { fetchImpl } = stubFetch({ delayMs: 500 })
    const result = await forwardPayload(payload, testConfig({ forwardTimeoutMs: 20 }), fetchImpl)
    expect(result.outcome).toBe('dropped(upstream-timeout)')
    expect(result.status).toBeNull()
    expect(result.reason).toContain('forward timed out after 20ms')
  })

  it('reports dropped(upstream-timeout) for a thrown TimeoutError', async () => {
    const { fetchImpl } = stubFetch({ error: timeoutError() })
    const result = await forwardPayload(payload, testConfig(), fetchImpl)
    expect(result.outcome).toBe('dropped(upstream-timeout)')
  })

  it('reports dropped(upstream-unreachable) for a connection failure', async () => {
    const { fetchImpl } = stubFetch({ error: unreachableError() })
    const result = await forwardPayload(payload, testConfig(), fetchImpl)
    expect(result.outcome).toBe('dropped(upstream-unreachable)')
    expect(result.status).toBeNull()
    expect(result.reason).toContain('fetch failed')
  })

  it('survives an unparseable upstream body', async () => {
    const { fetchImpl } = stubFetch({ status: 502, body: '<html>bad gateway</html>' })
    const result = await forwardPayload(payload, testConfig(), fetchImpl)
    expect(result.outcome).toBe('dropped(upstream-status)')
    expect(result.body).toBeNull()
  })
})
```

- [x] **Step 3: Run the test to verify it fails**

```bash
npx vitest run tests/forwarder.test.ts
```

Expected: FAIL — `Cannot find module '../src/forwarder.js'`.

- [x] **Step 4: Write minimal implementation** — `src/forwarder.ts`

```ts
import type { HandlerConfig } from './config.js'
import { SIGNATURE_HEADER, signBody } from './signature.js'

export type ForwardOutcome =
  | 'forwarded'
  | 'dropped(upstream-status)'
  | 'dropped(upstream-timeout)'
  | 'dropped(upstream-unreachable)'

/** OpenHands' EventResponse (Doc/plane-webhook-ingestion.md §3 step 9). */
export interface UpstreamResponseBody {
  received?: boolean
  matched?: number
  runs_created?: unknown[]
  conversations_continued?: unknown[]
}

export interface ForwardResult {
  outcome: ForwardOutcome
  status: number | null
  body: UpstreamResponseBody | null
  reason?: string
  bodyBytes: number
}

export interface UpstreamRequest {
  method: 'POST'
  headers: Record<string, string>
  body: Buffer
  signal: AbortSignal
}

export type FetchLike = (
  url: string,
  init: UpstreamRequest,
) => Promise<{ status: number; text: () => Promise<string> }>

export function buildOutbound(
  payload: unknown,
  config: HandlerConfig,
): { body: Buffer; headers: Record<string, string> } {
  // Serialize ONCE. The buffer signed here is the buffer sent, so the signature
  // always covers the transmitted bytes (Spec §12 "outbound integrity").
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  return {
    body,
    headers: {
      'content-type': 'application/json',
      'user-agent': config.userAgent,
      [SIGNATURE_HEADER]: signBody(body, config.openHandsSecret),
    },
  }
}

export async function forwardPayload(
  payload: unknown,
  config: HandlerConfig,
  fetchImpl: FetchLike,
): Promise<ForwardResult> {
  const { body, headers } = buildOutbound(payload, config)
  const attempt = await send(config, fetchImpl, headers, body)
  if (attempt.kind === 'error') {
    return { ...attempt.result, bodyBytes: body.length }
  }
  const parsed = await readJsonBody(attempt.response)
  if (attempt.response.status >= 200 && attempt.response.status < 300) {
    return {
      outcome: 'forwarded',
      status: attempt.response.status,
      body: parsed,
      bodyBytes: body.length,
    }
  }
  return {
    outcome: 'dropped(upstream-status)',
    status: attempt.response.status,
    body: parsed,
    reason: `upstream returned ${attempt.response.status}`,
    bodyBytes: body.length,
  }
}

type SendResult =
  | { kind: 'response'; response: { status: number; text: () => Promise<string> } }
  | { kind: 'error'; result: Omit<ForwardResult, 'bodyBytes'> }

async function send(
  config: HandlerConfig,
  fetchImpl: FetchLike,
  headers: Record<string, string>,
  body: Buffer,
): Promise<SendResult> {
  try {
    const response = await fetchImpl(config.openHandsUrl, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(config.forwardTimeoutMs),
    })
    return { kind: 'response', response }
  } catch (error: unknown) {
    const timedOut =
      error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
    return {
      kind: 'error',
      result: {
        outcome: timedOut ? 'dropped(upstream-timeout)' : 'dropped(upstream-unreachable)',
        status: null,
        body: null,
        reason: timedOut
          ? `forward timed out after ${config.forwardTimeoutMs}ms`
          : `forward failed: ${messageOf(error)}`,
      },
    }
  }
}

async function readJsonBody(response: {
  text: () => Promise<string>
}): Promise<UpstreamResponseBody | null> {
  try {
    const text = await response.text()
    if (text === '') return null
    return JSON.parse(text) as UpstreamResponseBody
  } catch {
    return null
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
```

- [x] **Step 5: Run the test to verify it passes**

```bash
npx vitest run tests/forwarder.test.ts
npx tsc -p tsconfig.json --noEmit
```

Expected: PASS — 11 tests; `tsc` exits 0 (this is the first point at which the whole project type-checks).

- [x] **Step 6: Commit**

```bash
git add src/forwarder.ts tests/forwarder.test.ts tests/helpers/fetchStub.ts
git commit -m "feat: forward re-encoded payloads signed over the transmitted bytes" -m "Plane: AUTOAGENT-2"
```

---

## Task 8: HTTP ingress (`src/app.ts`) — FR-001, FR-002, FR-003, FR-004, FR-011, FR-013, FR-016, AC-001, AC-004, AC-005, AC-015

**Files:**

- Create: `src/app.ts`, `tests/helpers/buildTestApp.ts`
- Test: `tests/app-ingress.test.ts`

- [x] **Step 1: Write the shared app test helper** — `tests/helpers/buildTestApp.ts`

```ts
import type { HandlerConfig } from '../../src/config.js'
import { buildApp, type AppHandles } from '../../src/app.js'
import type { Decision } from '../../src/decision.js'
import { captureLogger, type Captured } from './captureLogger.js'
import { stubFetch, type CapturedRequest, type StubOptions } from './fetchStub.js'
import { testConfig } from './testConfig.js'

export interface TestApp extends AppHandles {
  logger: Captured
  requests: CapturedRequest[]
  config: HandlerConfig
}

export function buildTestApp(
  options: {
    upstream?: StubOptions
    config?: Partial<HandlerConfig>
    decideFn?: (payload: Record<string, unknown>) => Decision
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
    ...(options.decideFn ? { decideFn: options.decideFn } : {}),
  })
  return { ...handles, logger, requests, config }
}
```

Note: `captureLogger` returns the real `Logger` from `src/logging.ts`, so every app assertion is made against the same code path the container uses.

- [x] **Step 2: Write the failing test** — `tests/app-ingress.test.ts`

```ts
import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

import { buildApp } from '../src/app.js'
import { signBody } from '../src/signature.js'
import { buildTestApp } from './helpers/buildTestApp.js'
import { captureLogger } from './helpers/captureLogger.js'
import { stubFetch } from './helpers/fetchStub.js'
import { TEST_PLANE_SECRET, TEST_UPSTREAM_URL, testConfig } from './helpers/testConfig.js'

async function fixture(name: string): Promise<Buffer> {
  return readFile(new URL(`../fixtures/${name}`, import.meta.url))
}

const JSON_HEADERS = { 'content-type': 'application/json' }

describe('AC-001: a valid delivery is forwarded', () => {
  it('returns 202, forwards once, and logs one forwarded line', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp({
      upstream: {
        status: 200,
        body: '{"received":true,"matched":1,"runs_created":["run-1"],"conversations_continued":[]}',
      },
    })
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(body, TEST_PLANE_SECRET) },
      body,
    })
    expect(response.statusCode).toBe(202)
    expect(app.requests).toHaveLength(1)
    expect(app.logger.deliveries).toHaveLength(1)
    expect(app.logger.deliveries[0]?.outcome).toBe('forwarded')
    expect(app.logger.warnLines).toHaveLength(0)
    await app.app.close()
  })

  it('accepts the sha256= prefixed signature form', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp()
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: {
        ...JSON_HEADERS,
        'x-plane-signature': `sha256=${signBody(body, TEST_PLANE_SECRET)}`,
      },
      body,
    })
    expect(response.statusCode).toBe(202)
    await app.app.close()
  })
})

describe('AC-004: unauthenticated deliveries are rejected', () => {
  it('401s and does not forward when the signature header is missing', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp()
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: JSON_HEADERS,
      body,
    })
    expect(response.statusCode).toBe(401)
    expect(app.requests).toHaveLength(0)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'rejected(auth)',
      reason: 'missing-signature',
    })
    await app.app.close()
  })

  it('401s when the body was tampered with after signing', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp()
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(body, TEST_PLANE_SECRET) },
      body: Buffer.from(
        body.toString('utf8').replace('workitem.updated', 'workitem.created'),
        'utf8',
      ),
    })
    expect(response.statusCode).toBe(401)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'rejected(auth)',
      reason: 'signature-mismatch',
    })
    await app.app.close()
  })

  it('401s when signed with the wrong secret', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp()
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(body, 'wrong-secret') },
      body,
    })
    expect(response.statusCode).toBe(401)
    await app.app.close()
  })
})

describe('AC-005: malformed and oversized requests are rejected before forwarding', () => {
  it('rejects an empty body with 400', async () => {
    const app = buildTestApp()
    const body = Buffer.alloc(0)
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(body, TEST_PLANE_SECRET) },
      body,
    })
    expect(response.statusCode).toBe(400)
    expect(app.logger.deliveries[0]).toMatchObject({ outcome: 'rejected(body)', reason: 'empty' })
    await app.app.close()
  })

  it('rejects non-JSON with 400', async () => {
    const app = buildTestApp()
    const body = Buffer.from('this is not json', 'utf8')
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(body, TEST_PLANE_SECRET) },
      body,
    })
    expect(response.statusCode).toBe(400)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'rejected(body)',
      reason: 'invalid-json',
    })
    await app.app.close()
  })

  it('rejects JSON that is not an object with 400', async () => {
    const app = buildTestApp()
    const body = Buffer.from('[1,2,3]', 'utf8')
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(body, TEST_PLANE_SECRET) },
      body,
    })
    expect(response.statusCode).toBe(400)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'rejected(body)',
      reason: 'not-an-object',
    })
    await app.app.close()
  })

  it('rejects a body over the cap with 413 before checking the signature', async () => {
    const app = buildTestApp({ config: { maxBodyBytes: 1024 } })
    const body = Buffer.from('x'.repeat(1025), 'utf8')
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: JSON_HEADERS,
      body,
    })
    expect(response.statusCode).toBe(413)
    expect(app.requests).toHaveLength(0)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'rejected(body)',
      reason: 'body-too-large',
    })
    await app.app.close()
  })

  it('a body of exactly the cap is not 413, and is then rejected by authentication', async () => {
    const app = buildTestApp({ config: { maxBodyBytes: 1024 } })
    const body = Buffer.from('x'.repeat(1024), 'utf8')
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: { 'content-type': 'application/json' },
      body,
    })
    expect(response.statusCode).toBe(401)
    await app.app.close()
  })

  it('rejects a non-JSON content type with 415', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp()
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: {
        'content-type': 'text/plain',
        'x-plane-signature': signBody(body, TEST_PLANE_SECRET),
      },
      body,
    })
    expect(response.statusCode).toBe(415)
    expect(app.requests).toHaveLength(0)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'rejected(body)',
      reason: 'unsupported-media-type',
    })
    await app.app.close()
  })

  it('404s an unknown path and 405s a GET on the webhook path', async () => {
    const app = buildTestApp()
    const missing = await app.app.inject({ method: 'POST', url: '/nope' })
    const wrongMethod = await app.app.inject({ method: 'GET', url: '/plane' })
    expect(missing.statusCode).toBe(404)
    expect(wrongMethod.statusCode).toBe(405)
    expect(app.requests).toHaveLength(0)
    expect(app.logger.lines.filter((line) => line.message === 'request-rejected')).toHaveLength(2)
    await app.app.close()
  })

  it('never forwards a rejected request (AC-015)', async () => {
    const app = buildTestApp()
    for (const body of [Buffer.alloc(0), Buffer.from('nope', 'utf8'), Buffer.from('[]', 'utf8')]) {
      await app.app.inject({
        method: 'POST',
        url: '/plane',
        headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(body, TEST_PLANE_SECRET) },
        body,
      })
    }
    expect(app.requests).toHaveLength(0)
    await app.app.close()
  })
})

describe('raw body capture', () => {
  it('verifies the exact bytes Plane sent and re-serializes on the way out', async () => {
    // Whitespace here is deliberate: it makes the inbound bytes differ from the
    // outbound ones, which is why the outbound signature must be computed over
    // the buffer that is actually transmitted (AC-014).
    const raw = Buffer.from(
      '{\n  "event": "workitem.created",\n  "event_id": "e1",\n  "data": { "id": "i1" }\n}\n',
      'utf8',
    )
    const captured = captureLogger()
    const { fetchImpl, requests } = stubFetch()
    const app = buildApp({ config: testConfig(), logger: captured.logger, fetchImpl })
    const response = await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(raw, TEST_PLANE_SECRET) },
      body: raw,
    })
    expect(response.statusCode).toBe(202)
    const sent = requests[0]
    if (!sent) throw new Error('nothing was forwarded')
    expect(sent.body.toString('utf8')).not.toBe(raw.toString('utf8'))
    expect(JSON.parse(sent.body.toString('utf8'))).toEqual(JSON.parse(raw.toString('utf8')))
    await app.app.close()
  })
})

it('the outbound URL is the configured one', async () => {
  const body = await fixture('plane-v2-delivery.json')
  const app = buildTestApp()
  await app.app.inject({
    method: 'POST',
    url: '/plane',
    headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(body, TEST_PLANE_SECRET) },
    body,
  })
  expect(app.requests[0]?.url).toBe(TEST_UPSTREAM_URL)
  await app.app.close()
})
```

- [x] **Step 3: Run the test to verify it fails**

```bash
npx vitest run tests/app-ingress.test.ts
```

Expected: FAIL — `Cannot find module '../src/app.js'`.

- [x] **Step 4: Write minimal implementation** — `src/app.ts`

```ts
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify'

import type { HandlerConfig } from './config.js'
import { decide, type Decision } from './decision.js'
import { FailureTracker } from './failure-tracker.js'
import { forwardPayload, type FetchLike, type ForwardResult } from './forwarder.js'
import type { Logger, UpstreamSummary } from './logging.js'
import { deliveryIds, eventIdProblem, parsePayload } from './payload.js'
import { verifyPlaneSignature } from './signature.js'

export interface AppDeps {
  config: HandlerConfig
  logger: Logger
  fetchImpl: FetchLike
  tracker?: FailureTracker
  decideFn?: (payload: Record<string, unknown>) => Decision
  now?: () => Date
}

export interface AppHandles {
  app: FastifyInstance
  tracker: FailureTracker
}

interface DeliveryBase {
  plane_delivery_id: string | null
  event: string | null
  event_id: string | null
  delivery_id: string | null
  work_item_id: string | null
  project_id: string | null
  received_at: string
}

export function buildApp(deps: AppDeps): AppHandles {
  const tracker = deps.tracker ?? new FailureTracker(deps.config.failureThreshold)
  const decideFn = deps.decideFn ?? decide
  const now = deps.now ?? (() => new Date())
  const app = Fastify({ logger: false, bodyLimit: deps.config.maxBodyBytes })

  // The built-in JSON parser would re-serialize the payload, so the signature
  // would no longer cover the transmitted bytes. Capture raw bytes instead.
  app.removeContentTypeParser('application/json')
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, body)
  })

  app.get(deps.config.healthPath, async (_request, reply) => {
    return reply.code(200).send(tracker.snapshot())
  })

  app.route({
    method: ['GET', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    url: deps.config.webhookPath,
    handler: async (request, reply) =>
      rejectRequest(deps, request, reply, 405, 'method-not-allowed'),
  })

  app.post(deps.config.webhookPath, async (request, reply) =>
    handleDelivery(deps, tracker, decideFn, now, request, reply),
  )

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
    deps.logger.error('unhandled-error', {
      message: error.message,
      plane_delivery_id: header(request, 'x-plane-delivery'),
    })
    return reply.code(500).send({ error: 'internal' })
  })

  return { app, tracker }
}

async function handleDelivery(
  deps: AppDeps,
  tracker: FailureTracker,
  decideFn: (payload: Record<string, unknown>) => Decision,
  now: () => Date,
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
  if (!verifyPlaneSignature(raw, signature, deps.config.planeSecret)) {
    return rejectAuth(deps, base, reply, startedAt, 'signature-mismatch')
  }
  const parsed = parsePayload(raw)
  if (!parsed.ok) {
    return rejectBody(deps, base, reply, startedAt, 400, parsed.reason)
  }
  return acceptAndForward(deps, tracker, decideFn, now, base, parsed.payload, reply, startedAt)
}

async function acceptAndForward(
  deps: AppDeps,
  tracker: FailureTracker,
  decideFn: (payload: Record<string, unknown>) => Decision,
  now: () => Date,
  base: DeliveryBase,
  payload: Record<string, unknown>,
  reply: FastifyReply,
  startedAt: Date,
) {
  const record = { ...base, ...deliveryIds(payload) }
  const warnings = payloadWarnings(deps, record, payload)

  const decision = decideFn(payload)
  if (!decision.allow) {
    deps.logger.delivery({
      ...record,
      outcome: 'dropped(rule)',
      reason: decision.reason ?? 'rule-denied',
      warnings,
      duration_ms: elapsed(now, startedAt),
    })
    return reply.code(202).send({ accepted: true })
  }

  const result = await forwardPayload(payload, deps.config, deps.fetchImpl)
  if (result.outcome === 'forwarded') tracker.recordSuccess(result.status)
  else tracker.recordFailure(result.status)

  deps.logger.delivery({
    ...record,
    outcome: result.outcome,
    reason: result.reason,
    warnings: warnings.length > 0 ? warnings : undefined,
    upstream_status: result.status,
    upstream: summarize(result),
    duration_ms: elapsed(now, startedAt),
  })
  return reply.code(202).send({ accepted: true })
}

function payloadWarnings(
  deps: AppDeps,
  record: DeliveryBase,
  payload: Record<string, unknown>,
): string[] {
  const problem = eventIdProblem(payload)
  if (problem === null) return []
  deps.logger.warn('payload-warning', {
    reason: problem,
    plane_delivery_id: record.plane_delivery_id,
  })
  return [problem]
}

function rejectAuth(
  deps: AppDeps,
  base: DeliveryBase,
  reply: FastifyReply,
  startedAt: Date,
  reason: string,
) {
  deps.logger.delivery({ ...base, outcome: 'rejected(auth)', reason, duration_ms: 0 })
  return reply.code(401).send({ error: reason })
}

function rejectBody(
  deps: AppDeps,
  base: DeliveryBase,
  reply: FastifyReply,
  startedAt: Date,
  code: number,
  reason: string,
) {
  deps.logger.delivery({ ...base, outcome: 'rejected(body)', reason, duration_ms: 0 })
  void startedAt
  return reply.code(code).send({ error: reason })
}

function rejectRequest(
  deps: AppDeps,
  request: FastifyRequest,
  reply: FastifyReply,
  code: number,
  reason: string,
) {
  deps.logger.warn('request-rejected', {
    reason,
    method: request.method,
    path: request.url,
    plane_delivery_id: header(request, 'x-plane-delivery'),
  })
  return reply.code(code).send({ error: reason })
}

function baseOf(request: FastifyRequest, startedAt: Date): DeliveryBase {
  return {
    plane_delivery_id: header(request, 'x-plane-delivery'),
    event: header(request, 'x-plane-event'),
    event_id: null,
    delivery_id: null,
    work_item_id: null,
    project_id: null,
    received_at: startedAt.toISOString(),
  }
}

function summarize(result: ForwardResult): UpstreamSummary | undefined {
  if (result.body === null) return undefined
  return {
    received: result.body.received,
    matched: typeof result.body.matched === 'number' ? result.body.matched : null,
    runs_created: Array.isArray(result.body.runs_created)
      ? result.body.runs_created.length
      : undefined,
    conversations_continued: Array.isArray(result.body.conversations_continued)
      ? result.body.conversations_continued.length
      : undefined,
  }
}

function rawBody(request: FastifyRequest): Buffer {
  const body = request.body
  if (Buffer.isBuffer(body)) return body
  if (typeof body === 'string') return Buffer.from(body, 'utf8')
  return Buffer.alloc(0)
}

function header(request: FastifyRequest, name: string): string | null {
  const value = request.headers[name]
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value[0] ?? null
  return null
}

function isJsonContentType(contentType: string | null): boolean {
  if (contentType === null) return false
  return contentType.split(';')[0]?.trim().toLowerCase() === 'application/json'
}

function elapsed(now: () => Date, startedAt: Date): number {
  return now().getTime() - startedAt.getTime()
}
```

- [x] **Step 5: Run the test to verify it passes**

```bash
npx vitest run tests/app-ingress.test.ts
npx tsc -p tsconfig.json --noEmit
```

Expected: PASS — 15 tests; `tsc` exits 0.

- [x] **Step 6: Commit**

```bash
git add src/app.ts tests/app-ingress.test.ts tests/helpers/buildTestApp.ts
git commit -m "feat: reject unauthenticated and malformed deliveries before forwarding" -m "Plane: AUTOAGENT-2"
```

---

## Task 9: Forward outcomes, health endpoint, and the decision seam — FR-008, FR-009, FR-010, FR-014, FR-016, AC-002, AC-003, AC-006, AC-007, AC-008, AC-009, AC-013

**Files:**

- Test: `tests/app-outcomes.test.ts`

- [x] **Step 1: Write the failing test** — `tests/app-outcomes.test.ts`

```ts
import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

import { signBody } from '../src/signature.js'
import { buildTestApp } from './helpers/buildTestApp.js'
import { TEST_PLANE_SECRET, testConfig } from './helpers/testConfig.js'

async function fixture(name: string): Promise<Buffer> {
  return readFile(new URL(`../fixtures/${name}`, import.meta.url))
}

const JSON_HEADERS = { 'content-type': 'application/json' }

async function postDelivery(app: ReturnType<typeof buildTestApp>, body: Buffer) {
  return app.app.inject({
    method: 'POST',
    url: '/plane',
    headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(body, TEST_PLANE_SECRET) },
    body,
  })
}

describe('AC-002: a forwarded delivery reports what OpenHands answered', () => {
  it('logs the upstream status and the EventResponse summary', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp({
      upstream: {
        status: 200,
        body: '{"received":true,"matched":1,"runs_created":["run-1"],"conversations_continued":[]}',
      },
    })
    const response = await postDelivery(app, body)
    expect(response.statusCode).toBe(202)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'forwarded',
      upstream_status: 200,
      upstream: { received: true, matched: 1, runs_created: 1, conversations_continued: 0 },
    })
    await app.app.close()
  })

  it('carries the identity fields from the payload', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp()
    await postDelivery(app, body)
    expect(app.logger.deliveries[0]).toMatchObject({
      plane_delivery_id: 'delivery-1',
      event: 'workitem.updated',
      event_id: 'a9e9befa-dfa7-45af-b786-6156c30dad14',
      delivery_id: '033bae2a-52b5-47c0-804c-9c84df926d26',
      work_item_id: '709afc6a-4b8a-4b66-9c74-0c05a62ae19c',
      project_id: '36563f2b-b8d0-40dd-9511-ad776f387342',
    })
    await app.app.close()
  })
})

describe('AC-006: an unreachable OpenHands still acks Plane', () => {
  it('returns 202 within the forward timeout and logs dropped(upstream-timeout)', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp({
      config: { forwardTimeoutMs: 20 },
      upstream: { delayMs: 5000 },
    })
    const startedAt = Date.now()
    const response = await postDelivery(app, body)
    const tookMs = Date.now() - startedAt
    expect(response.statusCode).toBe(202)
    expect(tookMs).toBeLessThan(1500)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'dropped(upstream-timeout)',
      upstream_status: null,
    })
    await app.app.close()
  })

  it('logs dropped(upstream-unreachable) for a connection failure', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp({ upstream: { error: new TypeError('fetch failed') } })
    const response = await postDelivery(app, body)
    expect(response.statusCode).toBe(202)
    expect(app.logger.deliveries[0]?.outcome).toBe('dropped(upstream-unreachable)')
    await app.app.close()
  })
})

describe('AC-007: matched = 0 is a normal delivery', () => {
  it('logs forwarded at info level with no error line', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp({
      upstream: {
        status: 200,
        body: '{"received":true,"matched":0,"runs_created":[],"conversations_continued":[]}',
      },
    })
    const response = await postDelivery(app, body)
    expect(response.statusCode).toBe(202)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'forwarded',
      upstream: { matched: 0, runs_created: 0 },
    })
    expect(app.logger.lines.filter((line) => line.level === 'error')).toHaveLength(0)
    expect(app.logger.warnLines).toHaveLength(0)
    await app.app.close()
  })
})

describe('AC-008: an upstream failure is visible without killing the ack', () => {
  it('returns 202, logs dropped(upstream-status) with the status, and counts the failure', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp({ upstream: { status: 401, body: '{"detail":"Invalid signature"}' } })
    const response = await postDelivery(app, body)
    expect(response.statusCode).toBe(202)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'dropped(upstream-status)',
      upstream_status: 401,
      reason: 'upstream returned 401',
    })
    expect(app.tracker.snapshot()).toEqual({
      status: 'ok',
      consecutive_forward_failures: 1,
      last_upstream_status: 401,
    })
    await app.app.close()
  })
})

describe('AC-009: the health endpoint degrades', () => {
  it('reports degraded after the threshold and ok after a success', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp({ config: { failureThreshold: 2 }, upstream: { status: 500 } })
    await postDelivery(app, body)
    let health = await app.app.inject({ method: 'GET', url: '/healthz' })
    expect(health.statusCode).toBe(200)
    expect(health.json()).toEqual({
      status: 'ok',
      consecutive_forward_failures: 1,
      last_upstream_status: 500,
    })

    await postDelivery(app, body)
    health = await app.app.inject({ method: 'GET', url: '/healthz' })
    expect(health.statusCode).toBe(200)
    expect(health.json()).toEqual({
      status: 'degraded',
      consecutive_forward_failures: 2,
      last_upstream_status: 500,
    })

    const okApp = buildTestApp({ config: { failureThreshold: 2 }, upstream: { status: 200 } })
    await postDelivery(okApp, body)
    const recovered = await okApp.app.inject({ method: 'GET', url: '/healthz' })
    expect(recovered.json()).toEqual({
      status: 'ok',
      consecutive_forward_failures: 0,
      last_upstream_status: 200,
    })
    await app.app.close()
    await okApp.app.close()
  })
})

describe('AC-013: a payload with no usable event_id is flagged, not blocked', () => {
  it('warns, forwards, and records the upstream 400 for the Shape B fixture', async () => {
    const body = await fixture('plane-shape-b.json')
    const app = buildTestApp({
      upstream: { status: 400, body: '{"detail":"Invalid body delivery ID"}' },
    })
    const response = await postDelivery(app, body)
    expect(response.statusCode).toBe(202)
    expect(app.requests).toHaveLength(1)
    expect(app.logger.lines.filter((line) => line.message === 'payload-warning')).toEqual([
      {
        level: 'warn',
        message: 'payload-warning',
        reason: 'event_id-missing',
        plane_delivery_id: null,
      },
    ])
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'dropped(upstream-status)',
      upstream_status: 400,
      warnings: ['event_id-missing'],
    })
    expect(app.tracker.snapshot().consecutive_forward_failures).toBe(1)
    await app.app.close()
  })

  it('flags empty, non-string, and over-long event_id values', async () => {
    const cases: [string, string][] = [
      ['event_id-empty', '{"event":"workitem.updated","event_id":""}'],
      ['event_id-not-a-string', '{"event":"workitem.updated","event_id":42}'],
      ['event_id-too-long', `{"event":"workitem.updated","event_id":"${'x'.repeat(256)}"}`],
    ]
    for (const [reason, json] of cases) {
      const app = buildTestApp({ upstream: { status: 400 } })
      const body = Buffer.from(json, 'utf8')
      const response = await postDelivery(app, body)
      expect(response.statusCode).toBe(202)
      expect(app.logger.deliveries[0]?.warnings).toEqual([reason])
      await app.app.close()
    }
  })
})

describe('FR-014: the decision seam', () => {
  it('a denying rule drops the delivery, acks Plane, and forwards nothing', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp({ decideFn: () => ({ allow: false, reason: 'label-mismatch' }) })
    const response = await postDelivery(app, body)
    expect(response.statusCode).toBe(202)
    expect(app.requests).toHaveLength(0)
    expect(app.logger.deliveries[0]).toMatchObject({
      outcome: 'dropped(rule)',
      reason: 'label-mismatch',
    })
    await app.app.close()
  })

  it('the default rule allows every delivery through', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const app = buildTestApp()
    await postDelivery(app, body)
    expect(app.requests).toHaveLength(1)
    await app.app.close()
  })
})

describe('AC-012: a restart loses nothing but the counter', () => {
  it('a fresh app starts at zero failures', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const first = buildTestApp({ upstream: { status: 500 } })
    await postDelivery(first, body)
    await first.app.close()

    const second = buildTestApp()
    const health = await second.app.inject({ method: 'GET', url: '/healthz' })
    expect(health.json()).toEqual({
      status: 'ok',
      consecutive_forward_failures: 0,
      last_upstream_status: null,
    })
    await second.app.close()
  })
})

describe('config overrides', () => {
  it('honours a custom webhook and health path', async () => {
    const body = await fixture('plane-v2-delivery.json')
    const config = testConfig({ webhookPath: '/hooks/plane', healthPath: '/status' })
    const app = buildTestApp({ config })
    const response = await app.app.inject({
      method: 'POST',
      url: '/hooks/plane',
      headers: { ...JSON_HEADERS, 'x-plane-signature': signBody(body, TEST_PLANE_SECRET) },
      body,
    })
    const health = await app.app.inject({ method: 'GET', url: '/status' })
    expect(response.statusCode).toBe(202)
    expect(health.statusCode).toBe(200)
    await app.app.close()
  })
})
```

- [x] **Step 2: Run the test to verify it fails**

```bash
npx vitest run tests/app-outcomes.test.ts
```

Expected: FAIL on the assertions that `src/app.ts` does not yet satisfy (health payload shape, `warnings`, `dropped(rule)`). If Task 8 was implemented completely, some of these already pass — that is fine; the ones that fail drive the remaining behaviour. Fix only what fails.

- [x] **Step 3: Implement whatever the failing assertions require** (adjust `src/app.ts` / `src/failure-tracker.ts` only — no new modules).

- [x] **Step 4: Run the test to verify it passes**

```bash
npx vitest run tests/app-outcomes.test.ts
```

Expected: PASS — 13 tests.

- [x] **Step 5: Commit**

```bash
git add src tests/app-outcomes.test.ts
git commit -m "feat: expose forward failures through the health endpoint" -m "Plane: AUTOAGENT-2"
```

---

## Task 10: Fixture end-to-end proof and streaming size cap — AC-003, AC-014, AC-017, AC-018, AC-005b

**Files:**

- Test: `tests/e2e-fixture.test.ts`, `tests/app-streaming.test.ts`

- [x] **Step 1: Write the failing test** — `tests/e2e-fixture.test.ts`

```ts
import { createHmac } from 'node:crypto'
import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

import { signBody } from '../src/signature.js'
import { buildTestApp } from './helpers/buildTestApp.js'
import {
  TEST_OPENHANDS_SECRET,
  TEST_PLANE_SECRET,
  TEST_UPSTREAM_URL,
} from './helpers/testConfig.js'

const fixtureBytes = await readFile(new URL('../fixtures/plane-v2-delivery.json', import.meta.url))
const fixturePayload = JSON.parse(fixtureBytes.toString('utf8')) as Record<string, unknown>

async function deliver() {
  const app = buildTestApp({
    upstream: {
      status: 200,
      body: '{"received":true,"matched":1,"runs_created":["run-1"],"conversations_continued":["conv-1"]}',
    },
  })
  const response = await app.app.inject({
    method: 'POST',
    url: '/plane',
    headers: {
      'content-type': 'application/json',
      'x-plane-signature': signBody(fixtureBytes, TEST_PLANE_SECRET),
      'x-plane-delivery': 'delivery-1',
      'x-plane-event': 'workitem.updated',
    },
    body: fixtureBytes,
  })
  const sent = app.requests[0]
  if (!sent) throw new Error('nothing was forwarded')
  return { app, response, sent }
}

describe('AC-003: the payload arrives at OpenHands unchanged', () => {
  it('the forwarded body is semantically equal to the fixture', async () => {
    const { app, sent } = await deliver()
    expect(JSON.parse(sent.body.toString('utf8'))).toEqual(fixturePayload)
    await app.app.close()
  })

  it('the identity fields Plane and OpenHands key on are still present', async () => {
    const { app, sent } = await deliver()
    const forwarded = JSON.parse(sent.body.toString('utf8')) as Record<string, unknown>
    expect(forwarded.event).toBe('workitem.updated')
    expect(forwarded.event_id).toBe('a9e9befa-dfa7-45af-b786-6156c30dad14')
    expect(forwarded.delivery_id).toBe('033bae2a-52b5-47c0-804c-9c84df926d26')
    expect(forwarded.version).toBe('v2')
    const data = forwarded.data as Record<string, unknown>
    expect(data.id).toBe('709afc6a-4b8a-4b66-9c74-0c05a62ae19c')
    expect(data.project_id).toBe('36563f2b-b8d0-40dd-9511-ad776f387342')
    expect(data.label_ids).toEqual(['da2906b4-2183-48eb-b0d3-d445673f9940'])
    await app.app.close()
  })

  it('nested objects and arrays survive the decode/re-encode round trip', async () => {
    const { app, sent } = await deliver()
    const forwarded = JSON.parse(sent.body.toString('utf8')) as Record<string, unknown>
    expect(forwarded.previous_attributes).toEqual({
      state_id: 'a744efc0-fc73-446d-bee0-dca96fb3f922',
    })
    expect((forwarded.data as Record<string, unknown>).assignee_ids).toEqual([
      '5718884f-b306-4c73-9799-9b4732abdeb7',
    ])
    expect((forwarded.data as Record<string, unknown>).parent_id).toBeNull()
    expect(Object.keys(forwarded).sort()).toEqual(Object.keys(fixturePayload).sort())
    await app.app.close()
  })
})

describe('AC-014: the outbound signature covers the transmitted bytes', () => {
  it('recomputing HMAC-SHA256 over the captured body matches the header', async () => {
    const { app, sent } = await deliver()
    const recomputed = createHmac('sha256', TEST_OPENHANDS_SECRET).update(sent.body).digest('hex')
    expect(sent.headers['x-plane-signature']).toBe(recomputed)
    expect(sent.headers['x-plane-signature']).toHaveLength(64)
    await app.app.close()
  })

  it('signs with the OpenHands secret, not the Plane secret it just verified', async () => {
    const { app, sent } = await deliver()
    const withPlaneSecret = createHmac('sha256', TEST_PLANE_SECRET).update(sent.body).digest('hex')
    expect(sent.headers['x-plane-signature']).not.toBe(withPlaneSecret)
    expect(sent.url).toBe(TEST_UPSTREAM_URL)
    await app.app.close()
  })
})

describe('AC-017: the outbound header set', () => {
  it('sends content-type, the signature header, and a static user agent, and nothing Plane-scoped', async () => {
    const { app, sent } = await deliver()
    expect(Object.keys(sent.headers).sort()).toEqual([
      'content-type',
      'user-agent',
      'x-plane-signature',
    ])
    expect(sent.headers['content-type']).toBe('application/json')
    expect(sent.headers['user-agent']).toBe('plane-webhook-handler-test')
    expect(sent.headers).not.toHaveProperty('x-plane-delivery')
    expect(sent.headers).not.toHaveProperty('x-plane-event')
    await app.app.close()
  })
})

describe('AC-018: one log line per delivery carries every FR-009 field', () => {
  it('names every required field', async () => {
    const { app, response } = await deliver()
    expect(response.statusCode).toBe(202)
    expect(app.logger.deliveries).toHaveLength(1)
    const line = app.logger.lines.find((entry) => entry.message === 'delivery')
    if (!line) throw new Error('no delivery line')
    expect(Object.keys(line).sort()).toEqual(
      [
        'duration_ms',
        'event',
        'event_id',
        'delivery_id',
        'level',
        'message',
        'outcome',
        'plane_delivery_id',
        'project_id',
        'received_at',
        'upstream',
        'upstream_status',
        'work_item_id',
      ].sort(),
    )
    expect(line.level).toBe('info')
    await app.app.close()
  })

  it('does not log the payload body by default', async () => {
    const { app } = await deliver()
    expect(JSON.stringify(app.logger.lines)).not.toContain('connection test')
    await app.app.close()
  })

  it('logs the body when LOG_BODIES is opted in', async () => {
    const app = buildTestApp({ logBodies: true })
    await app.app.inject({
      method: 'POST',
      url: '/plane',
      headers: {
        'content-type': 'application/json',
        'x-plane-signature': signBody(fixtureBytes, TEST_PLANE_SECRET),
      },
      body: fixtureBytes,
    })
    expect(JSON.stringify(app.logger.lines)).toContain('connection test')
    await app.app.close()
  })
})
```

- [x] **Step 2: Write the failing streaming test** — `tests/app-streaming.test.ts`

This is AC-005b. `app.inject()` buffers the whole body, so it cannot prove the handler stops reading mid-stream — the test talks to a real listening socket with a chunked body and records how many bytes were written by the time the `413` arrives.

```ts
import net from 'node:net'

import { describe, expect, it } from 'vitest'

import { buildApp } from '../src/app.js'
import { captureLogger } from './helpers/captureLogger.js'
import { stubFetch } from './helpers/fetchStub.js'
import { testConfig } from './helpers/testConfig.js'

const CHUNK_BYTES = 65536
const MAX_CHUNKS = 8

interface EarlyReject {
  statusCode: number
  bytesWritten: number
}

function probeEarlyReject(port: number, path: string): Promise<EarlyReject> {
  return new Promise((resolve, reject) => {
    let bytesWritten = 0
    let settled = false
    const socket = net.connect(port, '127.0.0.1')

    socket.on('error', (error: Error) => {
      if (!settled) {
        settled = true
        socket.destroy()
        reject(error)
      }
    })
    socket.on('data', (data: Buffer) => {
      if (settled) return
      settled = true
      const statusLine = data.toString('latin1').split('\r\n')[0] ?? ''
      const statusCode = Number.parseInt(statusLine.split(' ')[1] ?? '0', 10)
      socket.destroy()
      resolve({ statusCode, bytesWritten })
    })

    socket.on('connect', () => {
      const headers = Buffer.from(
        `POST ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\ncontent-type: application/json\r\ntransfer-encoding: chunked\r\n\r\n`,
        'latin1',
      )
      bytesWritten += headers.length
      const frame = Buffer.concat([
        Buffer.from(`${CHUNK_BYTES.toString(16)}\r\n`, 'latin1'),
        Buffer.alloc(CHUNK_BYTES, 0x78),
        Buffer.from('\r\n', 'latin1'),
      ])
      const pump = (remaining: number): void => {
        if (settled || remaining <= 0) return
        bytesWritten += frame.length
        if (socket.write(frame)) pump(remaining - 1)
        else socket.once('drain', () => pump(remaining - 1))
      }
      socket.cork()
      socket.write(headers)
      pump(MAX_CHUNKS)
      socket.uncork()
    })
  })
}

describe('AC-005b: an oversized chunked body is refused without reading the whole stream', () => {
  it('answers 413 after only a small fraction of the body was accepted', async () => {
    const config = testConfig({ maxBodyBytes: 1024 })
    const logger = captureLogger()
    const { fetchImpl, requests } = stubFetch()
    const { app } = buildApp({ config, logger: logger.logger, fetchImpl })
    await app.listen({ port: 0, host: '127.0.0.1' })
    const address = app.server.address()
    if (address === null || typeof address === 'string') throw new Error('expected a TCP port')

    const result = await probeEarlyReject(address.port, config.webhookPath)
    await app.close()

    expect(result.statusCode).toBe(413)
    expect(result.bytesWritten).toBeLessThanOrEqual(2 * CHUNK_BYTES + 512)
    expect(requests).toHaveLength(0)
    expect(logger.deliveries[0]).toMatchObject({
      outcome: 'rejected(body)',
      reason: 'body-too-large',
    })
  })
})
```

- [x] **Step 3: Run the tests to verify they fail or pass against the current code**

```bash
npx vitest run tests/e2e-fixture.test.ts tests/app-streaming.test.ts
```

Expected: the fixture test passes if Tasks 7–9 are complete. The streaming test may need one adjustment in `src/app.ts`: Fastify enforces `bodyLimit` while collecting the raw body, which is what produces the early `413`. If `result.bytesWritten` exceeds the bound, the handler is draining the whole body — confirm `bodyLimit: config.maxBodyBytes` is set on the `Fastify({ ... })` call and that no parser sets a larger `limit`.

- [x] **Step 4: Commit**

```bash
git add tests/e2e-fixture.test.ts tests/app-streaming.test.ts src/app.ts
git commit -m "test: prove payload fidelity, signature integrity, and the size cap" -m "Plane: AUTOAGENT-2"
```

---

## Task 11: Process entrypoint (`src/server.ts`) — FR-012, AC-011, §15 startup line

**Files:**

- Create: `src/server.ts`

- [x] **Step 1: Write the implementation** — `src/server.ts`

This file is excluded from coverage (`vitest.config.ts`) and is verified by the container smoke test in Task 12 plus the local run in Step 2. Keep it free of logic: every decision lives in modules that already have tests.

```ts
import { buildApp } from './app.js'
import { describeConfig, loadConfig } from './config.js'
import { createLogger } from './logging.js'

function main(): void {
  const config = loadConfig(process.env)
  const logger = createLogger(
    (line) => {
      process.stdout.write(`${line}\n`)
    },
    { logLevel: config.logLevel, logBodies: config.logBodies },
  )
  logger.startup(describeConfig(config))

  const { app } = buildApp({
    config,
    logger,
    fetchImpl: (url, init) => globalThis.fetch(url, init),
  })

  app
    .listen({ port: config.port, host: config.host })
    .then(() => {
      logger.info('listening', { port: config.port, host: config.host })
    })
    .catch((error: unknown) => {
      logger.error('listen-failed', {
        message: error instanceof Error ? error.message : String(error),
      })
      process.exitCode = 1
    })
}

try {
  main()
} catch (error: unknown) {
  // Config errors happen before the logger exists, so they go to stderr: the
  // container exits non-zero and the message is visible in `docker compose logs`.
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
}
```

- [x] **Step 2: Verify AC-011 and the startup line locally**

```bash
npm run build
PORT=8080 OPENHANDS_URL=http://127.0.0.1:9/api/v1/events/org/plane-selfhosted \
  PLANE_WEBHOOK_SECRET=plane-secret OPENHANDS_WEBHOOK_SECRET=oh-secret \
  node dist/server.js
```

Expected: one JSON line containing `"message":"startup"` with `"secrets":{"planeWebhookSecret":true,"openHandsWebhookSecret":true}` and no secret values, then `"message":"listening"`. Then:

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/healthz
```

Expected: `200`.

- [x] **Step 3: Verify a missing setting stops startup**

```bash
OPENHANDS_URL=http://127.0.0.1:9/x OPENHANDS_WEBHOOK_SECRET=oh-secret node dist/server.js; echo "exit=$?"
```

Expected: stderr prints `Missing required setting: PLANE_WEBHOOK_SECRET` and the shell reports `exit=1`. Repeat with `PLANE_WEBHOOK_SECRET=plane-secret OPENHANDS_WEBHOOK_SECRET=oh-secret` and no `OPENHANDS_URL`: stderr prints `Missing required setting: OPENHANDS_URL` and `exit=1`.

- [x] **Step 4: Commit**

```bash
git add src/server.ts
git commit -m "feat: start the handler from environment configuration" -m "Plane: AUTOAGENT-2"
```

---

## Task 12: Container and compose deployment — FR-012, AC-010, AC-016, §16

**Files:**

- Create: `Dockerfile`, `.dockerignore`, `compose/plane-webhook-handler.yml`

- [x] **Step 1: Write `Dockerfile`**

```dockerfile
# syntax=docker/dockerfile:1

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.status===200?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.js"]
```

- [x] **Step 2: Write `.dockerignore`**

```
node_modules
dist
coverage
.env
.env.*
!.env.example
git
.git
Doc
tests
*.md
```

- [x] **Step 3: Write `compose/plane-webhook-handler.yml`**

```yaml
# Standalone compose file for the Plane webhook handler.
# Plane and OpenHands are NOT defined here — the handler joins Plane's network.
# Verify the network name with `docker network ls` before the first up.
services:
  plane-webhook-handler:
    build:
      context: ..
      dockerfile: Dockerfile
    restart: unless-stopped
    read_only: true
    tmpfs:
      - /tmp:size=16m
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    environment:
      PORT: '8080'
      HOST: '0.0.0.0'
      WEBHOOK_PATH: '/plane'
      HEALTH_PATH: '/healthz'
      OPENHANDS_URL: ${OPENHANDS_URL:?set OPENHANDS_URL in compose/.env}
      PLANE_WEBHOOK_SECRET: ${PLANE_WEBHOOK_SECRET:?set PLANE_WEBHOOK_SECRET in compose/.env}
      OPENHANDS_WEBHOOK_SECRET: ${OPENHANDS_WEBHOOK_SECRET:?set OPENHANDS_WEBHOOK_SECRET in compose/.env}
      FORWARD_TIMEOUT_MS: '5000'
      MAX_BODY_BYTES: '1048576'
      FAILURE_THRESHOLD: '3'
      LOG_LEVEL: 'info'
      LOG_BODIES: 'false'
    networks:
      - plane
    # Deliberately no `ports:` — the handler must not be reachable from outside
    # the host (Spec §12). Plane and OpenHands reach it by container DNS.

networks:
  plane:
    name: plane_default
    external: true
```

Create `compose/.env` from `compose/.env.example` (add `compose/.env.example` with the three required variables and no values) and keep `compose/.env` out of git — `.gitignore` from Task 0 already ignores `.env`.

- [x] **Step 4: Build and start**

```bash
docker network ls | grep -i plane
docker compose -f compose/plane-webhook-handler.yml --env-file compose/.env up --build -d
```

If the Plane network is not named `plane_default`, edit the `networks.plane.name` value — do not create a new network.

- [x] **Step 5: Verify AC-010 (container is up, reachable inside the network, not published)**

```bash
docker inspect --format='{{.State.Health.Status}}' $(docker compose -f compose/plane-webhook-handler.yml ps -q)
docker compose -f compose/plane-webhook-handler.yml port plane-webhook-handler 8080/tcp   # expect no output
docker run --rm --network plane_default curlimages/curl:8.10.1 -s -o /dev/null -w '%{http_code}\n' \
  http://plane-webhook-handler:8080/healthz
```

Expected: `healthy`, no port mapping, `200`.

- [x] **Step 6: Verify AC-016 (read-only rootfs proves nothing is persisted)**

```bash
docker exec $(docker compose -f compose/plane-webhook-handler.yml ps -q) sh -c 'touch /app/persist-test 2>&1; ls /app'
```

Expected: `Read-only file system` error; `/app` still contains only `dist`, `node_modules`, `package.json`.

- [x] **Step 7: Verify the startup line and a real delivery in the container logs**

```bash
docker compose -f compose/plane-webhook-handler.yml logs --tail=20
```

Expected: the `startup` line with `"secrets":{"planeWebhookSecret":true,"openHandsWebhookSecret":true}` and no secret values. Then send one delivery from inside the network with a real signature:

```bash
docker exec $(docker compose -f compose/plane-webhook-handler.yml ps -q) node -e "
const {createHmac}=require('crypto');const http=require('http');
const body=JSON.stringify({event:'workitem.updated',event_id:'smoke-1',data:{id:'smoke-issue',project_id:'smoke-project'}});
const sig=createHmac('sha256',process.env.PLANE_WEBHOOK_SECRET).update(body).digest('hex');
const req=http.request({host:'127.0.0.1',port:8080,path:'/plane',method:'POST',headers:{'content-type':'application/json','x-plane-signature':sig}},res=>{console.log('status',res.statusCode);process.exit(0)});
req.on('error',e=>{console.error(e.message);process.exit(1)});req.end(body);"
docker compose -f compose/plane-webhook-handler.yml logs --tail=5
```

Expected: `status 202` and one `delivery` log line whose outcome is `forwarded` or `dropped(upstream-*)` depending on whether the configured OpenHands URL accepts the smoke payload. Either outcome proves the path works end to end; record which one you saw.

- [x] **Step 8: Commit**

```bash
git add Dockerfile .dockerignore compose
git commit -m "feat: run the handler as a read-only container on Plane's network" -m "Plane: AUTOAGENT-2"
```

---

## Task 13: Quality gates, documentation, QA review, PR

**Files:**

- Modify: `Doc/plane-webhook-ingestion.md` (note that a handler now sits between Plane and OpenHands)

- [x] **Step 1: Run every gate**

```bash
npm run lint
npm run format
npm run format:check
npm run coverage
npm run audit:high
```

Expected: lint and format clean across the whole project; coverage ≥ 85% for lines, functions, branches, and statements; no high-severity vulnerabilities. If coverage is short, add tests for uncovered branches — do not lower the thresholds.

- [x] **Step 2: Record the resolved dependency versions**

```bash
node -e "const p=require('./package.json');console.log(JSON.stringify({deps:p.dependencies,engines:p.engines}))"
npm ls fastify --depth=0
```

Paste the resolved versions into the PR description (the spec pins only major ranges).

- [x] **Step 3: Update documentation**

In `Doc/plane-webhook-ingestion.md`, add a short section at the top: Plane now posts to the handler at `http://plane-webhook-handler:8080/plane`, the handler verifies Plane's signature, re-encodes the payload, and posts it to `/api/automation/v1/events/{org_id}/plane-selfhosted` signed with the OpenHands source secret. Note that the OpenHands source secret is rotated at cutover, so Plane's webhook secret and OpenHands' `custom_webhooks.secret_key` are no longer the same value.

- [x] **Step 4: Run the QA review (required by AGENTS.md before any PR)**

Read `.agents/skills/qa-review/skill.md` and run an independent QA pass. Provide the reviewer: the acceptance criteria AC-001..AC-018 from `Spec.md`, the diff (`git diff origin/main...HEAD`), and the test files. Resolve or explicitly accept every `critical` and `high` finding, with written rationale, and record the counts in the PR's QA Review section.

- [x] **Step 5: Rebase and open the PR**

```bash
git fetch origin
git rebase origin/main
npm run check
git push -u origin feat/webhook-handler
gh pr create --fill
```

Expected: PR opens against the default branch. Update the PR body's QA Review section with findings count, resolved count, and accepted risks.

- [x] **Step 6: After merge, clean up**

```bash
cd "C:/Users/levon/Documents/Repos/Plane-Webhook-Helper"
git worktree remove "../Plane-Webhook-Helper--feat-webhook-handler"
git branch -d feat/webhook-handler
```

---

## Spec coverage map

| Spec item                                                 | Task(s)                                                                                                               |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| FR-001 receive POST on configured path                    | 8                                                                                                                     |
| FR-002 verify Plane HMAC (constant time)                  | 2, 8                                                                                                                  |
| FR-003 reject unauthenticated (401)                       | 8                                                                                                                     |
| FR-004 decode then re-encode preserving fields            | 3, 7, 10                                                                                                              |
| FR-005 forward to configured OpenHands URL                | 1, 7, 8                                                                                                               |
| FR-006 sign the exact transmitted bytes                   | 2, 7, 10                                                                                                              |
| FR-007 bounded forward timeout                            | 1, 7, 9                                                                                                               |
| FR-008 always ack Plane with 2xx for authentic deliveries | 8, 9                                                                                                                  |
| FR-009 one structured log line per delivery               | 6, 8, 9, 10                                                                                                           |
| FR-010 health endpoint, always 200                        | 5, 8, 9                                                                                                               |
| FR-011 reject malformed/oversized/wrong-type bodies       | 3, 8, 10                                                                                                              |
| FR-012 no persistence, stateless restart                  | 11, 12                                                                                                                |
| FR-013 single process, no queue                           | 8, 11                                                                                                                 |
| FR-014 decision seam (code-review verified)               | 4, 9                                                                                                                  |
| FR-015 read and log OpenHands' response                   | 7, 8, 9                                                                                                               |
| FR-016 consecutive-failure counter                        | 5, 8, 9                                                                                                               |
| FR-017 outbound header set                                | 7, 10                                                                                                                 |
| AC-001..AC-018                                            | 8 (001, 004, 005, 015), 9 (002, 006, 007, 008, 009, 012, 013), 10 (003, 005b, 014, 017, 018), 12 (010, 016), 11 (011) |
| §15 startup line                                          | 6, 11                                                                                                                 |
| §16 compose hardening                                     | 12                                                                                                                    |

## Out of scope for this plan

AUTOAGENT-1/3/4 (dedupe, debounce, concurrency, comment filtering, label/status routing) — only the `src/decision.ts` seam and the reserved `dropped(rule)` outcome exist for them. Cutover actions against the live Plane/OpenHands instances (rotating secrets, repointing the Plane webhook) are described in Spec §17 but are not automated here.

---

## Execution Log — 2026-12-08 (inline execution)

Branch `feat/webhook-handler`, worktree `../Plane-Webhook-Helper--feat-webhook-handler`. Tasks 0–13 complete; every step above is checked off.

**Gates:** `npx vitest run` → 105 tests passing (10 files). `npx vitest run --coverage` → 94.7% statements / 91.85% branches / 96.22% functions / 96.4% lines (threshold 85 on all four). `tsc --noEmit` and `eslint .` clean. `npm run format:check` clean. `npm audit --audit-level=high` → 0 vulnerabilities (vitest was raised to ^5.1.2 during Task 0 to clear two critical `tinypool` advisories).

**Container smoke (AC-010, AC-016):** `docker build -t plane-webhook-handler:smoke .` succeeded; the container ran with `--read-only --tmpfs /tmp:size=16m --cap-drop ALL --security-opt no-new-privileges:true` on a `plane_default` network and reached `healthy` via its own healthcheck. In-container probes: valid signature → `202 {"accepted":true}` with one full delivery log line (`outcome=dropped(upstream-unreachable)` against a dead sink); wrong signature → `401 {"error":"signature-mismatch"}` + `rejected(auth)`; `GET /healthz` → `200`; unknown path → `404`; `GET /plane` → `405`. After four consecutive forward failures `GET /healthz` returned `{"status":"degraded","consecutive_forward_failures":4,"last_upstream_status":null}` while `docker inspect --format '{{.State.Health.Status}}'` stayed `healthy`. `touch /app/smoke.txt` inside the container failed with `Read-only file system` and `/proc/mounts` shows the root mounted `ro`.

**Plan corrections found while executing (each applied to the code, not the other way round):**

1. App tests referenced `../fixtures/…`; Task 3 created `tests/fixtures/…`. Paths corrected.
2. `tests/helpers/testConfig.ts` defaulted `maxBodyBytes` to 1024, smaller than the 1,540-byte Plane fixture, so every fixture POST returned 413. Default raised to 65536; the size tests override it explicitly.
3. `ForwardResult` was a flat interface with `status: number | null`, which broke `tracker.recordSuccess(result.status)` under `strict`. Converted to a discriminated union (`forwarded`/`dropped(upstream-status)` carry a number, `dropped(upstream-timeout)`/`dropped(upstream-unreachable)` carry `null`).
4. `tests/app-outcomes.test.ts` expected a `plane_delivery_id` the helper never sent; `postDelivery` now sends `x-plane-delivery`.
5. AC-014/AC-017 asserted the lowercase `x-plane-signature` header name; the handler emits `SIGNATURE_HEADER` (`X-Plane-Signature`, the spelling OpenHands is configured with). Tests now import the constant.
6. FR-009's opt-in body logging was never wired: `src/app.ts` did not pass the payload to `logger.delivery`. Fixed, so `LOG_BODIES=true` works.
7. The AC-005b raw-socket probe needed pacing (two 64 KB chunks, 20 ms apart) and tolerance for `ECONNRESET`/`EPIPE`; Fastify does flush `413 {"error":"body-too-large"}` mid-stream, which the probe now observes.

**Environment notes for the next runner:** in Git-Bash on Windows, `docker run -e WEBHOOK_PATH=/plane` gets path-mangled to `C:/Program Files/Git/plane` — prefix such commands with `MSYS_NO_PATHCONV=1`. Line endings required `.gitattributes` (`* text=auto eol=lf`), `git config core.autocrlf false` and Prettier `endOfLine: lf`.

**Not done here (out of scope for this branch):** the live cutover — rotating OpenHands' Plane source secret, repointing Plane's webhook at the handler, and replacing `tests/fixtures/plane-v2-delivery.json` with a real captured delivery so AC-014 runs against production bytes.

### QA review (before PR, per AGENTS.md)

Two independent reviewers examined the branch. The security/runtime/ops pass produced a full report (verdict: fix required); the acceptance-criteria pass timed out and returned a partial verdict table, which was still actionable. Findings and disposition:

| #   | Severity | Finding                                                                                                                                                                                                                                                                             | Disposition                                                                                                                                                                                                                                                                                                      |
| --- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | high     | A signature header of 64 _characters_ containing a non-ASCII byte made `timingSafeEqual` throw (`RangeError: Input buffers must have the same byte length`) and reach Plane as `500`; five such unauthenticated requests trip Plane's disable-after-5 rule.                         | Resolved — `src/signature.ts` now requires `/^[0-9a-f]{64}$/` after stripping an optional `sha256=` prefix and compares `Buffer.from(hex,'hex')` values, both always 32 bytes.                                                                                                                                   |
| 2   | high     | `src/app.ts` error handler special-cased only 413 and answered `500` for everything else, contradicting "202 for every authentic delivery"; `JSON.stringify` in the forwarder was outside any guard.                                                                                | Resolved — pre-auth fault → `400 rejected(body)`; post-auth fault → `202 dropped(internal)` + failure counter; serialization wrapped in `buildOutboundSafe`. No path can emit `5xx`.                                                                                                                             |
| 3   | medium   | A payload with a bad `event_id` is forwarded, so OpenHands' `400` flips health to `degraded` and looks like an outage.                                                                                                                                                              | Accepted — Spec decision 14 (forward anyway, warn, log the upstream `400`); `last_upstream_status` in the health body distinguishes it from a secret/outage fault.                                                                                                                                               |
| 4   | medium   | `readJsonBody` had no size cap; `absoluteUrl` accepted any scheme, so `http://` on the shared network could leak the HMAC and a huge response could OOM the process.                                                                                                                | Resolved (scheme + caps) — `http`/`https` only; `MAX_RESPONSE_BYTES = 65_536` enforced on a declared `content-length` and on the text before parsing. Residual: a chunked upstream that lies about size is bounded by the forward timeout and `mem_limit` — accepted.                                            |
| 5   | medium   | No `SIGTERM` handling and no `init: true`, so Node was PID 1: every redeploy dropped in-flight forwards and silently reset the failure counter.                                                                                                                                     | Resolved — graceful shutdown in `src/server.ts` (logs the counter, `app.close()`, 10 s deadline) and `init: true` in compose.                                                                                                                                                                                    |
| 6   | medium   | Image healthcheck hardcoded `8080`/`/healthz` while `PORT`/`HEALTH_PATH` are configurable.                                                                                                                                                                                          | Resolved — healthcheck reads both env vars.                                                                                                                                                                                                                                                                      |
| 7   | medium   | Fastify v5 defaults are all zero (`connectionTimeout`, `requestTimeout`, `maxRequestsPerSocket`), so idle/slow clients and N concurrent 1 MB pre-auth buffers were unbounded.                                                                                                       | Resolved — 10 s connection, 30 s request, 30 s keep-alive, 100 requests/socket; compose adds `mem_limit: 128m` and `pids_limit: 128`.                                                                                                                                                                            |
| 8   | low      | `header()` took the first value of a repeated header; the `sha256=` prefix is tolerated although Plane sends bare hex.                                                                                                                                                              | Repeated header resolved (treated as missing, tested). Prefix tolerance accepted as a harmless superset of Plane's scheme.                                                                                                                                                                                       |
| 9   | low      | Parse→re-encode loses integers > 2^53 and collapses duplicate JSON keys.                                                                                                                                                                                                            | Accepted — re-encode is required by FR-005 for the future filtering stories; Plane sends UUID strings; the user chose semantic equality (decision 16).                                                                                                                                                           |
| 10  | low      | The `payload-warning` line means two log lines for a bad-`event_id` delivery.                                                                                                                                                                                                       | Accepted — AC-013 requires the warn entry.                                                                                                                                                                                                                                                                       |
| 11  | low      | The failure counter is not arrival-ordered under concurrency.                                                                                                                                                                                                                       | Accepted — single-threaded, no torn writes; the counter is "as of the last completed forward".                                                                                                                                                                                                                   |
| 12  | low      | No upper bounds on `FORWARD_TIMEOUT_MS`/`MAX_BODY_BYTES`, no path sanity checks.                                                                                                                                                                                                    | Resolved — 30 s / 5 MB bounds, paths must start with `/`.                                                                                                                                                                                                                                                        |
| 13  | test     | AC-004's tampered-body and wrong-secret tests did not assert that nothing was forwarded; AC-003 never named `entity_id`/`updated_by_id`; content-type with a `charset` parameter and a missing content-type were untested; route-rejection logging was asserted only by line count. | Resolved — assertions added in `tests/app-ingress.test.ts` and `tests/e2e-fixture.test.ts`; `tests/qa-hardening.test.ts` covers charset, missing content-type, `unknown-path`/`method-not-allowed` reasons, hostile signature headers, the injected internal fault, the response size cap and the config bounds. |

**Gates after the fixes:** 124 tests passing (12 files); coverage 95.39% statements / 94.55% branches / 96.42% functions / 95.87% lines; `eslint .`, `tsc --noEmit`, `npm run format:check` clean; `npm audit --audit-level=high` → 0 vulnerabilities.
