// @ts-check
// API process entry point. The primary process forks API_WORKERS workers (node:cluster); each worker owns one data
// layer with DB_MAX_POOL_SIZE connections, so total connections = workers x pool size.
import cluster from 'node:cluster';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, requireApiSecrets } from '@poc/config';
import { createDataLayer } from '@poc/data-layer-core';
import { buildApp } from './app.js';
import { createQueryEmbedderFromConfig } from './query-embedder.js';

/**
 * Number of workers to start.
 * @param {number} configured API_WORKERS (0 means one per available core).
 * @param {number} [available] Cores available; replaceable for tests.
 * @returns {number} At least 1.
 */
export function resolveWorkerCount(configured, available = os.availableParallelism()) {
  return Math.max(1, configured > 0 ? configured : available);
}

/**
 * Start one API instance: connect the data layer, build the app and listen.
 * @param {object} options
 * @param {Readonly<import('@poc/config').Config>} options.config
 * @param {import('@poc/data-layer-core').DataLayer} options.dataLayer Not yet connected.
 * @param {import('./app.js').QueryEmbedder} options.embedder
 * @param {string} [options.host] Default 0.0.0.0.
 * @returns {Promise<{ app: import('fastify').FastifyInstance, address: string, shutdown: () => Promise<void> }>}
 * @throws {Error} When the database cannot be reached or the port is in use.
 */
export async function startApi({ config, dataLayer, embedder, host = '0.0.0.0' }) {
  await dataLayer.connect();
  const app = await buildApp({ config, dataLayer, embedder });
  const address = await app.listen({ port: config.API_PORT, host });
  let closing = null;
  return {
    app,
    address,
    // Stop accepting requests first, then release database connections.
    shutdown: () => (closing ??= app.close().then(() => dataLayer.close())),
  };
}

/**
 * Write a line to stderr from the primary process (the workers log through pino).
 * @param {string} message
 * @returns {void}
 */
function logPrimary(message) {
  process.stderr.write(`${JSON.stringify({ level: 'info', time: Date.now(), msg: message })}\n`);
}

/**
 * Primary: fork the workers, forward termination signals, and exit when every worker has exited.
 * A worker that dies is not restarted, so a crash is visible instead of hidden.
 * @param {Readonly<import('@poc/config').Config>} config
 * @returns {void}
 */
function runPrimary(config) {
  const count = resolveWorkerCount(config.API_WORKERS);
  logPrimary(
    `starting ${count} API worker(s) on port ${config.API_PORT} with data layer ${config.DATA_LAYER}`,
  );
  let exitCode = 0;
  for (let i = 0; i < count; i++) cluster.fork();
  cluster.on('exit', (worker, code, signal) => {
    if (code !== 0 && !signal) exitCode = 1;
    logPrimary(`worker ${worker.process.pid} exited (code ${code}, signal ${signal})`);
    if (Object.keys(cluster.workers ?? {}).length === 0) process.exit(exitCode);
    // One worker down means the others are no longer a full service: stop them too.
    for (const other of Object.values(cluster.workers ?? {})) other?.process.kill('SIGTERM');
  });
  for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM'])) {
    process.on(signal, () => {
      for (const w of Object.values(cluster.workers ?? {})) w?.process.kill('SIGTERM');
    });
  }
}

/**
 * Worker: build and run one API instance until told to stop.
 * @param {Readonly<import('@poc/config').Config>} config
 * @returns {Promise<void>}
 */
async function runWorker(config) {
  const dataLayer = await createDataLayer(config);
  const embedder = createQueryEmbedderFromConfig(config);
  const { app, shutdown } = await startApi({ config, dataLayer, embedder });
  let stopping = false;
  for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM'])) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      shutdown().then(
        () => process.exit(0),
        (err) => {
          app.log.error({ err }, 'shutdown failed');
          process.exit(1);
        },
      );
    });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    const config = loadConfig();
    requireApiSecrets(config);
    if (cluster.isPrimary) runPrimary(config);
    else await runWorker(config);
  } catch (err) {
    const e = /** @type {any} */ (err);
    const cause = e?.cause;
    process.stderr.write(
      `${JSON.stringify({
        level: 'fatal',
        time: Date.now(),
        msg: e?.message ?? String(err),
        // Stack trace pinpoints the crash site without needing a debugger.
        stack: e?.stack,
        // Include the driver error name and message so the real cause is visible in the log
        // without leaking hostnames or connection strings (those live in cause.message which we
        // do not forward, only the driver error type name).
        causeType: cause?.name ?? cause?.constructor?.name,
        causeCode: cause?.code,
        causeMsg: cause?.message,
      })}\n`,
    );
    process.exit(1);
  }
}
