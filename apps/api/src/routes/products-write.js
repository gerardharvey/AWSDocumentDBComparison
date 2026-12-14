// @ts-check
// Route group: products-write (admin only). Create, partial update and bulk update of products.
import { AppError } from '../errors.js';
import { rejectOperatorKeys } from '../guards.js';
import { errorResponses, productSchema } from '../schemas.js';

// Attribute values are checked by the data layer (string, number or boolean only). They are left untyped here
// because a union type would make Ajv coerce a boolean or number into a string.
const scalar = {};
const str = { type: 'string', minLength: 1, maxLength: 4000 };

/** Fields an admin may set on an existing product. */
const writableProperties = {
  name: str,
  description: str,
  brand: str,
  category: str,
  subCategory: str,
  priceMinor: { type: 'integer', minimum: 1 },
  currency: { type: 'string', minLength: 3, maxLength: 3 },
  imageUrl: str,
  rating: { type: 'number', minimum: 0, maximum: 5 },
  stock: { type: 'integer', minimum: 0 },
  attributes: { type: 'object', additionalProperties: scalar },
};

const changesSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    set: {
      type: 'object',
      additionalProperties: false,
      minProperties: 1,
      properties: writableProperties,
    },
    inc: {
      type: 'object',
      additionalProperties: false,
      minProperties: 1,
      properties: { stock: { type: 'integer', minimum: -1000000, maximum: 1000000 } },
    },
  },
};

const security = [{ bearerAuth: [] }];
// Authentication runs before validation, so a request without a token gets 401 whatever its body looks like.
const preValidation = (/** @type {import('fastify').FastifyInstance} */ app) => [
  app.requireAdmin,
  rejectOperatorKeys,
];

/**
 * @param {import('fastify').FastifyInstance} app
 * @returns {Promise<void>}
 */
export default async function routes(app) {
  app.post(
    '/api/products',
    {
      preValidation: preValidation(app),
      schema: {
        tags: ['products'],
        summary: 'Create a product (admin)',
        security,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['_id', 'name', 'category', 'priceMinor'],
          properties: {
            _id: { type: 'string', minLength: 1, maxLength: 200 },
            ...writableProperties,
          },
        },
        response: { 201: productSchema, ...errorResponses },
      },
    },
    async (request, reply) => {
      const product = await app.data.products.insertOne(/** @type {any} */ (request.body));
      return reply
        .code(201)
        .header('Location', `/api/products/${encodeURIComponent(product._id)}`)
        .send(product);
    },
  );

  app.patch(
    '/api/products/:id',
    {
      preValidation: preValidation(app),
      schema: {
        tags: ['products'],
        summary: 'Partial update of one product (admin)',
        security,
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string', minLength: 1, maxLength: 200 } },
        },
        body: changesSchema,
        response: { 200: productSchema, ...errorResponses },
      },
    },
    async (request) => {
      const { id } = /** @type {{ id: string }} */ (request.params);
      const product = await app.data.products.updateOne(id, /** @type {any} */ (request.body));
      if (!product) throw new AppError('NOT_FOUND', 404, 'Product not found');
      return product;
    },
  );

  app.patch(
    '/api/products',
    {
      preValidation: preValidation(app),
      schema: {
        tags: ['products'],
        summary:
          'Bulk update every product matching a filter (admin). An empty filter is rejected.',
        security,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['filter', 'changes'],
          properties: {
            filter: {
              type: 'object',
              additionalProperties: false,
              minProperties: 1,
              properties: {
                category: {
                  type: 'string',
                  minLength: 1,
                  maxLength: 200,
                  description: 'Category slug',
                },
                brand: str,
                minPriceMinor: { type: 'integer', minimum: 0 },
                maxPriceMinor: { type: 'integer', minimum: 0 },
                inStock: { type: 'boolean' },
                ids: {
                  type: 'array',
                  maxItems: 1000,
                  items: { type: 'string', minLength: 1, maxLength: 200 },
                },
              },
            },
            changes: changesSchema,
          },
        },
        response: {
          200: {
            type: 'object',
            required: ['matched', 'modified'],
            properties: { matched: { type: 'integer' }, modified: { type: 'integer' } },
          },
          ...errorResponses,
        },
      },
    },
    async (request) => {
      const { filter, changes } = /** @type {any} */ (request.body);
      return app.data.products.updateMany(filter, changes);
    },
  );

  app.delete(
    '/api/products/:id',
    {
      preValidation: preValidation(app),
      schema: {
        tags: ['products'],
        summary: 'Delete a product (admin)',
        security,
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string', minLength: 1, maxLength: 200 } },
        },
        response: { 204: { type: 'null' }, ...errorResponses },
      },
    },
    async (request, reply) => {
      const { id } = /** @type {{ id: string }} */ (request.params);
      const deleted = await app.data.products.deleteOne(id);
      if (!deleted) throw new AppError('NOT_FOUND', 404, 'Product not found');
      return reply.code(204).send();
    },
  );
}
