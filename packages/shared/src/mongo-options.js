// @ts-check
// Builds MongoDB driver settings so both targets get identical options except where DocumentDB requires otherwise.

/**
 * The subset of configuration this module reads.
 * @typedef {object} DbSettingsConfig
 * @property {string} MONGODB_URI
 * @property {string} MONGODB_DB
 * @property {string} DOCUMENTDB_URI
 * @property {string} DOCUMENTDB_DB
 * @property {string} DOCUMENTDB_TLS_CA_FILE
 * @property {number} DB_MAX_POOL_SIZE
 * @property {string} DB_READ_PREFERENCE
 * @property {string} DB_WRITE_CONCERN
 */

/**
 * @typedef {'mongodb' | 'documentdb'} TargetName
 */

/**
 * @typedef {object} TargetSettings
 * @property {TargetName} name
 * @property {string} uri Connection string with credentials. Never log it.
 * @property {string} dbName
 * @property {Record<string, unknown>} clientOptions Options for `new MongoClient(uri, clientOptions)`.
 */

/**
 * Parse DB_WRITE_CONCERN, which is either a number of acknowledgements or a keyword such as "majority".
 * @param {string} value
 * @returns {string | number} A number when the value is numeric, otherwise the keyword.
 */
export function parseWriteConcern(value) {
  return /^\d+$/.test(value) ? Number(value) : value;
}

/**
 * Settings for connecting to one target. Pool size, read preference and write concern are identical on both.
 * DocumentDB adds its CA bundle and turns retryable writes off, because it does not support them.
 * Options that depend on how you reach the cluster (replicaSet, directConnection, tlsAllowInvalidHostnames)
 * stay in the URI so the same code works inside the VPC and through an SSM tunnel.
 * @param {DbSettingsConfig} config Validated configuration.
 * @param {TargetName} target Which database.
 * @returns {TargetSettings} Connection settings.
 * @throws {Error} When the URI for the target is empty.
 */
export function getTargetSettings(config, target) {
  const uri = target === 'mongodb' ? config.MONGODB_URI : config.DOCUMENTDB_URI;
  if (!uri)
    throw new Error(`${target === 'mongodb' ? 'MONGODB_URI' : 'DOCUMENTDB_URI'} is not set`);

  /** @type {Record<string, unknown>} */
  const clientOptions = {
    maxPoolSize: config.DB_MAX_POOL_SIZE,
    readPreference: config.DB_READ_PREFERENCE,
    writeConcern: { w: parseWriteConcern(config.DB_WRITE_CONCERN) },
    appName: `ecommerce-poc-${target}`,
  };
  if (target === 'documentdb') {
    clientOptions.retryWrites = false;
    if (config.DOCUMENTDB_TLS_CA_FILE) clientOptions.tlsCAFile = config.DOCUMENTDB_TLS_CA_FILE;
  }
  return {
    name: target,
    uri,
    dbName: target === 'mongodb' ? config.MONGODB_DB : config.DOCUMENTDB_DB,
    clientOptions,
  };
}
