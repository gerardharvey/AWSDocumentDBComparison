// @ts-check
// Wraps a worker thread that follows the ready / go / progress / done protocol into promises.
import { Worker } from 'node:worker_threads';

/**
 * @typedef {object} WorkerHandle
 * @property {Promise<void>} ready Resolves when the worker has connected and is waiting for "go".
 * @property {Promise<any>} done Resolves with the worker's result message payload.
 * @property {() => void} go Tell the worker to start.
 * @property {() => Promise<number>} terminate Stop the worker.
 */

/**
 * Start a worker. The worker posts `{ type: 'ready' }`, waits for the string 'go', may post
 * `{ type: 'progress', ... }`, and finishes with `{ type: 'done', result }` or `{ type: 'error', message }`.
 * @param {URL} url Worker module.
 * @param {object} workerData Input for the worker.
 * @param {(message: any) => void} [onProgress] Called for each progress message.
 * @returns {WorkerHandle}
 */
export function startWorker(url, workerData, onProgress = () => {}) {
  const worker = new Worker(url, { workerData });
  /** @type {(v?: unknown) => void} */
  let resolveReady = () => {};
  /** @type {(e: Error) => void} */
  let rejectReady = () => {};
  /** @type {(v: any) => void} */
  let resolveDone = () => {};
  /** @type {(e: Error) => void} */
  let rejectDone = () => {};
  /** @type {Promise<void>} */
  const ready = new Promise((resolve, reject) => {
    resolveReady = () => resolve();
    rejectReady = reject;
  });
  const done = new Promise((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  // Avoid unhandled rejections when a worker fails before anyone awaits these.
  ready.catch(() => {});
  done.catch(() => {});

  worker.on('message', (/** @type {any} */ message) => {
    if (message.type === 'ready') resolveReady();
    else if (message.type === 'progress') onProgress(message);
    else if (message.type === 'done') resolveDone(message.result);
    else if (message.type === 'error') {
      const error = new Error(message.message);
      rejectReady(error);
      rejectDone(error);
    }
  });
  worker.on('error', (error) => {
    rejectReady(error);
    rejectDone(error);
  });
  worker.on('exit', (code) => {
    const error = new Error(`Worker exited with code ${code} before finishing`);
    rejectReady(error);
    rejectDone(error);
  });

  return { ready, done, go: () => worker.postMessage('go'), terminate: () => worker.terminate() };
}
