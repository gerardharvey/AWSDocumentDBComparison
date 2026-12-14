// @ts-check
// Everything the two databases do identically through the MongoDB wire protocol: product CRUD, users, carts,
// orders (one transaction), auth challenges, categories and the secondary indexes. Subclasses supply only
// text search, vector search, search-index creation and the client options (via the settings they are given).
import { MongoClient, ObjectId } from 'mongodb';
import { PRODUCT_INDEXES } from '@poc/shared';
import { DataLayerError, mapDriverError } from './errors.js';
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
  isHexId,
  checkLimit,
  checkCategory,
  checkSearchQuery,
  checkVector,
  checkNewUser,
  checkUserChanges,
} from './validation.js';

/** Fields returned for a product. Listing them (instead of excluding the vector) keeps projections valid on both databases. */
export const PRODUCT_PUBLIC_FIELDS = Object.freeze([
  'name',
  'description',
  'brand',
  'category',
  'categorySlug',
  'subCategory',
  'priceMinor',
  'currency',
  'imageUrl',
  'rating',
  'stock',
  'attributes',
  'createdAt',
  'updatedAt',
  'embeddingStale',
]);

/** Projection that includes `_id` and every public field and nothing else (so never the embedding). */
export const PRODUCT_PROJECTION = Object.freeze(
  Object.fromEntries([['_id', 1], ...PRODUCT_PUBLIC_FIELDS.map((f) => [f, 1])]),
);

/**
 * @typedef {object} MongoApiOptions
 * @property {import('@poc/shared').TargetSettings} settings Connection settings from getTargetSettings.
 * @property {number} [candidates] Default numCandidates / efSearch for vector search. Default 150.
 * @property {number} [dimension] Vector length. Default 1024.
 * @property {number} [indexTimeoutMs] How long ensureIndexes waits for a search index. Default 2 hours.
 */

/**
 * Convert a hex string to an ObjectId.
 * @param {unknown} value
 * @param {string} what
 * @returns {ObjectId}
 * @throws {DataLayerError} VALIDATION when the value is not 24 hex characters.
 */
function toObjectId(value, what) {
  return new ObjectId(assertHexId(value, what));
}

/**
 * @param {unknown} value
 * @returns {ObjectId | null} The ObjectId, or null when the value is not a valid id (so a lookup finds nothing).
 */
function tryObjectId(value) {
  return isHexId(value) ? new ObjectId(value) : null;
}

/**
 * @template {{ _id: any }} T
 * @param {T | null} doc
 * @returns {(Omit<T, '_id'> & { _id: string }) | null}
 */
function withStringId(doc) {
  return doc ? { ...doc, _id: String(doc._id) } : null;
}

/**
 * Base class for the MongoDB and DocumentDB data layers.
 */
export class MongoApiDataLayer {
  /**
   * @param {MongoApiOptions} options
   */
  constructor({
    settings,
    candidates = 150,
    dimension = 1024,
    indexTimeoutMs = 2 * 60 * 60 * 1000,
  }) {
    this.settings = settings;
    this.candidates = candidates;
    this.dimension = dimension;
    this.indexTimeoutMs = indexTimeoutMs;
    this.client = new MongoClient(settings.uri, /** @type {any} */ (settings.clientOptions));

    /** @type {import('./types.js').DataLayer['products']} */
    this.products = {
      findById: (id) => this._run('find product', () => this._findProduct(id)),
      find: (filter, options) =>
        this._run('list products', () => this._findProducts(filter, options)),
      insertOne: (product) => this._run('insert product', () => this._insertProduct(product)),
      updateOne: (id, changes) =>
        this._run('update product', () => this._updateProduct(id, changes)),
      updateMany: (filter, changes) =>
        this._run('update products', () => this._updateProducts(filter, changes)),
      deleteOne: (id) => this._run('delete product', () => this._deleteProduct(id)),
      textSearch: (query, options) =>
        this._run('text search', () => this._textSearchChecked(query, options)),
      vectorSearch: (vector, options) =>
        this._run('vector search', () => this._vectorSearchChecked(vector, options)),
    };
    /** @type {import('./types.js').DataLayer['categories']} */
    this.categories = { list: () => this._run('list categories', () => this._listCategories()) };
    /** @type {import('./types.js').DataLayer['users']} */
    this.users = {
      findByEmail: (email) => this._run('find user', () => this._findUserByEmail(email)),
      findById: (id) => this._run('find user', () => this._findUserById(id)),
      create: (user) => this._run('create user', () => this._createUser(user)),
      update: (id, changes) => this._run('update user', () => this._updateUser(id, changes)),
    };
    /** @type {import('./types.js').DataLayer['carts']} */
    this.carts = {
      get: (userId) => this._run('get cart', () => this._getCart(userId)),
      setItem: (userId, productId, quantity) =>
        this._run('update cart', () => this._setCartItem(userId, productId, quantity)),
      removeItem: (userId, productId) =>
        this._run('update cart', () => this._removeCartItem(userId, productId)),
      clear: (userId) => this._run('clear cart', () => this._clearCart(userId)),
    };
    /** @type {import('./types.js').DataLayer['orders']} */
    this.orders = {
      placeFromCart: (userId, address) =>
        this._run('place order', () => this._placeOrder(userId, address)),
      listForUser: (userId) => this._run('list orders', () => this._listOrders(userId)),
      get: (userId, orderId) => this._run('get order', () => this._getOrder(userId, orderId)),
    };
    /** @type {import('./types.js').DataLayer['authChallenges']} */
    this.authChallenges = {
      create: (challenge) => this._run('create challenge', () => this._createChallenge(challenge)),
      consume: (id) => this._run('consume challenge', () => this._consumeChallenge(id)),
    };
  }

