/**
 * FR-210: every path the administration surface answers on.
 *
 * A lane may not take any of them. Lane delivery is matched by a wildcard route
 * (`src/app.ts`), and Fastify's router prefers a static route over a wildcard, so
 * a lane whose path is `/admin/lanes` would be stored, listed as configured, and
 * then never receive a delivery — Plane's POST would be answered by the admin
 * surface with `415`. The failure is silent from the operator's side, which is
 * exactly why it is refused at save rather than warned about.
 *
 * This is the single source of truth: `src/admin/routes.ts` registers these,
 * `src/lane-store.ts` refuses them on read, and `src/admin/draft.ts` refuses them
 * on save. `tests/admin-routes.test.ts` pins the constant against the real
 * registrations so the three cannot drift apart.
 */
export const ADMIN_ROUTE_SUFFIXES = ['', '/new', '/lane', '/lanes', '/delete'] as const

export function adminRoutePaths(adminPath: string): string[] {
  return ADMIN_ROUTE_SUFFIXES.map((suffix) => `${adminPath}${suffix}`)
}

/** Every path a lane may not take: the health endpoint and the whole admin surface. */
export function reservedLanePaths(healthPath: string, adminPath: string): string[] {
  return [healthPath, ...adminRoutePaths(adminPath)]
}
