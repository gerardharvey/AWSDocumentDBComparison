// @ts-check
// Profile routes: read the signed-in user's profile and update name and addresses. Email cannot change here.
import { AppError } from '../errors.js';
import { errorResponses, addressSchema } from '../schemas.js';
import { publicUser, userSchema } from '../auth-user.js';

const EDITABLE = new Set(['name', 'addresses']);

/**
 * Reject fields other than name and addresses. Fastify strips unknown properties during validation by default,
 * so this runs first to make the request fail instead of silently ignoring, for example, an email change.
 * @param {import('fastify').FastifyRequest} request
 * @returns {Promise<void>}
 * @throws {AppError} VALIDATION (400).
 */
async function rejectUnknownFields(request) {
  const body = request.body;
  if (body && typeof body === 'object') {
    for (const key of Object.keys(body)) {
      if (!EDITABLE.has(key)) throw new AppError('VALIDATION', 400, `${key} cannot be changed`);
    }
  }
}

/**
 * @param {import('fastify').FastifyInstance} app
 * @returns {Promise<void>}
 */
export default async function routes(app) {
  const security = [{ bearerAuth: [] }];

  app.get(
    '/api/me',
    {
      preHandler: app.authenticate,
      schema: {
        tags: ['me'],
        summary: 'Current user profile',
        security,
        response: { 200: userSchema, ...errorResponses },
      },
    },
    async (request) => {
      const user = await app.data.users.findById(request.user.sub);
      if (!user) throw new AppError('NOT_FOUND', 404, 'User not found');
      return publicUser(user);
    },
  );

  app.patch(
    '/api/me',
    {
      preValidation: [app.authenticate, rejectUnknownFields],
      schema: {
        tags: ['me'],
        summary: 'Update name and addresses',
        security,
        body: {
          type: 'object',
          minProperties: 1,
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 100 },
            addresses: { type: 'array', maxItems: 10, items: addressSchema },
          },
        },
        response: { 200: userSchema, ...errorResponses },
      },
    },
    async (request) => {
      const { name, addresses } =
        /** @type {{ name?: string, addresses?: import('@poc/data-layer-core').Address[] }} */ (
          request.body
        );
      const user = await app.data.users.update(request.user.sub, {
        ...(name === undefined ? {} : { name: name.trim() }),
        ...(addresses === undefined ? {} : { addresses }),
      });
      if (!user) throw new AppError('NOT_FOUND', 404, 'User not found');
      return publicUser(user);
    },
  );
}
