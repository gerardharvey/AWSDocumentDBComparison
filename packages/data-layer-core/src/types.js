// @ts-check
// JSDoc typedefs for the data-layer interface. Both implementations and the in-memory fake follow this shape.
// Identifiers cross the boundary as strings: user and order ids are 24-character hex strings (ObjectIds inside the
// database), product ids are the CSV ASIN strings. Date fields are Date objects.

/**
 * A product as returned by reads. `embedding` is never included.
 * @typedef {object} Product
 * @property {string} _id
 * @property {string} name
 * @property {string} [description]
 * @property {string} [brand]
 * @property {string} category Display name.
 * @property {string} categorySlug
 * @property {string} [subCategory]
 * @property {number} priceMinor Integer pence.
 * @property {string} currency
 * @property {string} [imageUrl]
 * @property {number} [rating]
 * @property {number} stock
 * @property {Record<string, string | number | boolean>} [attributes]
 * @property {Date} createdAt
 * @property {Date} updatedAt
 * @property {boolean} [embeddingStale]
 */

/**
 * @typedef {Product & { score?: number }} ProductHit A search result: a product plus a relevance score when the database gives one.
 */

/**
 * Filter for listing and bulk updates. Every field is optional; values are validated, never passed through.
 * @typedef {object} ProductFilter
 * @property {string} [category] Category slug.
 * @property {string} [brand]
 * @property {number} [minPriceMinor]
 * @property {number} [maxPriceMinor]
 * @property {boolean} [inStock]
 * @property {string[]} [ids]
 */

/**
 * @typedef {'priceAsc' | 'priceDesc' | 'nameAsc' | 'newest'} ProductSort
 */

/**
 * Fields a caller may change. `attributes` entries are merged one key at a time, not replaced.
 * @typedef {object} ProductWritable
 * @property {string} [name]
 * @property {string} [description]
 * @property {string} [brand]
 * @property {string} [category]
 * @property {string} [subCategory]
 * @property {number} [priceMinor]
 * @property {string} [currency]
 * @property {string} [imageUrl]
 * @property {number} [rating]
 * @property {number} [stock]
 * @property {Record<string, string | number | boolean>} [attributes]
 */

/**
 * @typedef {object} ProductChanges
 * @property {ProductWritable} [set]
 * @property {{ stock?: number }} [inc]
 */

/**
 * @typedef {object} Page
 * @property {Product[]} items
 * @property {number} page
 * @property {number} pageSize
 * @property {boolean} hasMore
 */

/**
 * @typedef {object} Category
 * @property {string} _id Slug.
 * @property {string} name
 * @property {number} productCount
 */

/**
 * @typedef {object} ScramCredentials
 * @property {string} salt Base64.
 * @property {number} iterations
 * @property {string} storedKey Base64.
 * @property {string} serverKey Base64.
 */

/**
 * @typedef {object} Address
 * @property {string} name
 * @property {string} line1
 * @property {string} [line2]
 * @property {string} city
 * @property {string} postcode
 * @property {string} country
 */

/**
 * @typedef {object} User
 * @property {string} _id 24-character hex string.
 * @property {string} email Lowercased and trimmed.
 * @property {string} name
 * @property {('customer' | 'admin')[]} roles
 * @property {ScramCredentials} scram
 * @property {Address[]} addresses
 * @property {Date} createdAt
 * @property {Date | null} [lastLoginAt]
 */

/**
 * @typedef {object} CartItem
 * @property {string} productId
 * @property {number} quantity
 */

/**
 * @typedef {object} Cart
 * @property {string} _id The user id.
 * @property {CartItem[]} items
 * @property {Date | null} updatedAt Null for a cart that has never been written.
 */

/**
 * @typedef {object} OrderItem
 * @property {string} productId
 * @property {string} name
 * @property {number} priceMinor
 * @property {number} quantity
 */

/**
 * @typedef {object} Order
 * @property {string} _id 24-character hex string.
 * @property {string} userId
 * @property {OrderItem[]} items
 * @property {number} subtotalMinor
 * @property {number} shippingMinor
 * @property {number} totalMinor
 * @property {string} currency
 * @property {Address} shippingAddress
 * @property {'placed'} status
 * @property {Date} createdAt
 */

/**
 * @typedef {object} AuthChallenge
 * @property {string} _id Challenge id.
 * @property {string} email
 * @property {string} clientFirstBare
 * @property {string} serverFirst
 * @property {Date} expiresAt
 */

/**
 * The interface every data layer implements.
 * Errors are always DataLayerError. Methods that look a record up return null instead of throwing NOT_FOUND,
 * except where noted.
 * @typedef {object} DataLayer
 * @property {() => Promise<void>} connect
 * @property {() => Promise<void>} close
 * @property {() => Promise<{ latencyMs: number }>} ping Round trip to the database.
 * @property {() => Promise<{ name: string, serverVersion: string }>} describe `name` is "mongodb" or "documentdb".
 * @property {() => Promise<void>} ensureIndexes Creates the secondary indexes and the text and vector indexes, and waits until they can be queried.
 * @property {{
 *   findById: (id: string) => Promise<Product | null>,
 *   find: (filter: ProductFilter, options?: { page?: number, pageSize?: number, sort?: ProductSort }) => Promise<Page>,
 *   insertOne: (product: Partial<Product> & { _id: string, name: string, category: string, priceMinor: number }) => Promise<Product>,
 *   updateOne: (id: string, changes: ProductChanges) => Promise<Product | null>,
 *   updateMany: (filter: ProductFilter, changes: ProductChanges) => Promise<{ matched: number, modified: number }>,
 *   deleteOne: (id: string) => Promise<boolean>,
 *   textSearch: (query: string, options?: { limit?: number, category?: string }) => Promise<{ items: ProductHit[] }>,
 *   vectorSearch: (vector: number[], options?: { limit?: number, category?: string, candidates?: number }) => Promise<{ items: ProductHit[] }>,
 * }} products
 * @property {{ list: () => Promise<Category[]> }} categories
 * @property {{
 *   findByEmail: (email: string) => Promise<User | null>,
 *   findById: (id: string) => Promise<User | null>,
 *   create: (user: { _id?: string, email: string, name: string, roles: ('customer' | 'admin')[], scram: ScramCredentials }) => Promise<User>,
 *   update: (id: string, changes: { name?: string, addresses?: Address[], lastLoginAt?: Date }) => Promise<User | null>,
 * }} users
 * @property {{
 *   get: (userId: string) => Promise<Cart>,
 *   setItem: (userId: string, productId: string, quantity: number) => Promise<Cart>,
 *   removeItem: (userId: string, productId: string) => Promise<Cart>,
 *   clear: (userId: string) => Promise<Cart>,
 * }} carts `get` returns an empty cart for a user who has none. `setItem` with quantity 0 removes the item and throws NOT_FOUND for an unknown product.
 * @property {{
 *   placeFromCart: (userId: string, shippingAddress: Address) => Promise<Order>,
 *   listForUser: (userId: string) => Promise<Order[]>,
 *   get: (userId: string, orderId: string) => Promise<Order | null>,
 * }} orders `placeFromCart` is one transaction: prices come from `products`, stock is decremented, the order is inserted and the cart cleared. It throws VALIDATION for an empty cart and INSUFFICIENT_STOCK (with `details.itemIds`) when any item is short; nothing is changed in either case.
 * @property {{
 *   create: (challenge: AuthChallenge) => Promise<void>,
 *   consume: (id: string) => Promise<AuthChallenge | null>,
 * }} authChallenges `consume` is single use and returns null for an unknown or expired challenge.
 */

export {};
