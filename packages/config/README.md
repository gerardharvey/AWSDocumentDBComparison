# @poc/config

Loads `.env`, validates every setting with zod, and returns a frozen config object. All apps read configuration only through this package.

## API

- `loadConfig(overrides?, options?)` loads `.env`, merges process env, then CLI overrides, and validates.
- `parseConfig(env)` validates a plain object (used by tests).
- `requireTarget(config, 'mongodb' | 'documentdb')` throws if that target's URI is empty.
- `requireApiSecrets(config)` throws if `JWT_SECRET` is under 32 characters.

## Test

`node --test packages/config/test/*.test.js`
