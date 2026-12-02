// @ts-check
// Route group: the signed-in user's order history and single orders.
import { AppError } from '../errors.js';
import { errorResponses, orderSchema, pageOf } from '../schemas.js';

const OBJECT_ID = /^[0-9a-f]{24}$/;
const security = [{ bearerAuth: [] }];

/**
 * @param {import('fastify').FastifyInstance} app
 * @returns {Promise<void>}
 */
export default async function routes(app) {
  app.get(
    '/api/orders',
    {
      preHandler: app.authenticate,
      schema: {
        tags: ['orders'],
        security,
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            page: { type: 'integer', minimum: 1, default: 1 },
            pageSize: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
          },
        },
        response: { 200: pageOf(orderSchema), ...errorResponses },
      },
    },
    async (request) => {
      const { page, pageSize } = /** @type {{ page: number, pageSize: number }} */ (request.query);
      const all = await app.data.orders.listForUser(request.user.sub);
      const start = (page - 1) * pageSize;
      return {
        items: all.slice(start, start + pageSize),
        page,
        pageSize,
        hasMore: all.length > start + pageSize,
      };
    },
  );

  app.get(
    '/api/orders/:id',
    {
      preHandler: app.authenticate,
      schema: {
        tags: ['orders'],
        security,
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string', minLength: 1, maxLength: 64 } },
        },
        response: { 200: orderSchema, ...errorResponses },
      },
    },
    async (request) => {
      const { id } = /** @type {{ id: string }} */ (request.params);
      // A malformed id and someone else's order both look like "not found", so ownership is never revealed.
      const order = OBJECT_ID.test(id) ? await app.data.orders.get(request.user.sub, id) : null;
      if (!order) throw new AppError('NOT_FOUND', 404, 'Order not found');
      return order;
    },
  );
}
