import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import type { HandlerConfig } from './config.js'
import { ConfigError } from './config.js'
import { type Lane, laneToJson, parseLanes } from './lanes.js'
import { reservedLanePaths } from './admin/paths.js'

/** §8: the document carries a version so a future format change can refuse rather than misread. */
export const STORE_VERSION = 1

/** The filesystem calls, injectable so a test can make the write fail on purpose. */
export interface StoreIo {
  exists: (path: string) => boolean
  readFile: (path: string) => string
  writeFile: (path: string, data: string) => void
  rename: (from: string, to: string) => void
  mkdir: (path: string) => void
  now: () => Date
}

export const nodeStoreIo: StoreIo = {
  exists: existsSync,
  readFile: (path) => readFileSync(path, 'utf8'),
  // The document holds signing secrets in plaintext (D17), so the file is written
  // owner-read/write only. The temp file is what gets renamed, so its mode is the
  // mode the store ends up with.
  writeFile: (path, data) => writeFileSync(path, data, { mode: 0o600 }),
  rename: renameSync,
  mkdir: (path) => mkdirSync(path, { recursive: true }),
  now: () => new Date(),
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
    const stamped = this.stamp(lanes)
    const raw = `${JSON.stringify({ version: STORE_VERSION, lanes: stamped.map(laneToJson) }, null, 2)}\n`
    // The round trip is the check: what comes back from validate is what a
    // restart would read, so a save that passes here cannot poison the next boot.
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

  /**
   * FR-216: the list shows when a lane last changed. The stamp is written into
   * the record, not kept in memory, so a restart does not invent a new date — and
   * only a lane whose content actually changed gets one, so re-saving the set does
   * not make every lane look edited.
   */
  private stamp(lanes: Lane[]): Lane[] {
    // Best effort: a store this process cannot read still gets written, because a
    // read failure here would mask the write failure the operator needs to see
    // (FR-225). The only thing a failed read costs is the display-only changed-at
    // column.
    let before = new Map<string, Lane>()
    try {
      before = new Map(this.load().map((lane) => [lane.id, lane]))
    } catch {
      before = new Map()
    }
    const at = this.io.now().toISOString()
    return lanes.map((lane) => {
      const was = before.get(lane.id)
      if (was !== undefined && contentOf(was) === contentOf(lane)) {
        return { ...lane, changedAt: was.changedAt }
      }
      return { ...lane, changedAt: at }
    })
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

  /** FR-210: a lane may not take the health path or any path the admin surface answers on. */
  private reservedPaths(): string[] {
    return reservedLanePaths(this.config.healthPath, this.config.adminPath)
  }
}

/**
 * The lane's content with `changedAt` normalised away: that field is the thing
 * being decided, not part of what decides it.
 */
function contentOf(lane: Lane): string {
  return JSON.stringify({ ...laneToJson(lane), changedAt: null })
}
