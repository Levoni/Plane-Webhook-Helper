import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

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

// config.ts requires a POSIX absolute path, because the deployment target is a
// Linux container. On Windows the temp dir is spelled the same way: Node resolves
// a drive-relative path like /Users/… against the current drive.
function posix(p: string): string {
  return p.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')
}

/** POSIX-joined, because `path.join` would put Windows separators back in. */
function storePath(): string {
  return `${posix(dir)}/lanes.json`
}

/** An ephemeral port: `main` binds a real listener, and each test closes it. */
let nextPort = 20_000

function env(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  nextPort += 1
  return {
    PORT: String(nextPort),
    HOST: '127.0.0.1',
    LANE_STORE_PATH: storePath(),
    ADMIN_PATH: '/admin',
    LOG_LEVEL: 'info',
    ...overrides,
  }
}

/**
 * Starts the process in-process. `main` never calls `process.exit` — it reports
 * through the hook — which is what keeps the exit path observable. The returned
 * handles are closed so the test does not leave a listener bound.
 */
async function start(overrides: Record<string, string | undefined> = {}): Promise<number[]> {
  const exitCodes: number[] = []
  const handles = await main(env(overrides), (line) => written.push(line), {
    onExit: (code) => exitCodes.push(code),
  })
  await handles?.app.close()
  return exitCodes
}

/** The parsed JSON of the first log line whose `message` matches. */
function logLine(message: string): Record<string, unknown> {
  for (const text of written) {
    const parsed = JSON.parse(text) as Record<string, unknown>
    if (parsed.message === message) return parsed
  }
  throw new Error(`no "${message}" line in:\n${written.join('\n')}`)
}

function startupLine(): Record<string, unknown> {
  const line = written.find((text) => text.includes('"startup"'))
  if (line === undefined) throw new Error(`no startup line in:\n${written.join('\n')}`)
  return JSON.parse(line) as Record<string, unknown>
}

describe('startup (FR-203, FR-227, §14)', () => {
  it('starts with an empty store and says so', async () => {
    expect(await start()).toEqual([])
    expect(written.join('\n')).toContain('"count":0')
  })

  it('names the store path, the admin path, and the catalog state (FR-227, FR-230)', async () => {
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
            openhandsUrl: 'http://127.0.0.1:1/api/automation/v1/events/org/gundle',
            openhandsSecret: 'openhands-secret-value-1234',
            rules: [],
          },
        ],
      }),
    )
    // An unreachable Plane on purpose: startup must still serve (FR-219), and the
    // refresh failure has to be visible in the log (FR-230).
    await start({
      PLANE_API_URL: 'http://127.0.0.1:1',
      PLANE_API_TOKEN: 'read-key',
      PLANE_WORKSPACE_SLUG: 'acme',
      PLANE_PROJECT_IDS: 'p1',
    })
    const startup = startupLine()
    expect(startup.config).toMatchObject({
      adminPath: '/admin',
      laneStorePath: storePath(),
      catalog: {
        configured: true,
        apiUrl: 'http://127.0.0.1:1',
        workspaceSlug: 'acme',
        projectIds: ['p1'],
      },
    })
    // FR-125: the read key is a secret like any other, and so are the lane secrets.
    expect(JSON.stringify(startup)).not.toContain('read-key')
    expect(written.join('\n')).not.toContain('plane-secret-value-1234')
    expect(written.join('\n')).toContain('/plane/gundle')
  })

  it('refuses to start when the store is unparseable, and names the path (AC-217)', async () => {
    writeFileSync(join(dir, 'lanes.json'), '{ not json')
    expect(await start()).toEqual([1])
    expect(logLine('lane-store-failed').error).toContain('Lane store is not valid JSON')
    expect(logLine('lane-store-failed').path).toBe(storePath())
  })

  it('refuses to start when a lane is invalid, and names the lane (AC-217)', async () => {
    writeFileSync(
      join(dir, 'lanes.json'),
      JSON.stringify({ version: 1, lanes: [{ id: 'not-a-uuid', name: 'gundle' }] }),
    )
    expect(await start()).toEqual([1])
    // The lane is named, so the operator knows which record to fix.
    expect(logLine('lane-store-failed').error).toContain('lane "gundle"')
  })

  it('refuses to start on a bad environment, before anything is bound (§14)', async () => {
    expect(await start({ PORT: 'not-a-port' })).toEqual([1])
    expect(written.join('\n')).toContain('PORT')
  })
})
