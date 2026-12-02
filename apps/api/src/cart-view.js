// @ts-check
// Builds the cart response: the stored cart priced from the current products, never from anything the client sent.
import { computeShippingMinor } from '@poc/data-layer-core';

/** A cart may hold at most this many distinct products, so pricing it needs a single product lookup. */
export const MAX_CART_ITEMS = 100;

/**
 * Response schema for every cart route.
 */
export const cartViewSchema = {
  type: 'object',
  required: ['items', 'unavailable', 'subtotalMinor', 'shippingMinor', 'totalMinor', 'currency'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['productId', 'name', 'priceMinor', 'quantity', 'lineTotalMinor', 'stock'],
        properties: {
          productId: { type: 'string' },
          name: { type: 'string' },
          priceMinor: { type: 'integer' },
          quantity: { type: 'integer' },
          lineTotalMinor: { type: 'integer' },
          imageUrl: { type: 'string' },
          stock: { type: 'integer' },
        },
      },
    },
    unavailable: { type: 'array', items: { type: 'string' } },
    subtotalMinor: { type: 'integer' },
    shippingMinor: { type: 'integer' },
    totalMinor: { type: 'integer' },
    currency: { type: 'string' },
  },
};

/**
 * Price a cart from the current product records.
 * Items whose product no longer exists are listed in `unavailable` and left out of the totals.
 * @param {import('fastify').FastifyInstance} app
 * @param {import('@poc/data-layer-core').Cart} cart
 * @returns {Promise<{ items: object[], unavailable: string[], subtotalMinor: number, shippingMinor: number, totalMinor: number, currency: string }>}
 * @throws {import('@poc/data-layer-core').DataLayerError} When the product lookup fails.
 */
export async function buildCartView(app, cart) {
  const ids = cart.items.map((i) => i.productId);
  const found =
    ids.length === 0
      ? { items: [] }
      : await app.data.products.find({ ids }, { page: 1, pageSize: MAX_CART_ITEMS });
  const byId = new Map(found.items.map((p) => [p._id, p]));
  const items = [];
  const unavailable = [];
  let subtotalMinor = 0;
  for (const line of cart.items) {
    const product = byId.get(line.productId);
    if (!product) {
      unavailable.push(line.productId);
      continue;
    }
    const lineTotalMinor = product.priceMinor * line.quantity;
    subtotalMinor += lineTotalMinor;
    items.push({
      productId: product._id,
      name: product.name,
      priceMinor: product.priceMinor,
      quantity: line.quantity,
      lineTotalMinor,
      ...(product.imageUrl ? { imageUrl: product.imageUrl } : {}),
      stock: product.stock,
    });
  }
  const shippingMinor = computeShippingMinor(subtotalMinor);
  const currency = found.items[0]?.currency ?? 'GBP';
  return {
    items,
    unavailable,
    subtotalMinor,
    shippingMinor,
    totalMinor: subtotalMinor + shippingMinor,
    currency,
  };
}
