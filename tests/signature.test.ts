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
