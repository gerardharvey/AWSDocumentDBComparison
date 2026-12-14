// @ts-check
// Complete in-memory data layer for API unit tests. Text search is naive token matching and vector search is
// brute-force cosine similarity. It uses the same query builders as the real layers, so validation matches.
import { randomBytes } from 'node:crypto';
import { DataLayerError } from './errors.js';
import {
  buildProductQuery,
  buildProductSort,
  buildProductUpdate,
  buildNewProduct,
  normalizePaging,
  isEmptyFilter,
} from './query-builder.js';
import { computeShippingMinor, MAX_CART_QUANTITY } from './pricing.js';
import {
  assertHexId,
  checkLimit,
  checkCategory,
  checkSearchQuery,
  checkVector,
  checkNewUser,
  checkUserChanges,
} from './validation.js';

/**
 * @template T
 * @param {T} value
 * @returns {T}
 */
const clone = (value) => structuredClone(value);

/**
 * Remove the embedding from a stored product.
 * @param {any} doc
 * @returns {import('./types.js').Product}
 */
function publicProduct(doc) {
  const copy = clone(doc);
  for (const key of ['embedding', 'embeddingHash', 'embeddingModel', 'embeddingDim'])
    delete copy[key];
  return copy;
}

/**
 * Whether a stored product matches a filter built by buildProductQuery.
 * @param {any} doc
 * @param {Record<string, any>} q
 * @returns {boolean}
 */
function matches(doc, q) {
  if (q.categorySlug !== undefined && doc.categorySlug !== q.categorySlug) return false;
  if (q.brand !== undefined && doc.brand !== q.brand) return false;
  if (q.priceMinor?.$gte !== undefined && doc.priceMinor < q.priceMinor.$gte) return false;
  if (q.priceMinor?.$lte !== undefined && doc.priceMinor > q.priceMinor.$lte) return false;
  if (q.stock?.$gt !== undefined && !(doc.stock > q.stock.$gt)) return false;
  if (q.stock?.$lte !== undefined && !(doc.stock <= q.stock.$lte)) return false;
  if (q._id?.$in && !q._id.$in.includes(doc._id)) return false;
  return true;
}

/**
 * Apply a $set / $inc update document from buildProductUpdate.
 * @param {any} doc Mutated.
 * @param {{ $set: Record<string, unknown>, $inc?: Record<string, number> }} update
 * @returns {boolean} True when anything changed other than updatedAt.
 */
function applyUpdate(doc, update) {
  let changed = false;
  for (const [key, value] of Object.entries(update.$set)) {
    if (key.startsWith('attributes.')) {
      doc.attributes ??= {};
      const attr = key.slice('attributes.'.length);
      if (doc.attributes[attr] !== value) changed = true;
      doc.attributes[attr] = value;
    } else {
      if (key !== 'updatedAt' && JSON.stringify(doc[key]) !== JSON.stringify(value)) changed = true;
      doc[key] = value;
    }
  }
  for (const [key, by] of Object.entries(update.$inc ?? {})) {
    if (by !== 0) changed = true;
    doc[key] = (doc[key] ?? 0) + by;
  }
  return changed;
}

/**
 * @param {string} text
 * @returns {string[]}
 */
const tokens = (text) =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

const TEXT_WEIGHTS = { name: 10, brand: 5, category: 3, description: 1 };

/**
 * @param {number[]} a
 * @param {number[]} b
 * @returns {number}
 */
function cosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

/**
 * Create an in-memory data layer.
 * Methods are plain properties, so a test can replace one (for example to make it throw) to exercise an error path.
 * @param {object} [seed]
 * @param {any[]} [seed.products] Stored as given; include `embedding` to make vector search work.
 * @param {import('./types.js').Category[]} [seed.categories] Derived from the products when omitted.
 * @param {import('./types.js').User[]} [seed.users]
 * @param {import('./types.js').Cart[]} [seed.carts]
 * @param {import('./types.js').Order[]} [seed.orders]
 * @param {{ name?: 'mongodb' | 'documentdb' }} [options] `name` is what describe() reports (default "mongodb").
 * @returns {import('./types.js').DataLayer & { _state: { products: Map<string, any>, users: Map<string, any>, orders: Map<string, any> } }}
 */
