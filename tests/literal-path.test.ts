import { describe, expect, it } from 'vitest'

import { assertLiteralPath, isLiteralPath, pathRuleFailure } from '../src/literal-path.js'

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

describe('pathRuleFailure', () => {
  it('names the leading-slash rule', () => {
    expect(pathRuleFailure('plane')).toBe('must start with "/"')
  })

  it('names the dot rule apart, because the fix differs', () => {
    expect(pathRuleFailure('/plane/../admin')).toBe(
      'must not contain "." or ".." — Fastify normalises the request path, so the lane would be unreachable',
    )
  })

  it('names the route-syntax rule', () => {
    expect(pathRuleFailure('/plane/:name')).toBe(
      'must be "/"-separated segments of letters, digits and -._~ — Fastify reads ":", "*" and "{}" as route syntax',
    )
  })

  it('returns null for a path that is fine', () => {
    expect(pathRuleFailure('/plane/gundle')).toBeNull()
  })
})

describe('assertLiteralPath', () => {
  it('throws the message shape every setting error already uses', () => {
    expect(() => assertLiteralPath('/admin/:section', 'ADMIN_PATH')).toThrow(
      'Invalid setting: ADMIN_PATH must be "/"-separated segments of letters, digits and -._~ — Fastify reads ":", "*" and "{}" as route syntax',
    )
  })

  it('says nothing about a path that is fine', () => {
    expect(() => assertLiteralPath('/admin', 'ADMIN_PATH')).not.toThrow()
  })
})
