// @ts-check
// bench:compare — run each scenario against both targets sequentially N times and write a comparison.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { runBench } from './bench.js';
import { SCENARIOS } from './scenarios.js';

/**
 * @typedef {object} CompareOptions
 * @property {string} mongodbUrl
 * @property {string} documentdbUrl
 * @property {string[]} scenarios List of scenario names, or ['all'].
 * @property {number} runs Number of times to repeat each scenario.
 * @property {number} concurrency
 * @property {number} workers
 * @property {number} durationSeconds
 * @property {number} warmupSeconds
 * @property {number} seed
 * @property {string} email
 * @property {string} password
 * @property {string} reportsDir
 * @property {string} dataDir
 * @property {string} mongodbSpec
 * @property {string} documentdbSpec
 */

/**
 * Compute the median value of a numeric array.
 * @param {number[]} arr
 * @returns {number}
 */
function median(arr) {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Run the comparison benchmark and write reports.
 * @param {CompareOptions} opts
 */
export async function runCompare(opts) {
  const scenarios =
    opts.scenarios[0] === 'all' ? SCENARIOS.filter((s) => s !== 'mixed') : opts.scenarios;

  const targets = [
    { name: 'mongodb', url: opts.mongodbUrl },
    { name: 'documentdb', url: opts.documentdbUrl },
  ];

  /** @type {Record<string, Record<string, import('./reporter.js').Report[]>>} */
  const allResults = {};

  for (const scenario of scenarios) {
    allResults[scenario] = {};
    for (const target of targets) {
      allResults[scenario][target.name] = [];
      for (let run = 1; run <= opts.runs; run++) {
        console.log(`\n[${scenario}] ${target.name} run ${run}/${opts.runs}`);
        const report = await runBench({
          apiUrl: target.url,
          scenario,
          concurrency: opts.concurrency,
          workers: opts.workers,
          durationSeconds: opts.durationSeconds,
          warmupSeconds: opts.warmupSeconds,
          seed: opts.seed + run,
          openLoop: false,
          label: `${target.name}-${scenario}-run${run}`,
          email: opts.email,
          password: opts.password,
          reportsDir: opts.reportsDir,
          dataDir: opts.dataDir,
          mongodbSpec: opts.mongodbSpec,
          documentdbSpec: opts.documentdbSpec,
        });
        allResults[scenario][target.name].push(report);
      }
    }
  }

  await writeComparisonReport(allResults, opts);
}

/**
 * @param {Record<string, Record<string, import('./reporter.js').Report[]>>} allResults
 * @param {CompareOptions} opts
 */
async function writeComparisonReport(allResults, opts) {
  await mkdir(opts.reportsDir, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
  const mdPath = path.join(opts.reportsDir, `compare-${ts}.md`);
  const htmlPath = path.join(opts.reportsDir, `compare-${ts}.html`);
  const jsonPath = path.join(opts.reportsDir, `compare-${ts}.json`);

  const md = buildComparisonMarkdown(allResults, opts);
  const html = buildComparisonHtml(allResults, opts);

  await writeFile(mdPath, md);
  await writeFile(htmlPath, html);
  await writeFile(jsonPath, JSON.stringify(allResults, null, 2));

  console.log(`\nComparison reports written:\n  ${mdPath}\n  ${htmlPath}\n  ${jsonPath}`);
}

/**
 * @param {Record<string, Record<string, import('./reporter.js').Report[]>>} allResults
 * @param {CompareOptions} opts
 * @returns {string}
 */
function buildComparisonMarkdown(allResults, opts) {
  let md = `# Atlas vs DocumentDB Benchmark Comparison\n\n`;
  md += `Runs: ${opts.runs} per scenario per target | Concurrency: ${opts.concurrency} | Duration: ${opts.durationSeconds}s\n\n`;
  md += `> **Sizing note:** Atlas M30 — 2 vCPUs / 8 GB RAM. DocumentDB db.r6g.large — 2 vCPUs / 16 GB RAM. CPU-matched, DocumentDB has 2× RAM.\n`;
  md += `> **Network note:** Atlas over public internet (IP-allowlisted); DocumentDB inside VPC. Different network paths — results disclose this deviation.\n\n`;

  for (const scenario of Object.keys(allResults)) {
    md += `## ${scenario}\n\n`;
    md += `| Metric | MongoDB Atlas | Amazon DocumentDB | Ratio (Atlas/DocDB) |\n`;
    md += `|--------|--------------|-------------------|---------------------|\n`;

    const mReports = allResults[scenario]['mongodb'] ?? [];
    const dReports = allResults[scenario]['documentdb'] ?? [];

    if (mReports.length === 0 || dReports.length === 0) {
      md += `| — | No data | No data | — |\n`;
      continue;
    }

    const mRps = median(mReports.map((r) => r.result.meanRps));
    const dRps = median(dReports.map((r) => r.result.meanRps));
    const mP99 = median(mReports.map((r) => r.result.latP99Ms));
    const dP99 = median(dReports.map((r) => r.result.latP99Ms));
    const mP50 = median(mReports.map((r) => r.result.latP50Ms));
    const dP50 = median(dReports.map((r) => r.result.latP50Ms));
    const mDbP95 = median(mReports.map((r) => r.result.dbP95Ms));
    const dDbP95 = median(dReports.map((r) => r.result.dbP95Ms));

    const rpsRatio = dRps > 0 ? (mRps / dRps).toFixed(2) : '—';
    const p99Ratio = dP99 > 0 ? (mP99 / dP99).toFixed(2) : '—';

    md += `| Mean RPS (median of ${opts.runs} runs) | ${mRps.toFixed(1)} | ${dRps.toFixed(1)} | ${rpsRatio}x |\n`;
    md += `| p50 latency (ms) | ${mP50} | ${dP50} | ${dP50 > 0 ? (mP50 / dP50).toFixed(2) : '—'}x |\n`;
    md += `| p99 latency (ms) | ${mP99} | ${dP99} | ${p99Ratio}x |\n`;
    md += `| DB timing p95 (ms) | ${mDbP95} | ${dDbP95} | ${dDbP95 > 0 ? (mDbP95 / dDbP95).toFixed(2) : '—'}x |\n`;

    const mBound = mReports.some((r) => r.result.clientBound);
    const dBound = dReports.some((r) => r.result.clientBound);
    if (mBound || dBound) {
      md += `\n> ⚠️ Client-bound run detected — results may be invalid: ${[mBound && 'MongoDB', dBound && 'DocumentDB'].filter(Boolean).join(', ')}\n`;
    }

    md += '\n';
  }

  return md;
}

/**
 * Build a self-contained HTML file with Chart.js charts.
 * @param {Record<string, Record<string, import('./reporter.js').Report[]>>} allResults
 * @param {CompareOptions} opts
 * @returns {string}
 */
function buildComparisonHtml(allResults, opts) {
  const scenarios = Object.keys(allResults);

  const mRpsByScenario = scenarios.map((s) =>
    median((allResults[s]['mongodb'] ?? []).map((r) => r.result.meanRps)),
  );
  const dRpsByScenario = scenarios.map((s) =>
    median((allResults[s]['documentdb'] ?? []).map((r) => r.result.meanRps)),
  );
  const mP99ByScenario = scenarios.map((s) =>
    median((allResults[s]['mongodb'] ?? []).map((r) => r.result.latP99Ms)),
  );
  const dP99ByScenario = scenarios.map((s) =>
    median((allResults[s]['documentdb'] ?? []).map((r) => r.result.latP99Ms)),
  );

  const chartData = JSON.stringify({
    scenarios,
    mongodb: { rps: mRpsByScenario, p99: mP99ByScenario },
    documentdb: { rps: dRpsByScenario, p99: dP99ByScenario },
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Atlas vs DocumentDB Benchmark</title>
  <script src="https://cdn.jsdelivr.net/npm/chart.js@4/dist/chart.umd.min.js"></script>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 1000px; margin: 2rem auto; padding: 0 1rem; }
    h1 { font-size: 1.5rem; }
    .charts { display: grid; grid-template-columns: 1fr 1fr; gap: 2rem; margin: 2rem 0; }
    canvas { width: 100%; }
    .note { font-size: 0.85rem; color: #555; border-left: 3px solid #ccc; padding-left: 1rem; }
  </style>
</head>
<body>
  <h1>Atlas vs DocumentDB — Load Benchmark Comparison</h1>
  <p>Runs: ${opts.runs} per scenario | Concurrency: ${opts.concurrency} | Duration: ${opts.durationSeconds}s</p>
  <p class="note">
    Atlas M30: 2 vCPUs / 8 GB RAM — reached over public internet (IP-allowlisted).<br>
    DocumentDB db.r6g.large: 2 vCPUs / 16 GB RAM — reached inside VPC.<br>
    Different network paths. All medians over ${opts.runs} runs.
  </p>
  <div class="charts">
    <div><canvas id="rpsChart"></canvas></div>
    <div><canvas id="p99Chart"></canvas></div>
  </div>
  <script>
    const data = ${chartData};
    const palette = { mongo: '#00ED64', docdb: '#FF9900' };

    new Chart(document.getElementById('rpsChart'), {
      type: 'bar',
      data: {
        labels: data.scenarios,
        datasets: [
          { label: 'MongoDB Atlas', data: data.mongodb.rps, backgroundColor: palette.mongo },
          { label: 'DocumentDB', data: data.documentdb.rps, backgroundColor: palette.docdb },
        ],
      },
      options: { plugins: { title: { display: true, text: 'Mean RPS (higher is better)' } }, responsive: true },
    });

    new Chart(document.getElementById('p99Chart'), {
      type: 'bar',
      data: {
        labels: data.scenarios,
        datasets: [
          { label: 'MongoDB Atlas', data: data.mongodb.p99, backgroundColor: palette.mongo },
          { label: 'DocumentDB', data: data.documentdb.p99, backgroundColor: palette.docdb },
        ],
      },
      options: { plugins: { title: { display: true, text: 'p99 Latency ms (lower is better)' } }, responsive: true },
    });
  </script>
</body>
</html>`;
}
