// @ts-check
// Chooses the data-layer implementation named by DATA_LAYER and builds it.

/**
 * Create the data layer for the configured database. The implementation package is imported on demand, so an
 * API run against one database never loads the other's code.
 * @param {{ DATA_LAYER: 'mongodb' | 'documentdb' } & Record<string, any>} config Validated configuration.
 * @returns {Promise<import('./types.js').DataLayer>} A data layer that is not yet connected.
 * @throws {Error} When DATA_LAYER names an unknown implementation or the package fails to load.
 */
export async function createDataLayer(config) {
  const name = config.DATA_LAYER;
  if (name !== 'mongodb' && name !== 'documentdb') throw new Error(`Unknown DATA_LAYER "${name}"`);
  const module = await import(`@poc/data-layer-${name}`);
  return module.createDataLayer(config);
}
