// @ts-check
// Translates client-facing filter and update objects into database filters and updates.
// Nothing client-supplied reaches the driver as-is: fields are whitelisted, types are checked and any key that
// starts with "$" is rejected, so operators cannot be injected.
import { slugify } from '@poc/shared';
import { DataLayerError } from './errors.js';

const FILTER_KEYS = new Set([
  'category',
  'brand',
  'minPriceMinor',
  'maxPriceMinor',
  'inStock',
  'ids',
]);
const SET_KEYS = new Set([
  'name',
  'description',
  'brand',
  'category',
  'subCategory',
  'priceMinor',
  'currency',
  'imageUrl',
  'rating',
  'stock',
  'attributes',
]);
/** Fields that feed the embedding text or the text index. Changing one marks the embedding stale. */
export const SEARCH_AFFECTING_FIELDS = Object.freeze(['name', 'description', 'brand', 'category']);
const MAX_IDS = 1000;
const MAX_ATTRIBUTE_KEY = 64;
const MAX_STRING = 4000;

/**
 * Whether a value is a plain object (not an array, null or class instance).
 * @param {unknown} v
 * @returns {v is Record<string, unknown>}
 */
function isPlainObject(v) {
  return (
    typeof v === 'object' &&
    v !== null &&
    !Array.isArray(v) &&
    Object.getPrototypeOf(v) === Object.prototype
  );
}

/**
 * Throw when an object (at any depth) has a key starting with "$" or containing a dot.
 * @param {unknown} value
 * @param {string} path For the error message.
 * @returns {void}
 * @throws {DataLayerError} VALIDATION.
 */
export function assertNoOperatorKeys(value, path = 'value') {
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertNoOperatorKeys(v, `${path}[${i}]`));
  } else if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (k.startsWith('$'))
        throw new DataLayerError('VALIDATION', `${path}: keys starting with "$" are not allowed`);
      if (k.includes('.'))
        throw new DataLayerError('VALIDATION', `${path}: keys containing "." are not allowed`);
      assertNoOperatorKeys(v, `${path}.${k}`);
    }
  }
}

/**
 * @param {unknown} v
 * @param {string} name
 * @returns {string}
 * @throws {DataLayerError} VALIDATION when not a non-empty string.
 */
function str(v, name) {
  if (typeof v !== 'string' || v.trim() === '' || v.length > MAX_STRING) {
    throw new DataLayerError('VALIDATION', `${name} must be a non-empty string`);
  }
  return v;
}

/**
 * @param {unknown} v
 * @param {string} name
 * @param {{ min: number, integer?: boolean, max?: number }} rule
 * @returns {number}
 * @throws {DataLayerError} VALIDATION.
 */
function num(v, name, { min, integer = false, max = Infinity }) {
  if (
    typeof v !== 'number' ||
    !Number.isFinite(v) ||
    v < min ||
    v > max ||
    (integer && !Number.isInteger(v))
  ) {
    throw new DataLayerError(
      'VALIDATION',
      `${name} must be ${integer ? 'an integer' : 'a number'} from ${min}${max < Infinity ? ` to ${max}` : ''}`,
    );
  }
  return v;
}

/**
 * Build a database filter for products.
 * @param {import('./types.js').ProductFilter} [filter]
 * @returns {Record<string, unknown>} A filter using only the operators this module chooses.
 * @throws {DataLayerError} VALIDATION for unknown fields, wrong types or keys starting with "$".
 */
export function buildProductQuery(filter = {}) {
  if (!isPlainObject(filter)) throw new DataLayerError('VALIDATION', 'filter must be an object');
  assertNoOperatorKeys(filter, 'filter');
  for (const key of Object.keys(filter)) {
    if (!FILTER_KEYS.has(key))
      throw new DataLayerError('VALIDATION', `filter.${key} is not a supported filter`);
  }
  /** @type {Record<string, any>} */
  const query = {};
  if (filter.category !== undefined) query.categorySlug = str(filter.category, 'filter.category');
  if (filter.brand !== undefined) query.brand = str(filter.brand, 'filter.brand');
  if (filter.minPriceMinor !== undefined || filter.maxPriceMinor !== undefined) {
    query.priceMinor = {};
    if (filter.minPriceMinor !== undefined)
      query.priceMinor.$gte = num(filter.minPriceMinor, 'filter.minPriceMinor', {
        min: 0,
        integer: true,
      });
    if (filter.maxPriceMinor !== undefined)
      query.priceMinor.$lte = num(filter.maxPriceMinor, 'filter.maxPriceMinor', {
        min: 0,
        integer: true,
      });
  }
  if (filter.inStock !== undefined) {
    if (typeof filter.inStock !== 'boolean')
      throw new DataLayerError('VALIDATION', 'filter.inStock must be a boolean');
    query.stock = filter.inStock ? { $gt: 0 } : { $lte: 0 };
  }
  if (filter.ids !== undefined) {
    if (!Array.isArray(filter.ids) || filter.ids.length > MAX_IDS) {
      throw new DataLayerError(
        'VALIDATION',
        `filter.ids must be an array of at most ${MAX_IDS} ids`,
      );
    }
    query._id = { $in: filter.ids.map((id) => str(id, 'filter.ids[]')) };
  }
  return query;
}

