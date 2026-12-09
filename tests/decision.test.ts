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
