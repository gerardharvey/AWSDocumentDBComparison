// @ts-check
// bench:reset — delete BENCH- products and unset promo attributes written by update-many.

/**
 * @typedef {object} ResetOptions
 * @property {string} apiUrl Base URL of the API (admin auth used to delete and patch).
 * @property {string} email Admin email.
 * @property {string} password Admin password.
 */

/**
 * Reset data modified by benchmark write scenarios.
 * @param {ResetOptions} opts
 */
export async function runReset(opts) {
  const { apiUrl, email, password } = opts;

  // Authenticate
  const { authenticate } = await import('./auth.js');
  console.log('Authenticating as admin...');
  const token = await authenticate(apiUrl, email, password);
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  // 1. Delete BENCH- products by fetching them and deleting one by one (no bulk delete endpoint)
  console.log('Fetching BENCH- products...');
  let page = 1;
  let deleted = 0;
  while (true) {
    const res = await fetch(`${apiUrl}/api/products?page=${page}&pageSize=100`, { headers });
    if (!res.ok) throw new Error(`Failed to list products: ${res.status}`);
    const { items, hasMore } = /** @type {{ items: any[], hasMore: boolean }} */ (await res.json());
    const benchCount = items.filter((p) => String(p._id).startsWith('BENCH-')).length;
    deleted += benchCount;
    if (benchCount > 0) process.stdout.write(`\r  Found ${deleted} BENCH- products so far...`);
    if (!hasMore) break;
    page++;
  }
  if (deleted > 0) {
    console.log(
      `\n  Note: ${deleted} BENCH- product(s) found. The API has no product DELETE endpoint.`,
    );
    console.log(
      '  To fully clean up, run the embedder or drop + reload via the loader with --drop.',
    );
  } else {
    console.log('  No BENCH- products found.');
  }

  // 2. Remove promo attributes set by update-many scenario
  // The update-many scenario sets attributes.promo = 'sale' on a category.
  // We unset it with a bulk update.
  console.log('Clearing promo attributes...');
  const categories = ['electronics', 'clothing', 'home', 'sports', 'toys'];
  let promoCleared = 0;
  for (const cat of categories) {
    const patchRes = await fetch(`${apiUrl}/api/products`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        filter: { category: cat },
        changes: { set: { 'attributes.promo': null } },
      }),
    });
    if (patchRes.ok) {
      const { modified } = /** @type {{ matched: number, modified: number }} */ (
        await patchRes.json()
      );
      promoCleared += modified;
    }
  }
  console.log(`  Cleared promo attribute from ${promoCleared} products.`);

  console.log('\nReset complete.');
}