/**
 * Whether a filter selects nothing in particular (used to refuse bulk updates of every product).
 * @param {import('./types.js').ProductFilter} [filter]
 * @returns {boolean}
 */
export function isEmptyFilter(filter) {
  return !filter || Object.values(filter).every((v) => v === undefined);
}

const SORTS = {
  priceAsc: { priceMinor: 1, _id: 1 },
  priceDesc: { priceMinor: -1, _id: 1 },
  nameAsc: { name: 1, _id: 1 },
  newest: { createdAt: -1, _id: 1 },
};

/**
 * Sort specification. `_id` is the tie-breaker so pages never overlap or skip.
 * @param {string} [sort] One of priceAsc, priceDesc, nameAsc, newest. Default nameAsc.
 * @returns {Record<string, 1 | -1>}
 * @throws {DataLayerError} VALIDATION for an unknown sort.
 */
export function buildProductSort(sort = 'nameAsc') {
  const spec = /** @type {Record<string, Record<string, 1 | -1>>} */ (SORTS)[sort];
  if (!spec)
    throw new DataLayerError('VALIDATION', `sort must be one of ${Object.keys(SORTS).join(', ')}`);
  return spec;
}

/**
 * Clamp paging inputs. pageSize is capped at 100.
 * @param {{ page?: number, pageSize?: number }} [options]
 * @returns {{ page: number, pageSize: number, skip: number }}
 * @throws {DataLayerError} VALIDATION for non-integers or values below 1.
 */
export function normalizePaging({ page = 1, pageSize = 20 } = {}) {
  num(page, 'page', { min: 1, integer: true });
  num(pageSize, 'pageSize', { min: 1, integer: true });
  const size = Math.min(pageSize, 100);
  return { page, pageSize: size, skip: (page - 1) * size };
}

/**
 * Validate and normalise changes to a product.
 * - `set` fields are whitelisted and type-checked. `attributes` entries are merged key by key.
 * - `inc` may only change `stock`.
 * - Changing name, description, brand or category sets `embeddingStale: true`. `updatedAt` is always set.
 * - Changing `category` also sets `categorySlug`.
 * @param {import('./types.js').ProductChanges} changes
 * @param {Date} [now] Replaceable for tests.
 * @returns {{ $set: Record<string, unknown>, $inc?: Record<string, number> }} A database update document.
 * @throws {DataLayerError} VALIDATION for empty changes, unknown fields, bad types or keys starting with "$".
 */
