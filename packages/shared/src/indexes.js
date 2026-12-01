// @ts-check
// Secondary indexes on products that are identical on both databases (the text and vector indexes come from the embedder).

/**
 * @typedef {{ key: Record<string, 1 | -1>, name: string }} IndexSpec
 */

/** @type {IndexSpec[]} */
const productIndexes = [
  { key: { categorySlug: 1, priceMinor: 1 }, name: 'categorySlug_1_priceMinor_1' },
  { key: { categorySlug: 1, name: 1 }, name: 'categorySlug_1_name_1' },
  { key: { brand: 1 }, name: 'brand_1' },
];

export const PRODUCT_INDEXES = Object.freeze(productIndexes);
