// @ts-check
// Test helpers: build an app on the in-memory data layer with a fake embedder, make vectors and tokens.
import { parseConfig } from '@poc/config';
import { createInMemoryDataLayer } from '@poc/data-layer-core';
import { buildApp } from '../src/app.js';

export const DIMENSION = 1024;

/**
 * A deterministic 1024-number vector. Different seeds give different directions.
 * @param {number} seed
 * @returns {number[]}
 */
export function makeVector(seed) {
  return Array.from(
    { length: DIMENSION },
    (_, i) => Math.sin(seed * 12.9898 + i * 0.37) + (i === seed % DIMENSION ? 2 : 0),
  );
}

/**
 * @param {Partial<Record<string, string>>} [env] Extra settings.
 * @returns {Readonly<import('@poc/config').Config>}
 */
export function testConfig(env = {}) {
  return parseConfig({
    JWT_SECRET: 'test-secret-at-least-32-characters-long',
    LOG_LEVEL: 'silent',
    SCRAM_ITERATIONS: '4096',
    ...env,
  });
}

/**
 * Fake embedder: the vector depends only on the text, and calls are recorded.
 * @returns {{ calls: string[], embedQuery: (text: string) => Promise<number[]> }}
 */
export function fakeEmbedder() {
  /** @type {string[]} */
  const calls = [];
  return {
    calls,
    async embedQuery(text) {
      calls.push(text);
      return makeVector([...text].reduce((s, c) => s + c.charCodeAt(0), 0));
    },
  };
}

/**
 * Products for tests: ids P0..P(n-1), spread over three categories, each with a 1024-number embedding.
 * @param {number} [n]
 * @returns {any[]}
 */
export function sampleProducts(n = 12) {
  const categories = [
    ['Toys', 'toys'],
    ['Garden & Patio', 'garden-and-patio'],
    ['Hi-Fi Speakers', 'hi-fi-speakers'],
  ];
  return Array.from({ length: n }, (_, i) => ({
    _id: `P${i}`,
    name: `Product ${i} ${['rocket', 'spade', 'speaker'][i % 3]}`,
    description: `Product ${i} ${['rocket', 'spade', 'speaker'][i % 3]}`,
    category: categories[i % 3][0],
    categorySlug: categories[i % 3][1],
    priceMinor: 500 + i * 100,
    currency: 'GBP',
    imageUrl: `https://img/${i}.jpg`,
    rating: 4,
    stock: 10,
    attributes: { reviews: 100 + i, isBestSeller: false },
    createdAt: new Date(Date.UTC(2024, 0, 1 + i)),
    updatedAt: new Date(Date.UTC(2024, 0, 1 + i)),
    embedding: makeVector(i),
  }));
}

/**
 * Build an app for a test. Each test file builds its own, so any route file can run alone.
 * @param {object} [options]
 * @param {Parameters<typeof createInMemoryDataLayer>[0]} [options.seed] Seed for the in-memory layer (default: 12 sample products).
 * @param {import('@poc/data-layer-core').DataLayer} [options.dataLayer] Use this instead of building one from `seed`.
 * @param {ReturnType<typeof fakeEmbedder>} [options.embedder]
 * @param {Readonly<import('@poc/config').Config>} [options.config]
 * @returns {Promise<{ app: import('fastify').FastifyInstance, layer: ReturnType<typeof createInMemoryDataLayer>, embedder: ReturnType<typeof fakeEmbedder> }>}
 */
export async function buildTestApp({
  seed,
  dataLayer,
  embedder = fakeEmbedder(),
  config = testConfig(),
} = {}) {
  const layer = /** @type {any} */ (
    dataLayer ?? createInMemoryDataLayer(seed ?? { products: sampleProducts() })
  );
  const app = await buildApp({ config, dataLayer: layer, embedder });
  return { app, layer, embedder };
}

/**
 * A bearer token for a user, signed with the app's secret.
 * @param {import('fastify').FastifyInstance} app
 * @param {{ sub?: string, email?: string, roles?: ('customer' | 'admin')[] }} [claims]
 * @returns {{ authorization: string }} Headers to pass to inject().
 */
export function authHeader(
  app,
  { sub = 'aaaaaaaaaaaaaaaaaaaaaaaa', email = 'user@example.com', roles = ['customer'] } = {},
) {
  return { authorization: `Bearer ${app.jwt.sign({ sub, email, roles })}` };
}