export function buildProductUpdate(changes, now = new Date()) {
  if (!isPlainObject(changes)) throw new DataLayerError('VALIDATION', 'changes must be an object');
  assertNoOperatorKeys(changes, 'changes');
  for (const key of Object.keys(changes)) {
    if (key !== 'set' && key !== 'inc')
      throw new DataLayerError('VALIDATION', `changes.${key} is not supported; use "set" or "inc"`);
  }
  const set = changes.set ?? {};
  const inc = changes.inc ?? {};
  if (!isPlainObject(set) || !isPlainObject(inc))
    throw new DataLayerError('VALIDATION', 'set and inc must be objects');
  if (Object.keys(set).length === 0 && Object.keys(inc).length === 0) {
    throw new DataLayerError('VALIDATION', 'changes must set or increment at least one field');
  }

  /** @type {Record<string, unknown>} */
  const $set = {};
  for (const [key, value] of Object.entries(set)) {
    if (!SET_KEYS.has(key)) throw new DataLayerError('VALIDATION', `set.${key} cannot be changed`);
    if (key === 'priceMinor') $set[key] = num(value, 'set.priceMinor', { min: 1, integer: true });
    else if (key === 'stock') $set[key] = num(value, 'set.stock', { min: 0, integer: true });
    else if (key === 'rating') $set[key] = num(value, 'set.rating', { min: 0, max: 5 });
    else if (key === 'attributes') {
      if (!isPlainObject(value) || Object.keys(value).length === 0) {
        throw new DataLayerError('VALIDATION', 'set.attributes must be a non-empty object');
      }
      for (const [attr, attrValue] of Object.entries(value)) {
        if (attr === '' || attr.length > MAX_ATTRIBUTE_KEY)
          throw new DataLayerError('VALIDATION', 'attribute names must be 1 to 64 characters');
        if (
          !['string', 'number', 'boolean'].includes(typeof attrValue) ||
          (typeof attrValue === 'number' && !Number.isFinite(attrValue))
        ) {
          throw new DataLayerError(
            'VALIDATION',
            `set.attributes.${attr} must be a string, number or boolean`,
          );
        }
        $set[`attributes.${attr}`] = attrValue;
      }
    } else $set[key] = str(value, `set.${key}`);
  }
  if ($set.category !== undefined) {
    const slug = slugify(String($set.category));
    if (slug === '')
      throw new DataLayerError('VALIDATION', 'set.category must contain letters or digits');
    $set.categorySlug = slug;
  }
  if (SEARCH_AFFECTING_FIELDS.some((f) => f in set)) $set.embeddingStale = true;
  $set.updatedAt = now;

  /** @type {{ $set: Record<string, unknown>, $inc?: Record<string, number> }} */
  const update = { $set };
  for (const key of Object.keys(inc)) {
    if (key !== 'stock') throw new DataLayerError('VALIDATION', `inc.${key} cannot be incremented`);
  }
  if (inc.stock !== undefined) {
    if ('stock' in set)
      throw new DataLayerError('VALIDATION', 'stock cannot be both set and incremented');
    update.$inc = { stock: num(inc.stock, 'inc.stock', { min: -1_000_000, integer: true }) };
  }
  return update;
}

/**
 * Validate and normalise a new product. Only whitelisted fields are kept; embedding fields cannot be supplied.
 * Defaults: currency GBP, stock 0, categorySlug from category, createdAt and updatedAt now.
 * @param {Record<string, unknown>} input
 * @param {Date} [now] Replaceable for tests.
 * @returns {import('./types.js').Product}
 * @throws {DataLayerError} VALIDATION for a missing or invalid field or a key starting with "$".
 */
export function buildNewProduct(input, now = new Date()) {
  if (!isPlainObject(input)) throw new DataLayerError('VALIDATION', 'product must be an object');
  assertNoOperatorKeys(input, 'product');
  for (const key of Object.keys(input)) {
    if (key !== '_id' && !SET_KEYS.has(key))
      throw new DataLayerError('VALIDATION', `product.${key} is not a supported field`);
  }
  const category = str(input.category, 'product.category');
  const categorySlug = slugify(category);
  if (categorySlug === '')
    throw new DataLayerError('VALIDATION', 'product.category must contain letters or digits');
  /** @type {Record<string, any>} */
  const product = {
    _id: str(input._id, 'product._id'),
    name: str(input.name, 'product.name'),
    category,
    categorySlug,
    priceMinor: num(input.priceMinor, 'product.priceMinor', { min: 1, integer: true }),
    currency: input.currency === undefined ? 'GBP' : str(input.currency, 'product.currency'),
    stock:
      input.stock === undefined ? 0 : num(input.stock, 'product.stock', { min: 0, integer: true }),
    createdAt: now,
    updatedAt: now,
  };
  for (const key of ['description', 'brand', 'subCategory', 'imageUrl']) {
    if (input[key] !== undefined) product[key] = str(input[key], `product.${key}`);
  }
  if (input.rating !== undefined)
    product.rating = num(input.rating, 'product.rating', { min: 0, max: 5 });
  if (input.attributes !== undefined) {
    if (!isPlainObject(input.attributes))
      throw new DataLayerError('VALIDATION', 'product.attributes must be an object');
    for (const [k, v] of Object.entries(input.attributes)) {
      if (!['string', 'number', 'boolean'].includes(typeof v))
        throw new DataLayerError(
          'VALIDATION',
          `product.attributes.${k} must be a string, number or boolean`,
        );
    }
    product.attributes = { ...input.attributes };
  }
  return /** @type {import('./types.js').Product} */ (product);
}
