// @ts-check
// Report helpers: shared metadata, Markdown tables and JSON + Markdown file output for every console app.
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const SIZING_PARITY_NOTE =
  'An Atlas M30 node has 2 vCPUs and 8 GB RAM; a db.r6g.large has 2 vCPUs and 16 GB RAM. The pair is matched on vCPUs, so DocumentDB has twice the RAM.';

export const NETWORK_PATH_NOTE =
  'Atlas is reached over the public internet and protected by an IP access list (no VPC peering); DocumentDB is reached privately inside the VPC. The two network paths differ.';

/**
 * A filesystem-safe ISO timestamp, for example 2026-12-01T10-20-30.123Z.
 * @param {Date} [date] Defaults to now.
 * @returns {string}
 */
export function reportTimestamp(date = new Date()) {
  return date.toISOString().replace(/:/g, '-');
}

/**
 * Current git commit, or "unknown" when git or a repository is unavailable.
 * @param {string} [cwd] Directory inside the repository.
 * @returns {string}
 */
export function getGitCommit(cwd = process.cwd()) {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

/**
 * Describe the machine running the app, so results can be judged against its capacity.
 * @returns {{ platform: string, arch: string, cpus: number, memoryGiB: number }}
 */
export function clientHostInfo() {
  return {
    platform: os.platform(),
    arch: os.arch(),
    cpus: os.cpus().length,
    memoryGiB: Math.round(os.totalmem() / 2 ** 30),
  };
}

/**
 * Metadata every report carries.
 * @param {object} args
 * @param {{ REPORT_MONGODB_SPEC: string, REPORT_DOCUMENTDB_SPEC: string }} args.config Validated configuration.
 * @param {string} args.driverVersion Version of the mongodb driver in use.
 * @param {Record<string, string>} args.serverVersions Server version per target.
 * @param {string[]} [args.deviations] Extra parity deviations to state.
 * @returns {Record<string, unknown>} Plain JSON-safe metadata.
 */
export function buildReportMetadata({ config, driverVersion, serverVersions, deviations = [] }) {
  return {
    gitCommit: getGitCommit(),
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
    driverVersion,
    clientHost: clientHostInfo(),
    mongodbSpec: config.REPORT_MONGODB_SPEC,
    documentdbSpec: config.REPORT_DOCUMENTDB_SPEC,
    serverVersions,
    sizingParityNote: SIZING_PARITY_NOTE,
    deviations: [NETWORK_PATH_NOTE, ...deviations],
  };
}

/**
 * Render a GitHub-flavoured Markdown table.
 * @param {string[]} headers
 * @param {(string | number)[][]} rows
 * @returns {string}
 */
export function markdownTable(headers, rows) {
  const line = (/** @type {(string | number)[]} */ cells) => `| ${cells.join(' | ')} |`;
  return [line(headers), line(headers.map(() => '---')), ...rows.map(line)].join('\n');
}

/**
 * Refuse to write a report that contains a connection string with credentials.
 * @param {string} text Serialised report content.
 * @returns {void}
 * @throws {Error} When the text contains a mongodb:// or mongodb+srv:// URI with credentials.
 */
export function assertNoSecrets(text) {
  if (/mongodb(\+srv)?:\/\/[^\s"'/]*@/.test(text)) {
    throw new Error('Report contains a connection string with credentials; refusing to write it');
  }
}

/**
 * Write reports/<app>-<label>-<timestamp>.json and .md.
 * @param {object} args
 * @param {string} args.dir Output directory (created if missing).
 * @param {string} args.app App name, for example "loader".
 * @param {string} args.label Target or "comparison".
 * @param {unknown} args.report Machine-readable report.
 * @param {string} args.markdown Human-readable report.
 * @returns {Promise<{ json: string, markdown: string }>} Paths written.
 * @throws {Error} When the content contains credentials or the files cannot be written.
 */
export async function writeReport({ dir, app, label, report, markdown }) {
  const json = JSON.stringify(report, null, 2);
  assertNoSecrets(json);
  assertNoSecrets(markdown);
  await mkdir(dir, { recursive: true });
  const base = path.join(dir, `${app}-${label}-${reportTimestamp()}`);
  await writeFile(`${base}.json`, `${json}\n`);
  await writeFile(`${base}.md`, `${markdown}\n`);
  return { json: `${base}.json`, markdown: `${base}.md` };
}
