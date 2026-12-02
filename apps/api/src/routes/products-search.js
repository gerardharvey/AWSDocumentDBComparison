// @ts-check
// Route group: products-search. Full-text search (GET) and vector search (POST, by text or by precomputed vector).
import { AppError } from '../errors.js';
import { rejectOperatorKeys } from '../guards.js';
import { errorResponses, errorSchema, productHitSchema } from '../schemas.js';

const VECTOR_DIMENSION = 1024;
const hitsResponse = {
  type: 'object',
  required: ['items'],
  properties: { items: { type: 'array', items: productHitSchema } },
};

/**
 * @param {import('fastify').FastifyInstance} app
 * @returns {Promise<void>}
 */
export default async function routes(app) {
  app.get(
    '/api/products/search/text',
    {
      schema: {
        tags: ['search'],
        summary: 'Full-text search over name, description, brand and category',
        querystring: {
          type: 'object',
          required: ['q'],
          properties: {
            q: { type: 'string', minLength: 1, maxLength: 200 },
            category: {
              type: 'string',
              minLength: 1,
              maxLength: 200,
              description: 'Category slug',
            },
            limit: { type: 'integer', minimum: 1, maximum: 50 },
          },
        },
        response: { 200: hitsResponse, ...errorResponses },
      },
    },
    async (request) => {
      const { q, category, limit } = /** @type {any} */ (request.query);
      return app.data.products.textSearch(q, {
        limit: limit ?? app.config.SEARCH_DEFAULT_LIMIT,
        category,
      });
    },
  );

  app.post(
    '/api/products/search/vector',
    {
      preValidation: [rejectOperatorKeys],
      schema: {
        tags: ['search'],
        summary:
          'Vector search by free text (embedded with Voyage) or by a precomputed 1024-number vector',
        description: 'Send exactly one of `query` or `vector`.',
        body: {
          type: 'object',
          additionalProperties: false,
          anyOf: [{ required: ['query'] }, { required: ['vector'] }],
          properties: {
            query: { type: 'string', minLength: 1, maxLength: 500 },
            vector: {
              type: 'array',
              minItems: VECTOR_DIMENSION,
              maxItems: VECTOR_DIMENSION,
              items: { type: 'number' },
            },
            category: {
              type: 'string',
              minLength: 1,
              maxLength: 200,
              description: 'Category slug',
            },
            limit: { type: 'integer', minimum: 1, maximum: 50 },
          },
        },
        response: { 200: hitsResponse, 502: errorSchema, ...errorResponses },
      },
    },
    async (request) => {
      const { query, vector, category, limit } = /** @type {any} */ (request.body);
      if ((query === undefined) === (vector === undefined)) {
        throw new AppError('VALIDATION', 400, 'Send exactly one of "query" or "vector"');
      }
      let queryVector = vector;
      if (query !== undefined) {
        try {
          queryVector = await app.embedder.embedQuery(query);
        } catch (err) {
          app.log.warn({ err }, 'query embedding failed');
          throw new AppError('EMBEDDING_UNAVAILABLE', 502, 'Could not embed the search query');
        }
      }
      return app.data.products.vectorSearch(queryVector, {
        limit: limit ?? app.config.SEARCH_DEFAULT_LIMIT,
        category,
        candidates: app.config.VECTOR_CANDIDATES,
      });
    },
  );
}
