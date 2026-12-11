/**
 * A path handed to Fastify is a ROUTE PATTERN, not a string. ":name", "*", "?",
 * "{}" and "()" register a PARAMETERIZED route: a typo would swallow another
 * route's requests and answer them with this route's handler. "." and ".." are
 * worse — Fastify normalises the REQUEST path, so the route is unreachable at
 * every spelling and slips past the HEALTH_PATH collision check.
 *
 * The accepted alphabet is the one Plane's own webhook paths use: "/"-separated
 * segments of letters, digits and -._~, with no empty or trailing segment.
 *
 * Extracted from src/lanes.ts so src/config.ts can check ADMIN_PATH without
 * importing lanes.ts, which would be an import cycle. `pathRuleFailure` returns
 * the reason rather than throwing it, because the two callers phrase their errors
 * differently: a lane failure reads `lane "<name>" — path: <reason>` and a
 * setting failure reads `Invalid setting: <NAME> <reason>`.
 */
const LANE_PATH_PATTERN = /^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/
const DOT_SEGMENT = /(^|\/)\.{1,2}(\/|$)/

/** The reason a path may not be a literal route, or null when it may. */
export function pathRuleFailure(path: string): string | null {
  if (!path.startsWith('/')) return 'must start with "/"'
  if (DOT_SEGMENT.test(path)) {
    return 'must not contain "." or ".." — Fastify normalises the request path, so the lane would be unreachable'
  }
  if (!LANE_PATH_PATTERN.test(path)) {
    return 'must be "/"-separated segments of letters, digits and -._~ — Fastify reads ":", "*" and "{}" as route syntax'
  }
  return null
}

export function isLiteralPath(path: string): boolean {
  return pathRuleFailure(path) === null
}

/** For settings: throws the `Invalid setting: …` shape every other check throws. */
export function assertLiteralPath(value: string, field: string): void {
  const failure = pathRuleFailure(value)
  if (failure !== null) throw new TypeError(`Invalid setting: ${field} ${failure}`)
}
