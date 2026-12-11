import { describe, expect, it } from 'vitest'

import { FormTokens, TOKEN_BYTES } from '../src/admin/form-token.js'

describe('FormTokens (FR-236)', () => {
  it('issues a different value every time', () => {
    const tokens = new FormTokens()
    expect(tokens.issue()).not.toBe(tokens.issue())
  })

  it('accepts a value it issued', () => {
    const tokens = new FormTokens()
    const token = tokens.issue()
    expect(tokens.accept(token)).toBe(true)
  })

  it('refuses a value it never issued', () => {
    expect(new FormTokens().accept('deadbeef')).toBe(false)
  })

  it('refuses a missing or empty value', () => {
    const tokens = new FormTokens()
    expect(tokens.accept(undefined)).toBe(false)
    expect(tokens.accept('')).toBe(false)
    expect(tokens.accept(null)).toBe(false)
  })

  it('refuses the same value twice — a stale tab cannot post again (AC-224)', () => {
    const tokens = new FormTokens()
    const token = tokens.issue()
    expect(tokens.accept(token)).toBe(true)
    expect(tokens.accept(token)).toBe(false)
  })

  it('consuming one value leaves the other open tabs alone', () => {
    const tokens = new FormTokens()
    const stale = tokens.issue()
    const current = tokens.issue()
    expect(tokens.accept(stale)).toBe(true)
    expect(tokens.accept(current)).toBe(true)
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
