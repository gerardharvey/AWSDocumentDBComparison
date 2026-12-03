// @ts-check
// Thin fetch wrapper. All API calls go through here; components never call fetch directly.
import { store } from './store.js';

/**
 * @param {string} path
 * @param {RequestInit} [init]
 * @returns {Promise<any>}
 * @throws {Error} When the response is not 2xx; message is the API error code or HTTP status text.
 */
async function request(path, init = {}) {
  const headers = /** @type {Record<string, string>} */ ({
    'Content-Type': 'application/json',
    .../** @type {any} */ (init.headers ?? {}),
  });
  if (store.token) headers['Authorization'] = `Bearer ${store.token}`;
  const res = await fetch(path, { ...init, headers });
  if (!res.ok) {
    let msg = res.statusText;
    try {
      const body = await res.json();
      if (body?.error?.message) msg = body.error.message;
      else if (body?.error?.code) msg = body.error.code;
    } catch {
      // non-JSON error body
    }
    const err = new Error(msg);
    /** @type {any} */ (err).status = res.status;
    throw err;
  }
  if (res.status === 204) return null;
  return res.json();
}

/** @returns {Promise<{ dataLayer: string, serverVersion: string, dbPingMs: number }>} */
export const getHealth = () => request('/api/health');

/** @returns {Promise<{ items: any[] }>} */
export const getCategories = () => request('/api/categories');

/**
 * @param {Record<string, string | number | boolean | undefined>} params
 * @returns {Promise<{ items: any[], page: number, pageSize: number, hasMore: boolean }>}
 */
export function getProducts(params) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '' && v !== null) qs.set(k, String(v));
  }
  return request(`/api/products?${qs}`);
}

/** @param {string} id @returns {Promise<any>} */
export const getProduct = (id) => request(`/api/products/${encodeURIComponent(id)}`);

/**
 * @param {string} q
 * @param {{ category?: string, limit?: number }} [opts]
 * @returns {Promise<{ items: any[] }>}
 */
export function textSearch(q, opts = {}) {
  const qs = new URLSearchParams({ q });
  if (opts.category) qs.set('category', opts.category);
  if (opts.limit) qs.set('limit', String(opts.limit));
  return request(`/api/products/search/text?${qs}`);
}

/**
 * @param {{ query?: string, vector?: number[], category?: string, limit?: number }} body
 * @returns {Promise<{ items: any[] }>}
 */
export const vectorSearch = (body) =>
  request('/api/products/search/vector', { method: 'POST', body: JSON.stringify(body) });

/**
 * @param {{ email: string, password: string, name: string }} body
 * @returns {Promise<void>}
 */
export const register = (body) =>
  request('/api/auth/register', { method: 'POST', body: JSON.stringify(body) });

/**
 * @param {{ email: string, clientNonce: string }} body
 * @returns {Promise<{ challengeId: string, serverNonce: string, salt: string, iterations: number }>}
 */
export const scramStart = (body) =>
  request('/api/auth/scram/start', { method: 'POST', body: JSON.stringify(body) });

/**
 * @param {{ challengeId: string, clientFinalWithoutProof: string, clientProof: string }} body
 * @returns {Promise<{ serverSignature: string, token: string, user: any }>}
 */
export const scramFinish = (body) =>
  request('/api/auth/scram/finish', { method: 'POST', body: JSON.stringify(body) });

/** @returns {Promise<any>} */
export const getMe = () => request('/api/me');

/** @param {{ name?: string, addresses?: any[] }} body @returns {Promise<any>} */
export const updateMe = (body) =>
  request('/api/me', { method: 'PATCH', body: JSON.stringify(body) });

/** @returns {Promise<{ items: any[], subtotalMinor: number, currency: string }>} */
export const getCart = () => request('/api/cart');

/**
 * @param {string} productId
 * @param {number} quantity
 * @returns {Promise<any>}
 */
export const setCartItem = (productId, quantity) =>
  request(`/api/cart/items/${encodeURIComponent(productId)}`, {
    method: 'PUT',
    body: JSON.stringify({ quantity }),
  });

/** @param {string} productId @returns {Promise<any>} */
export const removeCartItem = (productId) =>
  request(`/api/cart/items/${encodeURIComponent(productId)}`, { method: 'DELETE' });

/** @returns {Promise<any>} */
export const clearCart = () => request('/api/cart', { method: 'DELETE' });

/**
 * @param {{ shippingAddress: object, payment: { method: string, cardNumber?: string } }} body
 * @returns {Promise<any>}
 */
export const checkout = (body) =>
  request('/api/checkout', { method: 'POST', body: JSON.stringify(body) });

/** @returns {Promise<{ items: any[] }>} */
export const getOrders = () => request('/api/orders');

/** @param {string} id @returns {Promise<any>} */
export const getOrder = (id) => request(`/api/orders/${encodeURIComponent(id)}`);
