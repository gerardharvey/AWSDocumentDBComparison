// @ts-check
// JSON schemas shared by route files. They drive validation, fast serialisation and the OpenAPI document at /docs.

export const errorSchema = {
  type: 'object',
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message', 'requestId'],
      properties: {
        code: { type: 'string' },
        message: { type: 'string' },
        requestId: { type: 'string' },
        details: { type: 'object', additionalProperties: true },
      },
    },
  },
};

/** Standard error responses to spread into a route's `response` schema. */
export const errorResponses = {
  400: errorSchema,
  401: errorSchema,
  403: errorSchema,
  404: errorSchema,
  409: errorSchema,
  500: errorSchema,
};

export const attributesSchema = {
  type: 'object',
  additionalProperties: { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] },
};

/** A product as returned by reads. There is no `embedding` property, so it can never be serialised. */
export const productSchema = {
  type: 'object',
  required: ['_id', 'name', 'category', 'categorySlug', 'priceMinor', 'currency', 'stock'],
  properties: {
    _id: { type: 'string' },
    name: { type: 'string' },
    description: { type: 'string' },
    brand: { type: 'string' },
    category: { type: 'string' },
    categorySlug: { type: 'string' },
    subCategory: { type: 'string' },
    priceMinor: { type: 'integer' },
    currency: { type: 'string' },
    imageUrl: { type: 'string' },
    rating: { type: 'number' },
    stock: { type: 'integer' },
    attributes: attributesSchema,
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
  },
};

/** A search hit: a product plus a relevance score when the database provides one. */
export const productHitSchema = {
  ...productSchema,
  properties: { ...productSchema.properties, score: { type: 'number' } },
};

/**
 * Response schema for a paged list.
 * @param {object} item Schema of one item.
 * @returns {object}
 */
export function pageOf(item) {
  return {
    type: 'object',
    required: ['items', 'page', 'pageSize', 'hasMore'],
    properties: {
      items: { type: 'array', items: item },
      page: { type: 'integer' },
      pageSize: { type: 'integer' },
      hasMore: { type: 'boolean' },
    },
  };
}

export const addressSchema = {
  type: 'object',
  required: ['name', 'line1', 'city', 'postcode', 'country'],
  additionalProperties: false,
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 200 },
    line1: { type: 'string', minLength: 1, maxLength: 200 },
    line2: { type: 'string', maxLength: 200 },
    city: { type: 'string', minLength: 1, maxLength: 100 },
    postcode: { type: 'string', minLength: 1, maxLength: 20 },
    country: { type: 'string', minLength: 1, maxLength: 100 },
  },
};

export const orderSchema = {
  type: 'object',
  required: [
    '_id',
    'userId',
    'items',
    'subtotalMinor',
    'shippingMinor',
    'totalMinor',
    'currency',
    'shippingAddress',
    'status',
    'createdAt',
  ],
  properties: {
    _id: { type: 'string' },
    userId: { type: 'string' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['productId', 'name', 'priceMinor', 'quantity'],
        properties: {
          productId: { type: 'string' },
          name: { type: 'string' },
          priceMinor: { type: 'integer' },
          quantity: { type: 'integer' },
        },
      },
    },
    subtotalMinor: { type: 'integer' },
    shippingMinor: { type: 'integer' },
    totalMinor: { type: 'integer' },
    currency: { type: 'string' },
    shippingAddress: addressSchema,
    status: { type: 'string' },
    createdAt: { type: 'string', format: 'date-time' },
  },
};
