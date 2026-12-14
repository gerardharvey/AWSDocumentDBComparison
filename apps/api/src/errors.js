// @ts-check
// Application error type and the single error handler that produces the { error: { code, message, requestId } } envelope.
import { DataLayerError } from '@poc/data-layer-core';

export class AppError extends Error {
  /**
   * @param {string} code Stable machine-readable code, for example "UNAUTHORIZED".
   * @param {number} status HTTP status.
   * @param {string} message Safe to show to a client.
   * @param {Record<string, unknown>} [details] Extra structured facts included in the response.
   */
  constructor(code, status, message, details) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/** HTTP status for each data-layer error code. */
const STATUS_BY_CODE = {
  NOT_FOUND: 404,
  CONFLICT: 409,
  VALIDATION: 400,
  INSUFFICIENT_STOCK: 409,
  UNAVAILABLE: 503,
  INTERNAL: 500,
};

/**
 * Convert any thrown value to status, code, message and details. Unknown errors become a generic 500 so
 * internals are never leaked.
 * @param {any} err
 * @returns {{ status: number, code: string, message: string, details?: Record<string, unknown> }}
 */
export function describeError(err) {
  if (err instanceof AppError)
    return { status: err.status, code: err.code, message: err.message, details: err.details };
  if (err instanceof DataLayerError) {
    const status = STATUS_BY_CODE[err.code] ?? 500;
    const hasDetails = Object.keys(err.details ?? {}).length > 0;
    return {
      status,
      code: err.code,
      message: status >= 500 && err.code === 'INTERNAL' ? 'Internal server error' : err.message,
      details: hasDetails ? err.details : undefined,
    };
  }
  if (err?.validation) return { status: 400, code: 'VALIDATION', message: err.message };
  if (err?.code === 'FST_ERR_CTP_BODY_TOO_LARGE')
    return { status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large' };
  if (err?.statusCode === 429)
    return { status: 429, code: 'RATE_LIMITED', message: 'Too many requests' };
  if (typeof err?.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 500) {
    return { status: err.statusCode, code: 'BAD_REQUEST', message: err.message };
  }
  return { status: 500, code: 'INTERNAL', message: 'Internal server error' };
}

/**
 * Install the error and not-found handlers.
 * @param {import('fastify').FastifyInstance} app
 * @returns {void}
 */
export function registerErrorHandling(app) {
  app.setErrorHandler((err, request, reply) => {
    const { status, code, message, details } = describeError(err);
    if (status >= 500) {
      request.log.error({ err, url: request.url, method: request.method }, 'request failed');
    } else if (status >= 400) {
      request.log.warn(
        { status, code, message, url: request.url, method: request.method },
        'request error',
      );
    }
    return reply
      .code(status)
      .send({ error: { code, message, requestId: request.id, ...(details ? { details } : {}) } });
  });
  app.setNotFoundHandler((request, reply) =>
    reply
      .code(404)
      .send({ error: { code: 'NOT_FOUND', message: 'Route not found', requestId: request.id } }),
  );
}
