import type { CatalogSnapshot } from '../../src/catalog.js'
import type { CatalogReader } from '../../src/lane-registry.js'
import type { HandlerConfig } from '../../src/config.js'
import { LaneRegistry } from '../../src/lane-registry.js'
import type { Lane } from '../../src/lanes.js'
import { DriftTracker } from '../../src/lane-status.js'
import type { Logger } from '../../src/logging.js'

/**
 * The registry `buildApp` needs. Tests that call `buildApp` directly build one
 * here rather than reaching into the app's internals. A null `catalog` means "no
 * catalog has ever been read", which leaves every conditioned lane `unverified`
 * (Spec §7.1) — the tests that care pass one explicitly.
 */
export function testRegistry(
  lanes: Lane[],
  config: HandlerConfig,
  logger: Logger,
  now: () => Date = () => new Date(),
  catalog: CatalogSnapshot | CatalogReader | null = null,
): LaneRegistry {
  const registry = new LaneRegistry({ config, logger, now }, new DriftTracker(), readerOf(catalog))
  registry.apply(lanes)
  return registry
}

/** A test may hand the registry a fixed snapshot or a live catalog to read from. */
function readerOf(catalog: CatalogSnapshot | CatalogReader | null): CatalogReader {
  if (catalog === null) return { current: () => null }
  if (typeof (catalog as CatalogReader).current === 'function') return catalog as CatalogReader
  const fixed = catalog as CatalogSnapshot
  return { current: () => fixed }
}
