// @ts-check
// Shipping rule shared by every data layer, so an order totals the same on both databases.

/** Orders of at least this subtotal (pence) ship free. */
export const FREE_SHIPPING_THRESHOLD_MINOR = 5000;
/** Flat shipping charge (pence) below the threshold. */
export const FLAT_SHIPPING_MINOR = 399;
export const MAX_CART_QUANTITY = 99;

/**
 * Shipping charge for a subtotal.
 * @param {number} subtotalMinor Integer pence.
 * @returns {number} Integer pence.
 */
export function computeShippingMinor(subtotalMinor) {
  return subtotalMinor >= FREE_SHIPPING_THRESHOLD_MINOR || subtotalMinor === 0
    ? 0
    : FLAT_SHIPPING_MINOR;
}
