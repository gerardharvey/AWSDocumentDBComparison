// @ts-check
// Console output for the command-line apps. On a TTY, progress updates in place; otherwise it prints plain lines.

/**
 * @typedef {object} Ui
 * @property {(message: string) => void} info Print a line.
 * @property {(message: string) => void} warn Print a warning line to stderr.
 * @property {(message: string) => void} error Print an error line to stderr.
 * @property {(line: string) => void} progress Show a progress line (updated in place on a TTY).
 * @property {() => void} endProgress Finish the in-place progress line.
 * @property {(headers: string[], rows: string[][]) => void} table Print an aligned text table.
 */

/**
 * Create a console helper.
 * @param {{ out?: { write: (s: string) => unknown, isTTY?: boolean }, err?: { write: (s: string) => unknown } }} [streams] Output streams (for tests).
 * @returns {Ui} The helper.
 */
export function createUi(streams = {}) {
  const out = streams.out ?? process.stdout;
  const err = streams.err ?? process.stderr;
  const tty = Boolean(out.isTTY);
  let progressActive = false;

  const endProgress = () => {
    if (progressActive) {
      out.write('\n');
      progressActive = false;
    }
  };

  return {
    info(message) {
      endProgress();
      out.write(`${message}\n`);
    },
    warn(message) {
      endProgress();
      err.write(`WARN ${message}\n`);
    },
    error(message) {
      endProgress();
      err.write(`ERROR ${message}\n`);
    },
    progress(line) {
      if (tty) {
        out.write(`\r\x1b[2K${line}`);
        progressActive = true;
      } else {
        out.write(`${line}\n`);
      }
    },
    endProgress,
    table(headers, rows) {
      endProgress();
      const widths = headers.map((h, i) =>
        Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)),
      );
      const fmt = (/** @type {string[]} */ cells) =>
        cells
          .map((c, i) => (c ?? '').padEnd(widths[i]))
          .join('  ')
          .trimEnd();
      out.write(`${fmt(headers)}\n${widths.map((w) => '-'.repeat(w)).join('  ')}\n`);
      for (const row of rows) out.write(`${fmt(row)}\n`);
    },
  };
}
