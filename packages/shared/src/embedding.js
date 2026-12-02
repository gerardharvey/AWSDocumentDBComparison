// @ts-check
// Decides which products get embeddings and builds the text that is embedded. Both are deterministic,
// so the same product always yields the same text and hash, and the embedding cache stays valid between runs.
import { createHash } from 'node:crypto';
import { Double } from 'mongodb';

/**
 * Attribute keys left out of the embedded text. URLs add tokens without adding meaning.
 */
const EXCLUDED_ATTRIBUTES = new Set(['productUrl']);

/**
 * Subset of a product the embedding helpers read.
 * @typedef {object} EmbeddableProduct
 * @property {string} _id
 * @property {string} name
 * @property {string} [description]
 * @property {string} [brand]
 * @property {string} category
 * @property {string} [subCategory]
 * @property {number} [rating]
 * @property {Record<string, unknown>} [attributes]
 */

/**
 * Whether a product is in the embedding subset: rated at or above minRating with at least minReviews reviews.
 * Products without a rating never qualify, because a missing rating means "no ratings yet".
 * @param {EmbeddableProduct} product
 * @param {{ minRating: number, minReviews: number }} rule
 * @returns {boolean}
 */
export function isEmbeddable(product, { minRating, minReviews }) {
  if (typeof product.rating !== 'number' || product.rating < minRating) return false;
  const reviews = Number(product.attributes?.reviews ?? 0);
  return Number.isFinite(reviews) && reviews >= minReviews;
}

/**
 * Build the text sent to the embedding model:
 * `Name: …\nBrand: …\nCategory: … > …\nDescription: …\nAttributes: k: v; …`.
 * Brand and sub-category lines are left out when empty. The description line is left out when it only repeats
 * the name (the CSV has no description column, so the loader copies the title into it). Attributes are sorted
 * by key and skip URLs.
 * @param {EmbeddableProduct} product
 * @returns {string} The text to embed.
 */
export function buildEmbeddingText(product) {
  const lines = [`Name: ${product.name}`];
  if (product.brand) lines.push(`Brand: ${product.brand}`);
  lines.push(
    `Category: ${product.subCategory ? `${product.category} > ${product.subCategory}` : product.category}`,
  );
  if (product.description && product.description !== product.name) {
    lines.push(`Description: ${product.description}`);
  }
  const attributes = Object.entries(product.attributes ?? {})
    .filter(([key]) => !EXCLUDED_ATTRIBUTES.has(key))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}: ${String(value)}`);
  if (attributes.length > 0) lines.push(`Attributes: ${attributes.join('; ')}`);
  return lines.join('\n');
}

/**
 * Fingerprint of an embedding input: SHA-256 of model, dimension and text, so a change to any of them
 * invalidates the cached vector.
 * @param {string} model
 * @param {number} dimension
 * @param {string} text
 * @returns {string} Lowercase hex digest.
 */
export function computeEmbeddingHash(model, dimension, text) {
  return createHash('sha256').update(`${model}\n${dimension}\n${text}`).digest('hex');
}

/**
 * Make a vector safe to store: every whole-number element becomes a BSON double.
 * The MongoDB driver writes integer-valued JavaScript numbers (0, 1, -1) as Int32, which leaves a mixed
 * int/double array that DocumentDB's vector index rejects ("Invalid type for vector"). Use this for every vector
 * written to, or sent as a query to, the database.
 * @param {number[]} vector
 * @returns {(number | import('mongodb').Double)[]} A copy; non-integer elements are unchanged.
 */
export function asBsonDoubles(vector) {
  return vector.map((v) => (Number.isInteger(v) ? new Double(v) : v));
}
