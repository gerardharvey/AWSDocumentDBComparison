// @ts-check
// Scenario definitions: each maps to a request the load harness fires against the API.
import { pickRandom } from './inputs.js';

export const SCENARIOS = [
  'read-by-id',
  'list-category',
  'text-search',
  'vector-search',
  'vector-search-filtered',
  'update-one',
  'update-many',
  'create',
  'mixed',
];

/** Default weights for the mixed scenario. Must sum to 100. */
export const MIXED_WEIGHTS = {
  'read-by-id': 50,
  'list-category': 15,
  'text-search': 15,
  'vector-search': 10,
  'update-one': 8,
  'update-many': 1,
  create: 1,
};

/** Cumulative weight array matching MIXED_WEIGHTS keys, for O(n) weighted pick. */
const MIXED_CDF = (() => {
  const entries = Object.entries(MIXED_WEIGHTS);
  let cum = 0;
  return entries.map(([name, w]) => ({ name, cum: (cum += w) }));
})();

const MIXED_TOTAL = MIXED_CDF[MIXED_CDF.length - 1].cum;

/**
 * Pick a scenario name according to MIXED_WEIGHTS using the given RNG.
 * @param {() => number} rng Seeded PRNG.
 * @returns {string} A scenario name (never "mixed").
 */
export function pickMixedScenario(rng) {
  const r = rng() * MIXED_TOTAL;
  for (const { name, cum } of MIXED_CDF) if (r < cum) return name;
  return MIXED_CDF[MIXED_CDF.length - 1].name;
}

/**
 * @typedef {object} RequestSpec
 * @property {string} method HTTP method.
 * @property {string} path URL path (without origin).
 * @property {string | undefined} body JSON body string, or undefined for GET/DELETE.
 * @property {Record<string, string>} headers Additional request headers.
 */

/**
 * Build the HTTP request(s) for one scenario invocation.
 * Most scenarios return a single RequestSpec. The `create` scenario returns two: the POST then a cleanup DELETE.
 * The worker executes steps in order and records metrics for the first step only; subsequent steps are cleanup.
 * @param {string} scenario Scenario name. For "mixed", the caller must resolve to a concrete scenario first.
 * @param {import('./inputs.js').BenchInputs} inputs
 * @param {() => number} rng Seeded PRNG (mutated — advances the sequence).
 * @param {string | null} token JWT bearer token, or null.
 * @returns {RequestSpec | RequestSpec[]}
 * @throws {Error} When the scenario name is unknown.
 */
export function buildRequest(scenario, inputs, rng, token) {
  /** @type {Record<string, string>} */
  const authHeaders = token ? { Authorization: `Bearer ${token}` } : {};
  const jsonHeaders = { 'Content-Type': 'application/json', ...authHeaders };

  switch (scenario) {
    case 'read-by-id': {
      const id = pickRandom(inputs.productIds, rng);
      return {
        method: 'GET',
        path: `/api/products/${encodeURIComponent(id)}`,
        body: undefined,
        headers: authHeaders,
      };
    }

    case 'list-category': {
      const cat = pickRandom(inputs.categories, rng);
      const page = 1 + Math.floor(rng() * 5);
      return {
        method: 'GET',
        path: `/api/products?category=${encodeURIComponent(cat)}&page=${page}&sort=priceAsc`,
        body: undefined,
        headers: authHeaders,
      };
    }

    case 'text-search': {
      const q = pickRandom(inputs.queries, rng);
      return {
        method: 'GET',
        path: `/api/products/search/text?q=${encodeURIComponent(q.text)}`,
        body: undefined,
        headers: authHeaders,
      };
    }

    case 'vector-search': {
      const q = pickRandom(inputs.queries, rng);
      return {
        method: 'POST',
        path: '/api/products/search/vector',
        body: JSON.stringify({ vector: q.vector }),
        headers: jsonHeaders,
      };
    }

    case 'vector-search-filtered': {
      const q = pickRandom(inputs.queries, rng);
      const cat = pickRandom(inputs.categories, rng);
      return {
        method: 'POST',
        path: '/api/products/search/vector',
        body: JSON.stringify({ vector: q.vector, category: cat }),
        headers: jsonHeaders,
      };
    }

    case 'update-one': {
      const id = pickRandom(inputs.productIds, rng);
      const delta = rng() < 0.5 ? 1 : -1;
      return {
        method: 'PATCH',
        path: `/api/products/${encodeURIComponent(id)}`,
        body: JSON.stringify({ inc: { stock: delta } }),
        headers: jsonHeaders,
      };
    }

    case 'update-many': {
      const ids = Array.from({ length: 20 }, () => pickRandom(inputs.productIds, rng));
      return {
        method: 'PATCH',
        path: '/api/products',
        body: JSON.stringify({
          filter: { ids },
          changes: { set: { attributes: { promo: 'sale' } } },
        }),
        headers: jsonHeaders,
      };
    }

    case 'create': {
      const id = `BENCH-${globalThis.crypto.randomUUID()}`;
      return [
        {
          method: 'POST',
          path: '/api/products',
          body: JSON.stringify({
            _id: id,
            name: 'Benchmark Product',
            description: 'Auto-generated benchmark product',
            brand: 'BenchBrand',
            category: 'Electronics',
            priceMinor: 999,
            currency: 'GBP',
            stock: 100,
          }),
          headers: jsonHeaders,
        },
        {
          method: 'DELETE',
          path: `/api/products/${encodeURIComponent(id)}`,
          body: undefined,
          headers: authHeaders,
        },
      ];
    }

    default:
      throw new Error(`Unknown scenario: "${scenario}"`);
  }
}

/**
 * Whether a scenario requires admin authentication.
 * @param {string} scenario
 * @returns {boolean}
 */
export function requiresAuth(scenario) {
  return ['update-one', 'update-many', 'create', 'mixed'].includes(scenario);
}