  /** The underlying database, for tests and tooling that need raw access (for example to seed embeddings). */
  get database() {
    return this.client.db(this.settings.dbName);
  }

  /**
   * Run an operation and convert any driver error to a DataLayerError.
   * @template T
   * @param {string} what
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  async _run(what, fn) {
    try {
      return await fn();
    } catch (err) {
      throw mapDriverError(err, what);
    }
  }

  /** @returns {Promise<void>} */
  async connect() {
    await this._run('connect', () => this.client.connect().then(() => undefined));
  }

  /** @returns {Promise<void>} */
  async close() {
    await this.client.close();
  }

  /** @returns {Promise<{ latencyMs: number }>} */
  async ping() {
    return this._run('ping', async () => {
      const start = performance.now();
      await this.database.command({ ping: 1 });
      return { latencyMs: performance.now() - start };
    });
  }

  /** @returns {Promise<{ name: string, serverVersion: string }>} */
  async describe() {
    return this._run('describe', async () => {
      const info = await this.database.admin().command({ buildInfo: 1 });
      return { name: this.settings.name, serverVersion: String(info.version) };
    });
  }

  /**
   * Create the secondary indexes, then the subclass's search indexes.
   * @returns {Promise<void>}
   */
  async ensureIndexes() {
    await this._run('create indexes', async () => {
      const db = this.database;
      await db
        .collection('products')
        .createIndexes(PRODUCT_INDEXES.map((i) => ({ key: i.key, name: i.name })));
      await db.collection('users').createIndex({ email: 1 }, { unique: true, name: 'email_1' });
      await db
        .collection('orders')
        .createIndex({ userId: 1, createdAt: -1 }, { name: 'userId_1_createdAt_-1' });
      await db
        .collection('authChallenges')
        .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'expiresAt_1' });
      await this._ensureSearchIndexes();
    });
  }

  /**
   * Create the text and vector indexes and wait until they can be queried. Subclass responsibility.
   * @returns {Promise<void>}
   */
  async _ensureSearchIndexes() {
    throw new Error('_ensureSearchIndexes is implemented by the subclass');
  }

  /**
   * @param {string} query
   * @param {{ limit: number, category?: string }} options
   * @returns {Promise<{ items: import('./types.js').ProductHit[] }>}
   */
  async _textSearch(query, options) {
    void query;
    void options;
    throw new Error('_textSearch is implemented by the subclass');
  }

  /**
   * @param {number[]} vector
   * @param {{ limit: number, category?: string, candidates: number }} options
   * @returns {Promise<{ items: import('./types.js').ProductHit[] }>}
   */
  async _vectorSearch(vector, options) {
    void vector;
    void options;
    throw new Error('_vectorSearch is implemented by the subclass');
  }

  /**
   * Validate text-search input, then run the subclass search.
   * @param {string} query
   * @param {{ limit?: number, category?: string }} [options]
   */
  async _textSearchChecked(query, { limit = 10, category } = {}) {
    return this._textSearch(checkSearchQuery(query), {
      limit: checkLimit(limit, 50),
      category: checkCategory(category),
    });
  }

  /**
   * Validate vector-search input, then run the subclass search.
   * @param {number[]} vector
   * @param {{ limit?: number, category?: string, candidates?: number }} [options]
   */
  async _vectorSearchChecked(vector, { limit = 10, category, candidates } = {}) {
    const c = checkVector(vector, candidates, this.candidates);
    return this._vectorSearch(vector, {
      limit: checkLimit(limit, 100),
      category: checkCategory(category),
      candidates: c,
    });
  }

  // ---- products ----

  /**
   * @param {string} id
   * @returns {Promise<import('./types.js').Product | null>}
   */
  async _findProduct(id) {
    if (typeof id !== 'string' || id === '') return null;
    return /** @type {any} */ (
      await this.database
        .collection('products')
        .findOne({ _id: /** @type {any} */ (id) }, { projection: PRODUCT_PROJECTION })
    );
  }

  /**
   * @param {import('./types.js').ProductFilter} filter
   * @param {{ page?: number, pageSize?: number, sort?: import('./types.js').ProductSort }} [options]
   * @returns {Promise<import('./types.js').Page>}
   */
  async _findProducts(filter, options = {}) {
    const query = buildProductQuery(filter);
    const sort = buildProductSort(options.sort);
    const { page, pageSize, skip } = normalizePaging(options);
    const docs = await this.database
      .collection('products')
      .find(query, { projection: PRODUCT_PROJECTION })
      .sort(/** @type {any} */ (sort))
      .skip(skip)
      .limit(pageSize + 1)
      .toArray();
    return {
      items: /** @type {any} */ (docs.slice(0, pageSize)),
      page,
      pageSize,
      hasMore: docs.length > pageSize,
    };
  }

  /**
   * @param {any} input
   * @returns {Promise<import('./types.js').Product>}
   */
  async _insertProduct(input) {
    const product = buildNewProduct(input);
    await this.database.collection('products').insertOne(/** @type {any} */ (product));
    return product;
  }

  /**
   * @param {string} id
   * @param {import('./types.js').ProductChanges} changes
   * @returns {Promise<import('./types.js').Product | null>}
   */
  async _updateProduct(id, changes) {
    const update = buildProductUpdate(changes);
    if (typeof id !== 'string' || id === '') return null;
    return /** @type {any} */ (
      await this.database
        .collection('products')
        .findOneAndUpdate({ _id: /** @type {any} */ (id) }, /** @type {any} */ (update), {
          returnDocument: 'after',
          projection: PRODUCT_PROJECTION,
        })
    );
  }

  /**
   * @param {import('./types.js').ProductFilter} filter
   * @param {import('./types.js').ProductChanges} changes
   * @returns {Promise<{ matched: number, modified: number }>}
   */
  async _updateProducts(filter, changes) {
    if (isEmptyFilter(filter))
      throw new DataLayerError('VALIDATION', 'an empty filter would update every product');
    const query = buildProductQuery(filter);
    const update = buildProductUpdate(changes);
    const result = await this.database
      .collection('products')
      .updateMany(query, /** @type {any} */ (update));
    return { matched: result.matchedCount, modified: result.modifiedCount };
  }

  /**
   * @param {string} id
   * @returns {Promise<boolean>} True when the document was deleted, false when it did not exist.
   */
  async _deleteProduct(id) {
    const result = await this.database.collection('products').deleteOne({ _id: id });
    return result.deletedCount > 0;
  }

  /** @returns {Promise<import('./types.js').Category[]>} */
  async _listCategories() {
    const docs = await this.database.collection('categories').find({}).sort({ _id: 1 }).toArray();
    return /** @type {any} */ (
      docs.map((d) => ({ _id: d._id, name: d.name, productCount: d.productCount }))
    );
  }

  // ---- users ----

  /**
   * @param {string} email
   * @returns {Promise<import('./types.js').User | null>}
   */
  async _findUserByEmail(email) {
    if (typeof email !== 'string') return null;
    return /** @type {any} */ (
      withStringId(
        await this.database.collection('users').findOne({ email: email.trim().toLowerCase() }),
      )
    );
  }

  /**
   * @param {string} id
   * @returns {Promise<import('./types.js').User | null>}
   */
  async _findUserById(id) {
    const oid = tryObjectId(id);
    return oid
      ? /** @type {any} */ (
          withStringId(await this.database.collection('users').findOne({ _id: oid }))
        )
      : null;
  }

  /**
   * @param {Parameters<import('./types.js').DataLayer['users']['create']>[0]} input
   * @returns {Promise<import('./types.js').User>}
   */
  async _createUser(input) {
    const { email, name, roles, scram } = checkNewUser(input);
    const _id = input._id === undefined ? new ObjectId() : toObjectId(input._id, '_id');
    const doc = {
      _id,
      email,
      name,
      roles,
      scram,
      addresses: [],
      createdAt: new Date(),
      lastLoginAt: null,
    };
    await this.database.collection('users').insertOne(/** @type {any} */ (doc));
    return /** @type {any} */ (withStringId(doc));
  }

  /**
   * @param {string} id
   * @param {{ name?: string, addresses?: import('./types.js').Address[], lastLoginAt?: Date }} changes
   * @returns {Promise<import('./types.js').User | null>}
   */
  async _updateUser(id, changes) {
    const oid = tryObjectId(id);
    if (!oid) return null;
    const $set = checkUserChanges(changes);
    const users = this.database.collection('users');
    if (Object.keys($set).length === 0)
      return /** @type {any} */ (withStringId(await users.findOne({ _id: oid })));
    return /** @type {any} */ (
      withStringId(
        await users.findOneAndUpdate({ _id: oid }, { $set }, { returnDocument: 'after' }),
      )
    );
  }

  // ---- carts ----

  /**
   * @param {string} userId
   * @returns {Promise<import('./types.js').Cart>}
   */
  async _getCart(userId) {
    const oid = toObjectId(userId, 'userId');
    const doc = await this.database.collection('carts').findOne({ _id: oid });
    return doc
      ? /** @type {any} */ ({
          _id: String(doc._id),
          items: doc.items ?? [],
          updatedAt: doc.updatedAt ?? null,
        })
      : { _id: String(oid), items: [], updatedAt: null };
  }

  /**
   * @param {string} userId
   * @param {string} productId
   * @param {number} quantity
   * @returns {Promise<import('./types.js').Cart>}
   */
  async _setCartItem(userId, productId, quantity) {
    const oid = toObjectId(userId, 'userId');
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_CART_QUANTITY) {
      throw new DataLayerError(
        'VALIDATION',
        `quantity must be an integer from 0 to ${MAX_CART_QUANTITY}`,
      );
    }
    if (typeof productId !== 'string' || productId === '')
      throw new DataLayerError('VALIDATION', 'productId is required');
    const carts = this.database.collection('carts');
    const now = new Date();
    if (quantity === 0) return this._removeCartItem(userId, productId);
    const exists = await this.database
      .collection('products')
      .findOne({ _id: /** @type {any} */ (productId) }, { projection: { _id: 1 } });
    if (!exists) throw new DataLayerError('NOT_FOUND', 'product not found');
    // Update the line if present, otherwise add it. A concurrent add can make the second step a duplicate-key
    // upsert, in which case the line now exists and the first step is retried once.
    for (let attempt = 0; attempt < 2; attempt++) {
      const updated = await carts.updateOne(
        { _id: oid, 'items.productId': productId },
        { $set: { 'items.$.quantity': quantity, updatedAt: now } },
      );
      if (updated.matchedCount === 1) break;
      try {
        await carts.updateOne(
          { _id: oid, 'items.productId': { $ne: productId } },
          /** @type {any} */ ({
            $push: { items: { productId, quantity } },
            $set: { updatedAt: now },
          }),
          { upsert: true },
        );
        break;
      } catch (err) {
        if (/** @type {any} */ (err)?.code !== 11000 || attempt === 1) throw err;
      }
    }
    return this._getCart(userId);
  }

  /**
   * @param {string} userId
   * @param {string} productId
   * @returns {Promise<import('./types.js').Cart>}
   */
  async _removeCartItem(userId, productId) {
    const oid = toObjectId(userId, 'userId');
    await this.database
      .collection('carts')
      .updateOne(
        { _id: oid },
        /** @type {any} */ ({ $pull: { items: { productId } }, $set: { updatedAt: new Date() } }),
      );
    return this._getCart(userId);
  }

  /**
   * @param {string} userId
   * @returns {Promise<import('./types.js').Cart>}
   */
  async _clearCart(userId) {
    const oid = toObjectId(userId, 'userId');
    await this.database
      .collection('carts')
      .updateOne({ _id: oid }, { $set: { items: [], updatedAt: new Date() } }, { upsert: true });
    return this._getCart(userId);
  }

  // ---- orders ----

  /**
   * One transaction: read the cart and products, take stock with a conditional decrement, insert the order priced
   * from `products`, clear the cart. Any shortage aborts the transaction, so nothing changes.
   * @param {string} userId
   * @param {import('./types.js').Address} shippingAddress
   * @returns {Promise<import('./types.js').Order>}
   */
  async _placeOrder(userId, shippingAddress) {
    const userOid = toObjectId(userId, 'userId');
    const db = this.database;
    const session = this.client.startSession();
    /** @type {any} */
    let placed;
    try {
      await session.withTransaction(async () => {
        const cart = await db.collection('carts').findOne({ _id: userOid }, { session });
        const lines = cart?.items ?? [];
        if (lines.length === 0) throw new DataLayerError('VALIDATION', 'cart is empty');
        const found = await db
          .collection('products')
          .find(
            { _id: { $in: lines.map((/** @type {any} */ l) => l.productId) } },
            { session, projection: { name: 1, priceMinor: 1, currency: 1 } },
          )
          .toArray();
        const byId = new Map(found.map((p) => [String(p._id), p]));
        /** @type {string[]} */
        const short = [];
        for (const line of lines) {
          const product = byId.get(line.productId);
          const taken = product
            ? await db
                .collection('products')
                .updateOne(
                  { _id: line.productId, stock: { $gte: line.quantity } },
                  { $inc: { stock: -line.quantity } },
                  { session },
                )
            : null;
          if (!taken || taken.modifiedCount !== 1) short.push(line.productId);
        }
        if (short.length > 0)
          throw new DataLayerError('INSUFFICIENT_STOCK', 'some items are out of stock', {
            itemIds: short,
          });
        const items = lines.map((/** @type {any} */ l) => {
          const p = /** @type {any} */ (byId.get(l.productId));
          return {
            productId: l.productId,
            name: p.name,
            priceMinor: p.priceMinor,
            quantity: l.quantity,
          };
        });
        const subtotalMinor = items.reduce(
          (/** @type {number} */ sum, /** @type {any} */ i) => sum + i.priceMinor * i.quantity,
          0,
        );
        const shippingMinor = computeShippingMinor(subtotalMinor);
        const order = {
          _id: new ObjectId(),
          userId: userOid,
          items,
          subtotalMinor,
          shippingMinor,
          totalMinor: subtotalMinor + shippingMinor,
          currency: /** @type {any} */ (byId.get(items[0].productId)).currency,
          shippingAddress,
          status: 'placed',
          createdAt: new Date(),
        };
        await db.collection('orders').insertOne(/** @type {any} */ (order), { session });
        await db
          .collection('carts')
          .updateOne({ _id: userOid }, { $set: { items: [], updatedAt: new Date() } }, { session });
        placed = order;
      });
    } finally {
      await session.endSession();
    }
    return { ...placed, _id: String(placed._id), userId: String(placed.userId) };
  }

  /**
   * @param {string} userId
   * @returns {Promise<import('./types.js').Order[]>}
   */
  async _listOrders(userId) {
    const oid = tryObjectId(userId);
    if (!oid) return [];
    const docs = await this.database
      .collection('orders')
      .find({ userId: oid })
      .sort({ createdAt: -1 })
      .limit(200)
      .toArray();
    return /** @type {any} */ (
      docs.map((d) => ({ ...d, _id: String(d._id), userId: String(d.userId) }))
    );
  }

  /**
   * @param {string} userId
   * @param {string} orderId
   * @returns {Promise<import('./types.js').Order | null>}
   */
  async _getOrder(userId, orderId) {
    const userOid = tryObjectId(userId);
    const orderOid = tryObjectId(orderId);
    if (!userOid || !orderOid) return null;
    const doc = await this.database
      .collection('orders')
      .findOne({ _id: orderOid, userId: userOid });
    return doc
      ? /** @type {any} */ ({ ...doc, _id: String(doc._id), userId: String(doc.userId) })
      : null;
  }

  // ---- auth challenges ----

  /**
   * @param {import('./types.js').AuthChallenge} challenge
   * @returns {Promise<void>}
   */
  async _createChallenge(challenge) {
    await this.database.collection('authChallenges').insertOne(
      /** @type {any} */ ({
        _id: challenge._id,
        email: challenge.email,
        clientFirstBare: challenge.clientFirstBare,
        serverFirst: challenge.serverFirst,
        expiresAt: challenge.expiresAt,
      }),
    );
  }

  /**
   * Single use: the challenge is deleted as it is read. The TTL index only removes expired documents about once a
   * minute, so expiry is checked here as well.
   * @param {string} id
   * @returns {Promise<import('./types.js').AuthChallenge | null>}
   */
  async _consumeChallenge(id) {
    if (typeof id !== 'string' || id === '') return null;
    const doc = await this.database
      .collection('authChallenges')
      .findOneAndDelete({ _id: /** @type {any} */ (id) });
    return doc && doc.expiresAt.getTime() > Date.now() ? /** @type {any} */ (doc) : null;
  }
}
