#!/usr/bin/env node
// @ts-check
// compare-reports.js — read existing bench JSON reports and produce a side-by-side Markdown + HTML comparison.
// Usage: node scripts/compare-reports.js [report1.json report2.json ...]
//        or: npm run report:compare -- reports/bench-*.json
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const REPORTS_DIR = path.join(ROOT, 'reports');

async function main() {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    console.error('Usage: node scripts/compare-reports.js reports/bench-*.json');
    process.exit(1);
  }

  /** @type {Array<{ meta: any, result: any }>} */
  const reports = [];
  for (const f of files) {
    const abs = path.isAbsolute(f) ? f : path.join(process.cwd(), f);
    const raw = await readFile(abs, 'utf8');
    reports.push(JSON.parse(raw));
  }

  if (reports.length === 0) {
    console.error('No reports loaded.');
    process.exit(1);
  }

  // Group by scenario
  /** @type {Map<string, Array<{ meta: any, result: any }>>} */
  const byScenario = new Map();
  for (const r of reports) {
    const s = r.meta?.scenario ?? 'unknown';
    const existing = byScenario.get(s) ?? [];
    existing.push(r);
    byScenario.set(s, existing);
  }

  const md = buildMarkdown(byScenario);
  const html = buildHtml(byScenario);

  await mkdir(REPORTS_DIR, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
  const mdPath = path.join(REPORTS_DIR, `compare-${ts}.md`);
  const htmlPath = path.join(REPORTS_DIR, `compare-${ts}.html`);

  await writeFile(mdPath, md);
  await writeFile(htmlPath, html);

  console.log(`Written:\n  ${mdPath}\n  ${htmlPath}`);
}

/** @param {Map<string, Array<{ meta: any, result: any }>>} byScenario */
function buildMarkdown(byScenario) {
  let md = `# Benchmark Report Comparison\n\n`;
  md += `Generated: ${new Date().toISOString()}\n\n`;

  for (const [scenario, rpts] of byScenario) {
    md += `## ${scenario}\n\n`;

    // Build a header row from unique labels
    const labels = [...new Set(rpts.map((r) => r.meta?.label ?? r.meta?.dataLayer ?? 'run'))];
    md += `| Metric | ${labels.join(' | ')} |\n`;
    md += `|--------|${labels.map(() => '---').join('|')}|\n`;

    const metrics = [
      ['Mean RPS', (r) => r.result.meanRps?.toFixed(1) ?? '—'],
      ['Peak RPS', (r) => r.result.peakRps ?? '—'],
      ['p50 (ms)', (r) => r.result.latP50Ms ?? '—'],
      ['p95 (ms)', (r) => r.result.latP95Ms ?? '—'],
      ['p99 (ms)', (r) => r.result.latP99Ms ?? '—'],
      ['p99.9 (ms)', (r) => r.result.latP999Ms ?? '—'],
      ['DB mean (ms)', (r) => r.result.dbMeanMs ?? '—'],
      ['DB p95 (ms)', (r) => r.result.dbP95Ms ?? '—'],
      [
        'MB/s ↓',
        (r) =>
          r.result.mbRxTotal ? (r.result.mbRxTotal / (r.result.durationMs / 1000)).toFixed(2) : '—',
      ],
      ['Errors', (r) => Object.values(r.result.errorsByStatus ?? {}).reduce((a, b) => a + b, 0)],
      ['Client-bound', (r) => (r.result.clientBound ? '⚠️ YES' : 'No')],
    ];

    for (const [name, fn] of metrics) {
      const vals = labels.map((label) => {
        const r = rpts.find((x) => (x.meta?.label ?? x.meta?.dataLayer) === label);
        return r ? fn(r) : '—';
      });
      md += `| ${name} | ${vals.join(' | ')} |\n`;
    }
    md += '\n';
  }
  return md;
}

/** @param {Map<string, Array<{ meta: any, result: any }>>} byScenario */
function buildHtml(byScenario) {
  const scenarios = [...byScenario.keys()];
  const allLabels = /** @type {string[]} */ ([
    ...new Set(
      [...byScenario.values()].flat().map((r) => r.meta?.label ?? r.meta?.dataLayer ?? 'run'),
    ),
  ]);

  const palette = ['#4e79a7', '#f28e2b', '#e15759', '#76b7b2', '#59a14f'];

  const rpsData = scenarios.map((s) => {
    const rpts = byScenario.get(s) ?? [];
    return allLabels.map((label) => {
      const r = rpts.find((x) => (x.meta?.label ?? x.meta?.dataLayer) === label);
      return r?.result?.meanRps ?? 0;
    });
  });

  const p99Data = scenarios.map((s) => {
    const rpts = byScenario.get(s) ?? [];
    return allLabels.map((label) => {
      const r = rpts.find((x) => (x.meta?.label ?? x.meta?.dataLayer) === label);
      return r?.result?.latP99Ms ?? 0;
    });
  });

  const chartJson = JSON.stringify({ scenarios, labels: allLabels, rpsData, p99Data });

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Benchmark Comparison</title>
  <script src="https://cdn.jsdelivr.net/npm/chart.js@4/dist/chart.umd.min.js"></script>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 1100px; margin: 2rem auto; padding: 0 1rem; }
    h1 { font-size: 1.5rem; }
    h2 { font-size: 1.1rem; margin-top: 2rem; }
    .charts { display: grid; grid-template-columns: 1fr 1fr; gap: 2rem; margin: 2rem 0; }
  </style>
</head>
<body>
  <h1>Benchmark Comparison</h1>
  <p>Generated: ${new Date().toISOString()}</p>
  <div class="charts">
    <div><canvas id="rpsChart"></canvas></div>
    <div><canvas id="p99Chart"></canvas></div>
  </div>
  <script>
    const palette = ${JSON.stringify(palette)};
    const d = ${chartJson};

    new Chart(document.getElementById('rpsChart'), {
      type: 'bar',
      data: {
        labels: d.scenarios,
        datasets: d.labels.map((label, i) => ({
          label,
          data: d.rpsData.map(row => row[i]),
          backgroundColor: palette[i % palette.length],
        })),
      },
      options: { plugins: { title: { display: true, text: 'Mean RPS (higher is better)' } }, responsive: true },
    });

    new Chart(document.getElementById('p99Chart'), {
      type: 'bar',
      data: {
        labels: d.scenarios,
        datasets: d.labels.map((label, i) => ({
          label,
          data: d.p99Data.map(row => row[i]),
          backgroundColor: palette[i % palette.length],
        })),
      },
      options: { plugins: { title: { display: true, text: 'p99 Latency ms (lower is better)' } }, responsive: true },
    });
  </script>
</body>
</html>`;
}

main().catch((err) => {
  console.error(err.message ?? String(err));
  process.exit(1);
});