export function createInMemoryDataLayer(seed = {}, options = {}) {
  /** @type {Map<string, any>} */
  const products = new Map((seed.products ?? []).map((p) => [p._id, clone(p)]));
  /** @type {Map<string, any>} */
  const users = new Map((seed.users ?? []).map((u) => [u._id, clone(u)]));
  /** @type {Map<string, any>} */
  const carts = new Map((seed.carts ?? []).map((c) => [c._id, clone(c)]));
  /** @type {Map<string, any>} */
  const orders = new Map((seed.orders ?? []).map((o) => [o._id, clone(o)]));
  /** @type {Map<string, import('./types.js').AuthChallenge>} */
  const challenges = new Map();
  const newId = () => randomBytes(12).toString('hex');

  /** @param {string} userId @returns {import('./types.js').Cart} */
  const cartOf = (userId) =>
    clone(carts.get(assertHexId(userId, 'userId')) ?? { _id: userId, items: [], updatedAt: null });
  /** @param {import('./types.js').Cart} cart */
  const saveCart = (cart) => {
    cart.updatedAt = new Date();
    carts.set(cart._id, clone(cart));
    return clone(cart);
  };
  /**
   * @param {string} categorySlug
   * @returns {any[]}
   */
  const inCategory = (categorySlug) =>
    [...products.values()].filter(
      (p) => categorySlug === undefined || p.categorySlug === categorySlug,
    );

  return {
    _state: { products, users, orders },
    async connect() {},
    async close() {},
    async ping() {
      return { latencyMs: 0 };
    },
    async describe() {
      return { name: options.name ?? 'mongodb', serverVersion: 'in-memory' };
    },
    async ensureIndexes() {},

    products: {
      async findById(id) {
        const doc = products.get(id);
        return doc ? publicProduct(doc) : null;
      },
      async find(filter, opts = {}) {
        const query = buildProductQuery(filter);
        const sort = buildProductSort(opts.sort);
        const { page, pageSize, skip } = normalizePaging(opts);
        const sorted = [...products.values()]
          .filter((p) => matches(p, query))
          .sort((a, b) => {
            for (const [field, dir] of Object.entries(sort)) {
              const av = a[field] instanceof Date ? a[field].getTime() : a[field];
              const bv = b[field] instanceof Date ? b[field].getTime() : b[field];
              if (av < bv) return -dir;
              if (av > bv) return dir;
            }
            return 0;
          });
        const items = sorted.slice(skip, skip + pageSize).map(publicProduct);
        return { items, page, pageSize, hasMore: sorted.length > skip + pageSize };
      },
      async insertOne(input) {
        const product = buildNewProduct(/** @type {any} */ (input));
        if (products.has(product._id))
          throw new DataLayerError('CONFLICT', 'product already exists');
        products.set(product._id, clone(product));
        return publicProduct(product);
      },
      async updateOne(id, changes) {
        const update = buildProductUpdate(changes);
        const doc = products.get(id);
        if (!doc) return null;
        applyUpdate(doc, update);
        return publicProduct(doc);
      },
      async updateMany(filter, changes) {
        if (isEmptyFilter(filter))
          throw new DataLayerError('VALIDATION', 'an empty filter would update every product');
        const query = buildProductQuery(filter);
        const update = buildProductUpdate(changes);
        let matched = 0;
        let modified = 0;
        for (const doc of products.values()) {
          if (!matches(doc, query)) continue;
          matched++;
          if (applyUpdate(doc, update)) modified++;
        }
        return { matched, modified };
      },
      async deleteOne(id) {
        if (!products.has(id)) return false;
        products.delete(id);
        return true;
      },
      async textSearch(query, { limit = 10, category } = {}) {
        const wanted = tokens(checkSearchQuery(query));
        checkLimit(limit, 50);
        checkCategory(category);
        if (wanted.length === 0) return { items: [] };
        const hits = [];
        for (const doc of inCategory(/** @type {string} */ (category))) {
          let score = 0;
          for (const [field, weight] of Object.entries(TEXT_WEIGHTS)) {
            const have = new Set(tokens(String(doc[field] ?? '')));
            for (const t of wanted) if (have.has(t)) score += weight;
          }
          if (score > 0) hits.push({ doc, score });
        }
        hits.sort((a, b) => b.score - a.score || (a.doc._id < b.doc._id ? -1 : 1));
        return {
          items: hits.slice(0, limit).map(({ doc, score }) => ({ ...publicProduct(doc), score })),
        };
      },
      async vectorSearch(vector, { limit = 10, category, candidates } = {}) {
        checkVector(vector, candidates, 150);
        checkLimit(limit, 100);
        checkCategory(category);
        const hits = [];
        for (const doc of inCategory(/** @type {string} */ (category))) {
          if (Array.isArray(doc.embedding) && doc.embedding.length === vector.length) {
            hits.push({ doc, score: cosine(vector, doc.embedding) });
          }
        }
        hits.sort((a, b) => b.score - a.score || (a.doc._id < b.doc._id ? -1 : 1));
        return {
          items: hits.slice(0, limit).map(({ doc, score }) => ({ ...publicProduct(doc), score })),
        };
      },
    },

    categories: {
      async list() {
        if (seed.categories) return clone(seed.categories);
        /** @type {Map<string, import('./types.js').Category>} */
        const byslug = new Map();
        for (const p of products.values()) {
          const c = byslug.get(p.categorySlug) ?? {
            _id: p.categorySlug,
            name: p.category,
            productCount: 0,
          };
          c.productCount++;
          byslug.set(p.categorySlug, c);
        }
        return [...byslug.values()].sort((a, b) => (a._id < b._id ? -1 : 1));
      },
    },

    users: {
      async findByEmail(email) {
        const wanted = String(email).trim().toLowerCase();
        const user = [...users.values()].find((u) => u.email === wanted);
        return user ? clone(user) : null;
      },
      async findById(id) {
        const user = users.get(id);
        return user ? clone(user) : null;
      },
      async create(input) {
        const { email, name, roles, scram } = checkNewUser(input);
        if ([...users.values()].some((u) => u.email === email))
          throw new DataLayerError('CONFLICT', 'email already registered');
        const _id = input._id ?? newId();
        if (users.has(_id)) throw new DataLayerError('CONFLICT', 'user already exists');
        const user = {
          _id,
          email,
          name,
          roles,
          scram,
          addresses: [],
          createdAt: new Date(),
          lastLoginAt: null,
        };
        users.set(_id, clone(user));
        return clone(user);
      },
      async update(id, changes) {
        const valid = checkUserChanges(changes);
        const user = users.get(id);
        if (!user) return null;
        if (valid.name !== undefined) user.name = valid.name;
        if (valid.addresses !== undefined) user.addresses = clone(valid.addresses);
        if (valid.lastLoginAt !== undefined) user.lastLoginAt = valid.lastLoginAt;
        return clone(user);
      },
    },

    carts: {
      async get(userId) {
        return cartOf(userId);
      },
      async setItem(userId, productId, quantity) {
        if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_CART_QUANTITY) {
          throw new DataLayerError(
            'VALIDATION',
            `quantity must be an integer from 0 to ${MAX_CART_QUANTITY}`,
          );
        }
        const cart = cartOf(userId);
        if (quantity === 0) {
          cart.items = cart.items.filter((i) => i.productId !== productId);
          return saveCart(cart);
        }
        if (!products.has(productId)) throw new DataLayerError('NOT_FOUND', 'product not found');
        const existing = cart.items.find((i) => i.productId === productId);
        if (existing) existing.quantity = quantity;
        else cart.items.push({ productId, quantity });
        return saveCart(cart);
      },
      async removeItem(userId, productId) {
        const cart = cartOf(userId);
        cart.items = cart.items.filter((i) => i.productId !== productId);
        return saveCart(cart);
      },
      async clear(userId) {
        return saveCart({ _id: userId, items: [], updatedAt: null });
      },
    },

    orders: {
      async placeFromCart(userId, shippingAddress) {
        const cart = cartOf(userId);
        if (cart.items.length === 0) throw new DataLayerError('VALIDATION', 'cart is empty');
        const short = cart.items
          .filter((i) => (products.get(i.productId)?.stock ?? 0) < i.quantity)
          .map((i) => i.productId);
        if (short.length > 0)
          throw new DataLayerError('INSUFFICIENT_STOCK', 'some items are out of stock', {
            itemIds: short,
          });
        // Every check passed, so nothing below can fail: this is the "transaction".
        const items = cart.items.map((i) => {
          const p = products.get(i.productId);
          p.stock -= i.quantity;
          return {
            productId: i.productId,
            name: p.name,
            priceMinor: p.priceMinor,
            quantity: i.quantity,
          };
        });
        const subtotalMinor = items.reduce((s, i) => s + i.priceMinor * i.quantity, 0);
        const shippingMinor = computeShippingMinor(subtotalMinor);
        const order = {
          _id: newId(),
          userId,
          items,
          subtotalMinor,
          shippingMinor,
          totalMinor: subtotalMinor + shippingMinor,
          currency: products.get(items[0].productId).currency,
          shippingAddress: clone(shippingAddress),
          status: /** @type {const} */ ('placed'),
          createdAt: new Date(),
        };
        orders.set(order._id, clone(order));
        carts.set(userId, { _id: userId, items: [], updatedAt: new Date() });
        return clone(order);
      },
      async listForUser(userId) {
        return [...orders.values()]
          .filter((o) => o.userId === userId)
          .sort((a, b) => b.createdAt - a.createdAt)
          .map(clone);
      },
      async get(userId, orderId) {
        const order = orders.get(orderId);
        return order && order.userId === userId ? clone(order) : null;
      },
    },

    authChallenges: {
      async create(challenge) {
        challenges.set(challenge._id, clone(challenge));
      },
      async consume(id) {
        const challenge = challenges.get(id);
        challenges.delete(id);
        return challenge && challenge.expiresAt.getTime() > Date.now() ? clone(challenge) : null;
      },
    },
  };
}
