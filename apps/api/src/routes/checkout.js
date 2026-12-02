// @ts-check
// Route group: POST /api/checkout. Mock payment, then one transactional order placement in the data layer.
import { AppError } from '../errors.js';
import { addressSchema, errorSchema, errorResponses, orderSchema } from '../schemas.js';

/** The one card number the mock payment provider declines, so the failure path can be tested. */
export const DECLINED_CARD = '4000000000000002';

/**
 * @param {import('fastify').FastifyInstance} app
 * @returns {Promise<void>}
 */
export default async function routes(app) {
  app.post(
    '/api/checkout',
    {
      preHandler: app.authenticate,
      schema: {
        tags: ['checkout'],
        security: [{ bearerAuth: [] }],
        body: {
          type: 'object',
          required: ['shippingAddress', 'payment'],
          additionalProperties: false,
          properties: {
            shippingAddress: addressSchema,
            payment: {
              type: 'object',
              required: ['method', 'cardNumber'],
              additionalProperties: false,
              properties: {
                method: { type: 'string', enum: ['mock'] },
                cardNumber: { type: 'string', pattern: '^[0-9]{12,19}$' },
              },
            },
          },
        },
        response: { 201: orderSchema, ...errorResponses, 402: errorSchema },
      },
    },
    async (request, reply) => {
      const { shippingAddress, payment } =
        /** @type {{ shippingAddress: import('@poc/data-layer-core').Address, payment: { cardNumber: string } }} */ (
          request.body
        );
      // Payment comes before the order so a declined card never touches stock. The card number is used here only
      // and is neither stored nor logged.
      if (payment.cardNumber === DECLINED_CARD)
        throw new AppError('PAYMENT_DECLINED', 402, 'The card was declined');
      const order = await app.data.orders.placeFromCart(request.user.sub, shippingAddress);
      return reply.code(201).send(order);
    },
  );
}
