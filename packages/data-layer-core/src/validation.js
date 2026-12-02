// @ts-check
// Input checks shared by the real data layers and the in-memory fake, so both reject the same things.
import { DataLayerError } from './errors.js';

const HEX_ID = /^[0-9a-f]{24}$/i;
const ROLES = new Set(['customer', 'admin']);

/**
 * Whether a value is a 24-character hex id.
 * @param {unknown} value
 * @returns {value is string}
 */
export function isHexId(value) {
  return typeof value === 'string' && HEX_ID.test(value);
}

/**
 * @param {unknown} value
 * @param {string} what Name for the error message.
 * @returns {string} The same value.
 * @throws {DataLayerError} VALIDATION when it is not 24 hex characters.
 */
export function assertHexId(value, what) {
  if (!isHexId(value))
    throw new DataLayerError('VALIDATION', `${what} must be a 24-character hex string`);
  return value;
}

/**
 * @param {unknown} limit
 * @param {number} max
 * @returns {number}
 * @throws {DataLayerError} VALIDATION when not an integer from 1 to max.
 */
export function checkLimit(limit, max) {
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > max) {
    throw new DataLayerError('VALIDATION', `limit must be an integer from 1 to ${max}`);
  }
  return limit;
}

/**
 * @param {unknown} category
 * @returns {string | undefined}
 * @throws {DataLayerError} VALIDATION when present but not a slug-like string.
 */
export function checkCategory(category) {
  if (category === undefined) return undefined;
  if (typeof category !== 'string' || category === '' || category.length > 200) {
    throw new DataLayerError('VALIDATION', 'category must be a category slug');
  }
  return category;
}

/**
 * @param {unknown} query
 * @returns {string} The trimmed query.
 * @throws {DataLayerError} VALIDATION for an empty or over-long query.
 */
export function checkSearchQuery(query) {
  if (typeof query !== 'string' || query.trim() === '' || query.length > 500) {
    throw new DataLayerError(
      'VALIDATION',
      'query must be a non-empty string of at most 500 characters',
    );
  }
  return query.trim();
}

/**
 * @param {unknown} vector
 * @param {unknown} candidates
 * @param {number} fallbackCandidates Used when `candidates` is undefined.
 * @returns {number} The candidates value to use.
 * @throws {DataLayerError} VALIDATION for a malformed vector or candidates value.
 */
export function checkVector(vector, candidates, fallbackCandidates) {
  if (
    !Array.isArray(vector) ||
    vector.length === 0 ||
    vector.length > 4096 ||
    vector.some((n) => typeof n !== 'number' || !Number.isFinite(n))
  ) {
    throw new DataLayerError('VALIDATION', 'vector must be a non-empty array of finite numbers');
  }
  const c = candidates ?? fallbackCandidates;
  if (typeof c !== 'number' || !Number.isInteger(c) || c < 1 || c > 1000) {
    throw new DataLayerError('VALIDATION', 'candidates must be an integer from 1 to 1000');
  }
  return c;
}

/**
 * Validate a new user and normalise the email and name.
 * @param {any} input
 * @returns {{ email: string, name: string, roles: ('customer' | 'admin')[], scram: import('./types.js').ScramCredentials }}
 * @throws {DataLayerError} VALIDATION for a bad email, name, roles, scram credentials or `_id`.
 */
export function checkNewUser(input) {
  const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (!email.includes('@') || email.length > 320)
    throw new DataLayerError('VALIDATION', 'email is not valid');
  if (typeof input.name !== 'string' || input.name.trim() === '')
    throw new DataLayerError('VALIDATION', 'name is required');
  if (
    !Array.isArray(input.roles) ||
    input.roles.length === 0 ||
    input.roles.some((/** @type {string} */ r) => !ROLES.has(r))
  ) {
    throw new DataLayerError('VALIDATION', 'roles must be customer and/or admin');
  }
  const s = input.scram;
  if (
    !s ||
    typeof s.salt !== 'string' ||
    typeof s.storedKey !== 'string' ||
    typeof s.serverKey !== 'string' ||
    !Number.isInteger(s.iterations)
  ) {
    throw new DataLayerError('VALIDATION', 'scram credentials are incomplete');
  }
  if (input._id !== undefined) assertHexId(input._id, '_id');
  return {
    email,
    name: input.name.trim(),
    roles: [...input.roles],
    scram: {
      salt: s.salt,
      iterations: s.iterations,
      storedKey: s.storedKey,
      serverKey: s.serverKey,
    },
  };
}

/**
 * Validate changes to a user. Only name, addresses and lastLoginAt can change.
 * @param {Record<string, unknown>} changes
 * @returns {{ name?: string, addresses?: import('./types.js').Address[], lastLoginAt?: Date }}
 * @throws {DataLayerError} VALIDATION for an unsupported field or a wrong type.
 */
export function checkUserChanges(changes) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const [key, value] of Object.entries(changes)) {
    if (key === 'name') {
      if (typeof value !== 'string' || value.trim() === '')
        throw new DataLayerError('VALIDATION', 'name must be a non-empty string');
      out.name = value.trim();
    } else if (key === 'addresses') {
      if (!Array.isArray(value) || value.length > 20)
        throw new DataLayerError('VALIDATION', 'addresses must be an array of at most 20');
      out.addresses = value;
    } else if (key === 'lastLoginAt') {
      if (!(value instanceof Date))
        throw new DataLayerError('VALIDATION', 'lastLoginAt must be a Date');
      out.lastLoginAt = value;
    } else throw new DataLayerError('VALIDATION', `users.${key} cannot be changed`);
  }
  return out;
}
