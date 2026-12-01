// @ts-check
// Loads .env, applies overrides, validates with zod and returns a frozen config object.
import dotenv from 'dotenv';
import { envSchema } from './schema.js';

/**
 * @typedef {import('zod').infer<typeof envSchema>} Config
 */

/**
 * Parse and validate configuration from an environment-like object.
 * @param {Record<string, string | undefined>} env Raw key/value settings.
 * @returns {Readonly<Config>} Frozen, validated configuration.
 * @throws {Error} Listing every invalid key when validation fails.
 */
export function parseConfig(env) {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid configuration:\n${lines.join('\n')}`);
  }
  return Object.freeze(result.data);
}

/**
 * Load .env (if present), merge CLI overrides, and validate.
 * Process environment variables win over .env; overrides win over both.
 * @param {Record<string, string | number | boolean | undefined>} [overrides] CLI flag values keyed by env name.
 * @param {{ envFile?: string, env?: Record<string, string | undefined> }} [options] Test hooks.
 * @returns {Readonly<Config>} Frozen, validated configuration.
 * @throws {Error} When any setting is invalid.
 */
export function loadConfig(overrides = {}, options = {}) {
  /** @type {Record<string, string>} */
  const fileValues = {};
  dotenv.config({ path: options.envFile, processEnv: fileValues, quiet: true });
  const base = options.env ?? process.env;
  const merged = { ...fileValues, ...base };
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) merged[key] = String(value);
  }
  return parseConfig(merged);
}

/**
 * Check that the settings needed for a given role are present.
 * @param {Readonly<Config>} config Validated configuration.
 * @param {'mongodb' | 'documentdb'} target Database target in use.
 * @returns {void}
 * @throws {Error} When a required connection setting is empty.
 */
export function requireTarget(config, target) {
  const uri = target === 'mongodb' ? config.MONGODB_URI : config.DOCUMENTDB_URI;
  if (!uri)
    throw new Error(`${target === 'mongodb' ? 'MONGODB_URI' : 'DOCUMENTDB_URI'} is required`);
}

/**
 * Check the API's secrets are set strongly enough to start.
 * @param {Readonly<Config>} config Validated configuration.
 * @returns {void}
 * @throws {Error} When JWT_SECRET is shorter than 32 characters.
 */
export function requireApiSecrets(config) {
  if (config.JWT_SECRET.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
}
