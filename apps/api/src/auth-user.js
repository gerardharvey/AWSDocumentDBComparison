// @ts-check
// Helpers shared by the auth and profile routes: email normalisation and the public view of a user.
import { AppError } from './errors.js';

const EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

/**
 * Lowercase and trim an email, and check its shape.
 * @param {string} email
 * @returns {string}
 * @throws {AppError} VALIDATION (400) when it does not look like an email address.
 */
export function normalizeEmail(email) {
  const value = String(email).trim().toLowerCase();
  if (value.length > 254 || !EMAIL.test(value))
    throw new AppError('VALIDATION', 400, 'A valid email address is required');
  return value;
}

/**
 * The user as a client may see it: no SCRAM credentials.
 * @param {import('@poc/data-layer-core').User} user
 * @returns {{ _id: string, email: string, name: string, roles: string[], addresses: object[], createdAt: Date, lastLoginAt: Date | null }}
 */
export function publicUser(user) {
  return {
    _id: user._id,
    email: user.email,
    name: user.name,
    roles: user.roles,
    addresses: user.addresses ?? [],
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt ?? null,
  };
}

/** Response schema for a public user. */
export const userSchema = {
  type: 'object',
  required: ['_id', 'email', 'name', 'roles', 'addresses', 'createdAt'],
  properties: {
    _id: { type: 'string' },
    email: { type: 'string' },
    name: { type: 'string' },
    roles: { type: 'array', items: { type: 'string' } },
    addresses: { type: 'array', items: { type: 'object', additionalProperties: true } },
    createdAt: { type: 'string', format: 'date-time' },
    lastLoginAt: { type: ['string', 'null'], format: 'date-time' },
  },
};
