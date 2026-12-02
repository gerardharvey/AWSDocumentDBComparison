// @ts-check
// Request guards shared by the product routes. Fastify strips unknown properties instead of rejecting them, so a
// key such as "$where" would vanish silently; this guard turns it into a 400 before validation runs.
import { assertNoOperatorKeys } from '@poc/data-layer-core';

/**
 * preValidation hook: reject any body key that starts with "$" or contains ".".
 * @param {import('fastify').FastifyRequest} request
 * @returns {Promise<void>}
 * @throws {import('@poc/data-layer-core').DataLayerError} VALIDATION (mapped to HTTP 400).
 */
export async function rejectOperatorKeys(request) {
  if (request.body !== undefined && request.body !== null)
    assertNoOperatorKeys(request.body, 'body');
}
