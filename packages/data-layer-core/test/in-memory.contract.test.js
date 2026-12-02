// @ts-check
// The in-memory fake must pass the same contract as the real data layers.
import { createInMemoryDataLayer } from '../src/index.js';
import { runContractSuite } from './contract.js';

runContractSuite('in-memory fake', async () => {
  const layer = createInMemoryDataLayer();
  return {
    layer,
    async insertRaw(collection, docs) {
      if (collection !== 'products') return; // the fake derives categories from products
      for (const doc of docs) layer._state.products.set(doc._id, structuredClone(doc));
    },
    async cleanup() {},
  };
});
