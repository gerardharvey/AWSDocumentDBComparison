// @ts-check
// Format load-harness run results as JSON and Markdown reports.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * @typedef {object} RunMeta
 * @property {string} gitCommit
 * @property {string} timestamp ISO timestamp.
 * @property {string} nodeVersion
 * @property {string} driverVersion
 * @property {string} apiUrl
 * @property {string} scenario
 * @property {number} concurrency
 * @property {number} workers
 * @property {number} durationSeconds
 * @property {number} warmupSeconds
 * @property {number} seed
 * @property {boolean} openLoop
 * @property {number | null} rateRps
 * @property {string} label
 * @property {string} dataLayer
 * @property {string} serverVersion
 * @property {string} region
 * @property {string} mongodbSpec
 * @property {string} documentdbSpec
 */

/**
 * @typedef {object} Report
 * @property {RunMeta} meta
 * @property {import('./metrics.js').RunResult} result
 */

/**
 * Write JSON and Markdown report files.
 * @param {Report} report
 * @param {string} reportsDir Absolute path to the reports directory.
 * @returns {Promise<{ jsonPath: string, mdPath: string }>}
 */
export async function writeReport(report, reportsDir) {
  await mkdir(reportsDir, { recursive: true });
  const ts = report.meta.timestamp.replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
  const target = report.meta.dataLayer || 'unknown';
  const scenario = report.meta.scenario;
  const base = `bench-${target}-${scenario}-${ts}`;

  const jsonPath = path.join(reportsDir, `${base}.json`);
  const mdPath = path.join(reportsDir, `${base}.md`);

  await writeFile(jsonPath, JSON.stringify(report, null, 2));
  await writeFile(mdPath, formatMarkdown(report));

  return { jsonPath, mdPath };
}

/**
 * Format a report as Markdown.
 * @param {Report} report
 * @returns {string}
 */
function formatMarkdown(report) {
  const { meta, result } = report;

  const errorEntries = Object.entries(result.errorsByStatus);
  const errorStr =
    errorEntries.length === 0 ? 'None' : errorEntries.map(([k, v]) => `${k}: ${v}`).join(', ');

  const clientBoundWarning = result.clientBound
    ? '\n> **WARNING: Client-bound run.** CPU or event-loop delay exceeded safe thresholds. This run is invalid for comparison purposes.\n'
    : '';

  return `# Load Harness Report

## Run Configuration

| Setting | Value |
|---------|-------|
| Label | ${meta.label || '—'} |
| Data Layer | ${meta.dataLayer} |
| Scenario | ${meta.scenario} |
| Concurrency | ${meta.concurrency} |
| Workers | ${meta.workers} |
| Duration | ${meta.durationSeconds}s (warmup ${meta.warmupSeconds}s) |
| Mode | ${meta.openLoop ? `Open-loop @ ${meta.rateRps} rps` : 'Closed-loop'} |
| Seed | ${meta.seed} |
| API URL | ${meta.apiUrl} |
| Timestamp | ${meta.timestamp} |
| Git Commit | ${meta.gitCommit} |
| Node.js | ${meta.nodeVersion} |
| MongoDB Driver | ${meta.driverVersion} |

## Cluster Specifications

| | Specification |
|-|--------------|
| MongoDB Atlas | ${meta.mongodbSpec} |
| Amazon DocumentDB | ${meta.documentdbSpec} |

> **Sizing note:** Atlas M30 has 2 vCPUs / 8 GB RAM per node; DocumentDB db.r6g.large has 2 vCPUs / 16 GB RAM. CPU-matched, DocumentDB has 2× the RAM.
> **Network note:** Atlas reached over the public internet (IP-allowlisted); DocumentDB reached inside the VPC. These are different network paths. All benchmark runs must be from in-VPC runner hosts only.
${clientBoundWarning}
## Results

| Metric | Value |
|--------|-------|
| Total Requests | ${result.totalRequests.toLocaleString()} |
| Successes | ${result.totalSuccesses.toLocaleString()} |
| Errors | ${errorStr} |
| Duration | ${(result.durationMs / 1000).toFixed(1)}s |
| Mean RPS | ${result.meanRps.toFixed(1)} |
| Peak RPS (1s) | ${result.peakRps} |
| MB Received | ${result.mbRxTotal.toFixed(2)} MB |
| MB Sent | ${result.mbTxTotal.toFixed(2)} MB |

## Latency

| Percentile | Latency |
|------------|---------|
| Min | ${result.latMinMs} ms |
| Mean | ${result.latMeanMs} ms |
| p50 | ${result.latP50Ms} ms |
| p90 | ${result.latP90Ms} ms |
| p95 | ${result.latP95Ms} ms |
| p99 | ${result.latP99Ms} ms |
| p99.9 | ${result.latP999Ms} ms |
| Max | ${result.latMaxMs} ms |

## Database Timing (Server-Timing header)

| Metric | Value |
|--------|-------|
| Mean | ${result.dbMeanMs} ms |
| p95 | ${result.dbP95Ms} ms |

## Per-Second Time Series

| t (s) | RPS | MB/s↓ | p50 | p99 | Errors | CPU% | EL p99 |
|-------|-----|-------|-----|-----|--------|------|--------|
${result.timeSeries
  .filter((p) => !p.warmup)
  .map(
    (p) =>
      `| ${p.t} | ${p.rps} | ${p.mbRxPerSec.toFixed(2)} | ${p.p50Ms}ms | ${p.p99Ms}ms | ${p.errors} | ${p.cpuPercent}% | ${p.elMs}ms |`,
  )
  .join('\n')}
`;
}

/**
 * Print a compact summary table to stdout.
 * @param {Report} report
 */
export function printSummary(report) {
  const { meta, result } = report;
  const warn = result.clientBound ? ' ⚠️  CLIENT BOUND' : '';
  console.log(`\n${'─'.repeat(60)}`);
  console.log(`Scenario: ${meta.scenario}  |  Target: ${meta.dataLayer}${warn}`);
  console.log(`${'─'.repeat(60)}`);
  console.log(
    `  Requests  : ${result.totalRequests.toLocaleString()}  (${result.totalSuccesses.toLocaleString()} OK)`,
  );
  console.log(`  RPS       : mean=${result.meanRps.toFixed(0)}  peak=${result.peakRps}`);
  console.log(
    `  Throughput: ↓${result.mbRxTotal.toFixed(2)} MB  ↑${result.mbTxTotal.toFixed(2)} MB`,
  );
  console.log(
    `  Latency   : p50=${result.latP50Ms}ms  p95=${result.latP95Ms}ms  p99=${result.latP99Ms}ms  max=${result.latMaxMs}ms`,
  );
  console.log(`  DB timing : mean=${result.dbMeanMs}ms  p95=${result.dbP95Ms}ms`);
  const errCount = Object.values(result.errorsByStatus).reduce((a, b) => a + b, 0);
  if (errCount > 0) console.log(`  Errors    : ${errCount}`);
  console.log(`${'─'.repeat(60)}\n`);
}
