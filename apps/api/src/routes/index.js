// @ts-check
// Registers every route group. Each group lives in its own file so route tests can run on their own.
import health from './health.js';
import categories from './categories.js';
import productsRead from './products-read.js';
import productsSearch from './products-search.js';
import productsWrite from './products-write.js';
import auth from './auth.js';
import me from './me.js';
import cart from './cart.js';
import checkout from './checkout.js';
import orders from './orders.js';

/**
 * @param {import('fastify').FastifyInstance} app
 * @returns {Promise<void>}
 */
export async function registerRoutes(app) {
  // products-search registers /api/products/search/* before the /api/products/:id route in products-read.
  for (const group of [
    health,
    categories,
    productsSearch,
    productsRead,
    productsWrite,
    auth,
    me,
    cart,
    checkout,
    orders,
  ]) {
    await app.register(group);
  }
}
