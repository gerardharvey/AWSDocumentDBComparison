// @ts-check
// Route group: the signed-in user's cart (GET, PUT item, DELETE item, DELETE cart).
import { AppError } from '../errors.js';
import { errorResponses } from '../schemas.js';
import { buildCartView, cartViewSchema, MAX_CART_ITEMS } from '../cart-view.js';

const productIdParams = {
  type: 'object',
  required: ['productId'],
  properties: { productId: { type: 'string', minLength: 1, maxLength: 200 } },
};
const security = [{ bearerAuth: [] }];
const responses = { 200: cartViewSchema, ...errorResponses };

/**
 * @param {import('fastify').FastifyInstance} app
 * @returns {Promise<void>}
 */
export default async function routes(app) {
  /** @param {import('fastify').FastifyRequest} request */
  const userId = (request) => request.user.sub;

  app.get(
    '/api/cart',
    { preHandler: app.authenticate, schema: { tags: ['cart'], security, response: responses } },
    async (request) => buildCartView(app, await app.data.carts.get(userId(request))),
  );

  app.put(
    '/api/cart/items/:productId',
    {
      preHandler: app.authenticate,
      schema: {
        tags: ['cart'],
        security,
        params: productIdParams,
        body: {
          type: 'object',
          required: ['quantity'],
          additionalProperties: false,
          properties: { quantity: { type: 'integer', minimum: 0, maximum: 99 } },
        },
        response: responses,
      },
    },
    async (request) => {
      const { productId } = /** @type {{ productId: string }} */ (request.params);
      const { quantity } = /** @type {{ quantity: number }} */ (request.body);
      if (quantity > 0) {
        const current = await app.data.carts.get(userId(request));
        if (
          !current.items.some((i) => i.productId === productId) &&
          current.items.length >= MAX_CART_ITEMS
        ) {
          throw new AppError(
            'VALIDATION',
            400,
            `A cart can hold at most ${MAX_CART_ITEMS} different products`,
          );
        }
      }
      return buildCartView(app, await app.data.carts.setItem(userId(request), productId, quantity));
    },
  );

  app.delete(
    '/api/cart/items/:productId',
    {
      preHandler: app.authenticate,
      schema: { tags: ['cart'], security, params: productIdParams, response: responses },
    },
    async (request) => {
      const { productId } = /** @type {{ productId: string }} */ (request.params);
      return buildCartView(app, await app.data.carts.removeItem(userId(request), productId));
    },
  );

  app.delete(
    '/api/cart',
    { preHandler: app.authenticate, schema: { tags: ['cart'], security, response: responses } },
    async (request) => buildCartView(app, await app.data.carts.clear(userId(request))),
  );
}
