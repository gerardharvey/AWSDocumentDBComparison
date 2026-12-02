// @ts-check
// Route group: products-read. Filtered, paginated product list and product details.
import { AppError } from '../errors.js';
import { errorResponses, pageOf, productSchema } from '../schemas.js';

/**
 * @param {import('fastify').FastifyInstance} app
 * @returns {Promise<void>}
 */
export default async function routes(app) {
  app.get(
    '/api/products',
    {
      schema: {
        tags: ['products'],
        summary: 'Filtered, paginated product list',
        querystring: {
          type: 'object',
          properties: {
            category: {
              type: 'string',
              minLength: 1,
              maxLength: 200,
              description: 'Category slug',
            },
            brand: { type: 'string', minLength: 1, maxLength: 200 },
            minPrice: { type: 'integer', minimum: 0, description: 'Minimum price in pence' },
            maxPrice: { type: 'integer', minimum: 0, description: 'Maximum price in pence' },
            inStock: { type: 'boolean' },
            page: { type: 'integer', minimum: 1, default: 1 },
            pageSize: { type: 'integer', minimum: 1, default: 20, description: 'Capped at 100' },
            sort: {
              type: 'string',
              enum: ['priceAsc', 'priceDesc', 'nameAsc', 'newest'],
              default: 'nameAsc',
            },
          },
        },
        response: { 200: pageOf(productSchema), ...errorResponses },
      },
    },
    async (request) => {
      const q = /** @type {any} */ (request.query);
      /** @type {import('@poc/data-layer-core').ProductFilter} */
      const filter = {};
      if (q.category !== undefined) filter.category = q.category;
      if (q.brand !== undefined) filter.brand = q.brand;
      if (q.minPrice !== undefined) filter.minPriceMinor = q.minPrice;
      if (q.maxPrice !== undefined) filter.maxPriceMinor = q.maxPrice;
      if (q.inStock !== undefined) filter.inStock = q.inStock;
      return app.data.products.find(filter, { page: q.page, pageSize: q.pageSize, sort: q.sort });
    },
  );

  app.get(
    '/api/products/:id',
    {
      schema: {
        tags: ['products'],
        summary: 'Product details (every field except the embedding)',
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string', minLength: 1, maxLength: 200 } },
        },
        response: { 200: productSchema, ...errorResponses },
      },
    },
    async (request) => {
      const { id } = /** @type {{ id: string }} */ (request.params);
      const product = await app.data.products.findById(id);
      if (!product) throw new AppError('NOT_FOUND', 404, 'Product not found');
      return product;
    },
  );
}
