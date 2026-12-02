# @poc/voyage-client

Small client for the Voyage AI embeddings endpoint (`POST {baseUrl}/embeddings`), plus a batch planner. Uses `fetch`; no dependencies.

## API

- `createVoyageClient({ apiKey, baseUrl, model, dimension, maxRetries?, onRetry? })` returns `{ embed(texts, inputType) }`.
  `embed` sends `model`, `input_type` (`document` or `query`), `output_dimension` and `output_dtype: "float"`, checks the response has one vector of the right length per input, and returns `{ embeddings, totalTokens, retries }` in input order.
  429, 408, 425 and 5xx responses and network errors are retried with exponential backoff and full jitter, waiting at least as long as `Retry-After`. Other 4xx responses fail at once. The API key never appears in an error message.
- `planBatches(items, { maxInputs, maxTokens, charsPerToken? })` is an async generator that groups items without exceeding the input or token limit. `charsPerToken` is a function so the caller can correct the estimate from the `usage.total_tokens` the API reports.
- `parseRetryAfter(header)` reads seconds or an HTTP date.
- `VoyageError` carries `status` and `retryable`.

## Limits (voyage-4)

1,000 inputs and 320,000 tokens per request. The embedder plans with headroom below the token limit.

## Test

`node --test packages/voyage-client/test/*.test.js` (scripted `fetch`, no network).
