// @ts-check
// Reactive application state shared across all components.
import { reactive } from 'vue';

/**
 * @typedef {object} CartItem
 * @property {string} productId
 * @property {number} quantity
 * @property {any} [product] Populated when cart is loaded from the server.
 */

/**
 * @typedef {object} AppUser
 * @property {string} id
 * @property {string} email
 * @property {string} name
 * @property {string[]} roles
 */

/**
 * @typedef {object} AppStore
 * @property {AppUser | null} user
 * @property {string | null} token
 * @property {CartItem[]} cart
 * @property {string | null} dataLayer Active data layer, from /api/health.
 */

export const store = reactive(
  /** @type {AppStore} */ ({
    user: null,
    token: sessionStorage.getItem('token') ?? null,
    cart: [],
    dataLayer: null,
  }),
);

/**
 * Persist user and token after a successful SCRAM login.
 * @param {AppUser} user
 * @param {string} token
 */
export function setSession(user, token) {
  store.user = user;
  store.token = token;
  sessionStorage.setItem('token', token);
}

/** Clear session on logout. */
export function clearSession() {
  store.user = null;
  store.token = null;
  store.cart = [];
  sessionStorage.removeItem('token');
}

/**
 * Read the guest cart from localStorage.
 * @returns {CartItem[]}
 */
export function readGuestCart() {
  try {
    return JSON.parse(localStorage.getItem('guestCart') ?? '[]');
  } catch {
    return [];
  }
}

/**
 * Write the guest cart to localStorage.
 * @param {CartItem[]} items
 */
export function writeGuestCart(items) {
  localStorage.setItem('guestCart', JSON.stringify(items));
}

/** Clear the guest cart from localStorage. */
export function clearGuestCart() {
  localStorage.removeItem('guestCart');
}
