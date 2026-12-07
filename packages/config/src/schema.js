// @ts-check
// Zod schema for every environment setting in .env.example.
import { z } from 'zod';

const int = (/** @type {number} */ def) => z.coerce.number().int().default(def);
const bool = (/** @type {boolean} */ def) =>
  z
    .enum(['true', 'false'])
    .default(def ? 'true' : 'false')
    .transform((v) => v === 'true');
const optStr = z.string().default('');

export const envSchema = z.object({
  DATA_LAYER: z.enum(['mongodb', 'documentdb']).default('mongodb'),

  MONGODB_URI: optStr,
  MONGODB_DB: z.string().default('ecommerce_poc'),
  DOCUMENTDB_URI: optStr,
  DOCUMENTDB_TLS_CA_FILE: z.string().default('./certs/global-bundle.pem'),
  DOCUMENTDB_DB: z.string().default('ecommerce_poc'),

  DB_MAX_POOL_SIZE: int(100).pipe(z.number().min(1)),
  DB_READ_PREFERENCE: z
    .enum(['primary', 'primaryPreferred', 'secondary', 'secondaryPreferred', 'nearest'])
    .default('primary'),
  DB_WRITE_CONCERN: z.string().default('majority'),

  LOAD_CSV_PATH: z.string().default('./data/product_data.csv'),
  LOAD_BATCH_SIZE: int(1000).pipe(z.number().min(1)),
  LOAD_WORKERS: int(4).pipe(z.number().min(1)),
  LOAD_CONCURRENCY: int(4).pipe(z.number().min(1)),

  VOYAGE_API_KEY: optStr,
  VOYAGE_BASE_URL: z.string().url().default('https://ai.mongodb.com/v1'),
  VOYAGE_MODEL: z.string().default('voyage-4'),
  VOYAGE_OUTPUT_DIMENSION: int(1024).pipe(z.number().min(1)),
  VOYAGE_BATCH_SIZE: int(128).pipe(z.number().min(1).max(1000)),
  VOYAGE_CONCURRENCY: int(4).pipe(z.number().min(1)),
  VOYAGE_MAX_RETRIES: int(6).pipe(z.number().min(0)),

  EMBED_MIN_RATING: z.coerce.number().min(0).max(5).default(3),
  EMBED_MIN_REVIEWS: int(50).pipe(z.number().min(0)),
  EMBED_WRITE_BATCH_SIZE: int(500).pipe(z.number().min(1)),
  EMBED_WRITE_WORKERS: int(4).pipe(z.number().min(1)),
  EMBED_WRITE_CONCURRENCY: int(2).pipe(z.number().min(1)),
  EMBED_INDEX_TIMEOUT_MINUTES: int(120).pipe(z.number().min(1)),

  SEARCH_DEFAULT_LIMIT: int(10).pipe(z.number().min(1)),
  VECTOR_CANDIDATES: int(150).pipe(z.number().min(1)),
  HNSW_M: int(16).pipe(z.number().min(2)),
  HNSW_EF_CONSTRUCTION: int(64).pipe(z.number().min(1)),
  TEXT_SEARCH_FUZZY: bool(false),

  API_PORT: int(3000).pipe(z.number().min(1).max(65535)),
  API_WORKERS: int(0).pipe(z.number().min(0)),
  API_QUERY_EMBEDDING_CACHE_SIZE: int(1000).pipe(z.number().min(0)),
  SWAGGER_ENABLED: bool(true),
  JWT_SECRET: optStr,
  JWT_TTL_SECONDS: int(3600).pipe(z.number().min(1)),
  SCRAM_ITERATIONS: int(600000).pipe(z.number().min(4096)),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  ADMIN_EMAIL: z.string().default('admin@example.com'),
  ADMIN_PASSWORD: optStr,
  BENCH_USER_EMAIL: z.string().default('bench@example.com'),
  BENCH_USER_PASSWORD: optStr,

  BENCH_API_URL: z.string().url().default('http://localhost:3000'),
  BENCH_WORKERS: int(0).pipe(z.number().min(0)),
  BENCH_CONCURRENCY: int(1000).pipe(z.number().min(1)),
  BENCH_DURATION_SECONDS: int(60).pipe(z.number().min(1)),
  BENCH_WARMUP_SECONDS: int(15).pipe(z.number().min(0)),

  REPORT_MONGODB_SPEC: z.string().default('MongoDB Atlas M30, 3-node replica set, AWS eu-west-1'),
  REPORT_DOCUMENTDB_SPEC: z.string().default('Amazon DocumentDB 8.0, 3 x db.r6g.large, eu-west-1'),
});
