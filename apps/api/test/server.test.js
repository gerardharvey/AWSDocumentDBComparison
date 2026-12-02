// @ts-check
// Tests for the server helpers: worker count and start / graceful shutdown order.
import { test } from 'node:test';
import net from 'node:net';
import assert from 'node:assert/strict';
import { createInMemoryDataLayer } from '@poc/data-layer-core';
import { resolveWorkerCount, startApi } from '../src/server.js';
import { fakeEmbedder, testConfig, sampleProducts } from './helpers.js';

test('resolveWorkerCount uses the configured number, or one per core when 0', () => {
  assert.equal(resolveWorkerCount(3, 8), 3);
  assert.equal(resolveWorkerCount(0, 8), 8);
  assert.equal(resolveWorkerCount(0, 0), 1);
});

/** @returns {Promise<number>} A currently free TCP port. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
      server.close(() => resolve(port));
    });
  });
}

test('startApi connects, serves, and shuts down server before the data layer', async () => {
  const layer = createInMemoryDataLayer({ products: sampleProducts(3) });
  /** @type {string[]} */
  const events = [];
  const connect = layer.connect;
  layer.connect = async () => {
    events.push('connect');
    return connect();
  };
  layer.close = async () => {
    events.push('data layer closed');
  };
  const { app, address, shutdown } = await startApi({
    config: testConfig({ API_PORT: String(await freePort()) }),
    dataLayer: layer,
    embedder: fakeEmbedder(),
    host: '127.0.0.1',
  });
  app.server.once('close', () => events.push('server closed'));
  const res = await fetch(`${address}/api/health`);
  assert.equal(res.status, 200);
  await Promise.all([shutdown(), shutdown()]);
  assert.deepEqual(events, ['connect', 'server closed', 'data layer closed']);
});
