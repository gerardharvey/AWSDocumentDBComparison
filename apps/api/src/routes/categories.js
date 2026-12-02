// @ts-check
// Route group: categories. Lists every category with its product count.
import { errorResponses } from '../schemas.js';

/**
 * @param {import('fastify').FastifyInstance} app
 * @returns {Promise<void>}
 */
export default async function routes(app) {
  app.get(
    '/api/categories',
    {
      schema: {
        tags: ['categories'],
        summary: 'All categories with product counts',
        response: {
          200: {
            type: 'object',
            required: ['items'],
            properties: {
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['_id', 'name', 'productCount'],
                  properties: {
                    _id: { type: 'string', description: 'URL-safe slug' },
                    name: { type: 'string' },
                    productCount: { type: 'integer' },
                  },
                },
              },
            },
          },
          ...errorResponses,
        },
      },
    },
    async () => ({ items: await app.data.categories.list() }),
  );
}
