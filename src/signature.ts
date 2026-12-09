import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * OpenHands' `custom_webhooks` row for source `plane-selfhosted` reads this
 * header with scheme `hmac_sha256_hex` (Doc/plane-webhook-ingestion.md §1).
 * Plane signs inbound deliveries with the same header and scheme.
 */
export const SIGNATURE_HEADER = 'X-Plane-Signature'

const PREFIX = 'sha256='
// Plane's scheme is `hmac_sha256_hex`: exactly 64 lowercase hex characters.
// Validating the shape first means the buffers handed to timingSafeEqual are
// always 32 bytes, so a header that is 64 characters but not 64 utf-8 bytes
// (Node decodes header values as latin1) cannot make it throw.
const HEX_SIGNATURE = /^[0-9a-f]{64}$/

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
  if (!HEX_SIGNATURE.test(provided)) return false
  const expected = signBody(body, secret)
  return timingSafeEqual(Buffer.from(provided, 'hex'), Buffer.from(expected, 'hex'))
}
