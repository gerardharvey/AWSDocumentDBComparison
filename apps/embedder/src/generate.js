// @ts-check
// Generates embeddings with Voyage AI in concurrent batches and appends each finished batch to the cache.
import { forEachConcurrent, startTimer } from '@poc/shared';
import { planBatches, DEFAULT_CHARS_PER_TOKEN } from '@poc/voyage-client';

/** voyage-4 accepts 320,000 tokens per request; plan with headroom because the estimate is rough. */
export const REQUEST_TOKEN_BUDGET = 256_000;

/**
 * @typedef {object} GenerateResult
 * @property {number} embedded Products embedded and cached.
 * @property {number} tokens Tokens billed by the API.
 * @property {number} retries Retries across all requests.
 * @property {number} requests Successful requests.
 * @property {number} wallMs Time from the first request to the last response.
 * @property {number} productsPerSecond
 * @property {number} tokensPerSecond
 */

/**
 * Embed every item and append it to the cache. Runs `concurrency` requests at once; each finished batch is
 * appended before the next is planned, so an interrupted run resumes from the cache.
 * @param {object} args
 * @param {{ id: string, text: string, hash: string }[]} args.todo Products to embed.
 * @param {{ embed: (texts: string[], inputType: 'document' | 'query') => Promise<import('@poc/voyage-client').EmbedResult> }} args.client
 * @param {{ append: (entries: { id: string, hash: string, embedding: number[] }[]) => Promise<void> }} args.cache
 * @param {number} args.batchSize Inputs per request.
 * @param {number} args.concurrency Requests in flight.
 * @param {(p: { done: number, tokens: number, retries: number, elapsedMs: number }) => void} [args.onProgress] Called after every request.
 * @returns {Promise<GenerateResult>}
 * @throws {Error} When a request fails for good. Finished batches are already cached.
 */
export async function generateEmbeddings({
  todo,
  client,
  cache,
  batchSize,
  concurrency,
  onProgress,
}) {
  const timer = startTimer();
  let done = 0;
  let tokens = 0;
  let retries = 0;
  let requests = 0;
  let chars = 0;
  let observedTokens = 0;
  const charsPerToken = () =>
    observedTokens > 0 ? Math.max(1, chars / observedTokens) : DEFAULT_CHARS_PER_TOKEN;

  const batches = planBatches(todo, {
    maxInputs: batchSize,
    maxTokens: REQUEST_TOKEN_BUDGET,
    charsPerToken,
  });
  try {
    await forEachConcurrent(batches, concurrency, async (batch) => {
      const result = await client.embed(
        batch.map((b) => b.text),
        'document',
      );
      await cache.append(
        batch.map((b, i) => ({ id: b.id, hash: b.hash, embedding: result.embeddings[i] })),
      );
      done += batch.length;
      tokens += result.totalTokens;
      retries += result.retries;
      requests++;
      for (const b of batch) chars += b.text.length;
      observedTokens += result.totalTokens;
      onProgress?.({ done, tokens, retries, elapsedMs: timer.elapsedMs() });
    });
  } catch (err) {
    throw new Error(
      `${/** @type {Error} */ (err).message}. ${done.toLocaleString('en-GB')} of ${todo.length.toLocaleString('en-GB')} products were embedded and saved; run again to resume.`,
      { cause: err },
    );
  }
  const wallMs = timer.elapsedMs();
  return {
    embedded: done,
    tokens,
    retries,
    requests,
    wallMs,
    productsPerSecond: wallMs > 0 ? done / (wallMs / 1000) : 0,
    tokensPerSecond: wallMs > 0 ? tokens / (wallMs / 1000) : 0,
  };
}
