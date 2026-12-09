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
