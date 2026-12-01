// @ts-check
// Maps one raw CSV row to the canonical product document used by both databases.
// Deterministic: the same row always yields the same document, including _id and stock.
import { createHash } from 'node:crypto';

/**
 * Raw row from data/product_data.csv, keyed by header name.
 * @typedef {{ asin: string, title: string, imgUrl: string, productURL: string, stars: string,
 *   reviews: string, price: string, isBestSeller: string, boughtInLastMonth: string,
 *   categoryName: string }} CsvRow
 */

/**
 * Canonical product as stored in both databases (embedding fields are added later by the embedder).
 * @typedef {object} Product
 * @property {string} _id Amazon ASIN, never an ObjectId, so IDs match across databases.
 * @property {string} name
 * @property {string} description Copy of the title: the CSV has no description column.
 * @property {string} category Display name.
 * @property {string} categorySlug
 * @property {number} priceMinor Integer pence.
 * @property {string} currency
 * @property {string} imageUrl
 * @property {number} [rating] Omitted when the product has no ratings.
 * @property {number} stock Synthetic, derived from a hash of the ASIN.
 * @property {{ productUrl: string, reviews: number, isBestSeller: boolean, boughtInLastMonth: number }} attributes
 * @property {Date} createdAt
 * @property {Date} updatedAt
 */

export const CURRENCY = 'GBP';
export const MAX_SYNTHETIC_STOCK = 500;

// Fixed so mapping stays deterministic. Matches the CSV file's modification date.
const FIXED_TIMESTAMP = '2024-03-27T00:00:00.000Z';

/**
 * Turn a category display name into a URL-safe slug.
 * "Hi-Fi Speakers" becomes "hi-fi-speakers"; "Sports & Outdoors" becomes "sports-and-outdoors".
 * @param {string} name Category display name.
 * @returns {string} Lowercase slug with single hyphens.
 */
export function slugify(name) {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Derive a stable stock level from the ASIN so repeated loads match and checkout has stock to sell.
 * @param {string} asin Product ID.
 * @returns {number} Integer from 0 to MAX_SYNTHETIC_STOCK.
 */
export function syntheticStock(asin) {
  const digest = createHash('sha256').update(asin).digest();
  return digest.readUInt32BE(0) % (MAX_SYNTHETIC_STOCK + 1);
}

/**
 * Convert a price string in pounds to integer pence.
 * @param {string} price For example "21.99" or "139.0".
 * @returns {number} Pence, or NaN when the input is not a number.
 */
export function toMinorUnits(price) {
  const pounds = Number(price);
  return Number.isFinite(pounds) ? Math.round(pounds * 100) : NaN;
}

/**
 * Parse a non-negative integer count, treating anything else as zero.
 * @param {string} value
 * @returns {number}
 */
function toCount(value) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Map one CSV row to a canonical product.
 * @param {CsvRow} row Parsed CSV row.
 * @returns {Product} Product document. Call validateProduct before inserting it.
 */
export function mapRow(row) {
  const asin = row.asin.trim();
  const category = row.categoryName.trim();
  const rating = Number(row.stars);

  /** @type {Product} */
  const product = {
    _id: asin,
    name: row.title.trim(),
    description: row.title.trim(),
    category,
    categorySlug: slugify(category),
    priceMinor: toMinorUnits(row.price),
    currency: CURRENCY,
    imageUrl: row.imgUrl.trim(),
    stock: syntheticStock(asin),
    attributes: {
      productUrl: row.productURL.trim(),
      reviews: toCount(row.reviews),
      isBestSeller: row.isBestSeller.trim().toLowerCase() === 'true',
      boughtInLastMonth: toCount(row.boughtInLastMonth),
    },
    createdAt: new Date(FIXED_TIMESTAMP),
    updatedAt: new Date(FIXED_TIMESTAMP),
  };
  if (Number.isFinite(rating) && rating > 0) product.rating = rating;
  return product;
}

/**
 * Check a mapped product is fit to insert.
 * @param {Product} product Output of mapRow.
 * @returns {string | null} A short rejection reason, or null when the product is valid.
 */
export function validateProduct(product) {
  if (!product._id) return 'missing asin';
  if (!product.name) return 'missing title';
  if (!product.category || !product.categorySlug) return 'missing category';
  if (!Number.isInteger(product.priceMinor) || product.priceMinor <= 0) return 'price not positive';
  return null;
}

/**
 * Restore Date fields on a product read back from the NDJSON cache.
 * @param {Omit<Product, 'createdAt' | 'updatedAt'> & { createdAt: string, updatedAt: string }} json Parsed cache line.
 * @returns {Product} Product with real Date objects.
 */
export function reviveProduct(json) {
  return { ...json, createdAt: new Date(json.createdAt), updatedAt: new Date(json.updatedAt) };
}
