// @ts-check
// Detects command-line flags that npm swallowed. `npm run embed --target documentdb` (no `--` after the script name)
// makes npm treat the flag as its own setting and pass the script nothing, so the app silently falls back to its
// defaults, for example loading both databases. npm exposes a swallowed flag as the environment variable
// `npm_config_<name>`, which is how it is caught here.

/**
 * Flags the caller expects, that were not on the command line but are set as npm config variables.
 * @param {string[]} argv Arguments the app actually received (after the script name).
 * @param {string[]} flagNames Flag names without the leading dashes, for example "target" or "skip-generate".
 * @param {Record<string, string | undefined>} [env] Environment to inspect. Defaults to process.env.
 * @returns {string[]} Names of swallowed flags (empty when everything arrived).
 */
export function findSwallowedNpmFlags(argv, flagNames, env = process.env) {
  const received = new Set(
    argv.filter((a) => a.startsWith('--')).map((a) => a.slice(2).split('=')[0]),
  );
  return flagNames.filter(
    (name) => !received.has(name) && env[`npm_config_${name.replace(/-/g, '_')}`] !== undefined,
  );
}

/**
 * Message explaining how to fix a swallowed flag.
 * @param {string[]} swallowed Output of findSwallowedNpmFlags.
 * @param {string} script npm script name, for example "embed".
 * @returns {string}
 */
export function swallowedFlagsMessage(swallowed, script) {
  const list = swallowed.map((n) => `--${n}`).join(', ');
  return `npm kept ${list} for itself instead of passing it to this app, so it would have been ignored. Put "--" after the script name, then your flags: npm run ${script} -- ${swallowed.map((n) => `--${n}`).join(' ')} ...`;
}
