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
    if (typeof token !== 'string' || token === '' || !this.issued.has(token)) return false
    this.issued.delete(token)
    return true
  }
}
