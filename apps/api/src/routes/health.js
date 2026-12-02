// @ts-check
// Route group: health. Reports the active data layer, its server version and the database round-trip time.
import { AppError } from '../errors.js';
import { errorSchema } from '../schemas.js';

/**
 * @param {import('fastify').FastifyInstance} app
 * @returns {Promise<void>}
 */
export default async function routes(app) {
  app.get(
    '/api/health',
    {
      schema: {
        tags: ['health'],
        summary: 'Status, active data layer, server version and database ping latency',
        response: {
          200: {
            type: 'object',
            required: ['status', 'dataLayer', 'serverVersion', 'dbPingMs'],
            properties: {
              status: { type: 'string' },
              dataLayer: { type: 'string' },
              serverVersion: { type: 'string' },
              dbPingMs: { type: 'number' },
            },
          },
          503: errorSchema,
          500: errorSchema,
        },
      },
    },
    async () => {
      try {
        const [info, ping] = await Promise.all([app.data.describe(), app.data.ping()]);
        return {
          status: 'ok',
          dataLayer: info.name,
          serverVersion: info.serverVersion,
          dbPingMs: ping.latencyMs,
        };
      } catch (err) {
        // Log the cause once here; the client only learns that the database is down.
        app.log.warn({ err }, 'health check: database ping failed');
        throw new AppError('UNAVAILABLE', 503, 'Database is not reachable');
      }
    },
  );
}
