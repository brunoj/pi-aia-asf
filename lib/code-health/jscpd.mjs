/**
 * jscpd: duplication, measured — or honestly not measured.
 *
 * Split out of `run.mjs` because the duplication metric carries its own memory budget,
 * its own ignore anchoring and its own "measured nothing" guard, and `run.mjs` outgrew
 * the file limit ASF enforces on everyone else.
 */

import { join } from "node:path";
import { scratchDir, scratchRemove } from "../scratch.mjs";
import { memAvailableBytes } from "../preflight.mjs";
import { resolveTools } from "./tools.mjs";
import { listSourceFiles } from "./files.mjs";
import { DEFAULT_IGNORE } from "./glob.mjs";
import { exec } from "./exec.mjs";

/** jscpd's own floor, kept separate so the project's list reads as an addition. */
const JSCPD_BASE = [
  "**/node_modules/**", "**/dist/**", "**/build/**", "**/coverage/**",
  "**/test/**", "**/tests/**", "**/__tests__/**", "**/fixtures/**",
  "**/*.test.*", "**/*.spec.*",
];

/**
 * Anchor the ignore patterns to the project.
 *
 * jscpd matches these against the ABSOLUTE path, so the bare dotfile rule also matches
 * an ANCESTOR directory. A project checked out under `~/.cache` — or under `dist/`, or
 * `node_modules/` — was pruned entirely and reported 0% duplication, which reads as
 * perfect code. The rules describe the project's CONTENTS, so they are anchored at the
 * project root: a pattern that starts with a double-star is prefixed with the root, so
 * it still excludes every dotfile inside the project and can no longer reach above it.
 */
function anchoredIgnores(root, patterns) {
  const base = String(root).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return patterns.map((p) => (String(p).startsWith("**/") ? `${base}/${p}` : p));
}

/**
 * Does the corpus contain at least one file jscpd could analyze?
 *
 * `sources: 0` is a legitimate answer for a corpus of one-liners — a file shorter than
 * `min-lines` is not analyzable and there is nothing to duplicate. It is NOT legitimate
 * when a real file was there and jscpd pruned it. Bounded: a huge corpus is not read
 * twice to answer a yes/no.
 */
async function hasAnalyzableFile(root, files, minLines) {
  const { readFile } = await import("node:fs/promises");
  for (const rel of files.slice(0, 25)) {
    try {
      const text = await readFile(join(root, rel), "utf-8");
      if (text.split("\n").length >= minLines) return true;
    } catch {
      /* an unreadable file is not evidence either way */
    }
  }
  return false;
}

/**
 * Turn jscpd's report into a value, or an honest "not measured".
 *
 * A gate that measured nothing is not a pass. The ignore rules are anchored now, and
 * this is the belt: `sources: 0` over a corpus that HAS something analyzable is
 * examined-nothing, never a pass.
 */
async function readJscpdReport(reportPath, { root, corpus, corpusFiles, minLines }) {
  try {
    const text = await (await import("node:fs/promises")).readFile(reportPath, "utf-8");
    const report = JSON.parse(text);
    const pct = report?.statistics?.total?.percentage;
    if (typeof pct !== "number") return { error: "jscpd report missing statistics.total.percentage" };
    const sources = report?.statistics?.total?.sources;
    if (sources === 0 && (await hasAnalyzableFile(root, corpusFiles, minLines))) {
      return {
        error:
          `not measured — jscpd analyzed 0 files although ${corpus} source files are in ` +
          `the corpus under ${root}. Its ignore patterns match the absolute path, so a ` +
          `project inside a dot-directory can be pruned by the dotfile rule. Move the ` +
          `checkout out of the dot-directory, or narrow gate.source.exclude.`,
      };
    }
    return { value: Math.round(pct * 10) / 10 };
  } catch (err) {
    return { error: `jscpd report unreadable: ${err.message}` };
  }
}

/**
 * jscpd holds the whole corpus in memory. Measured on this machine: 185 files →
 * 52 MB, 1,370 files → 390 MB — about 285 KB per file, linear. A 23,787-file
 * project therefore needs ~6.8 GB, and jscpd has been OOM-killed here at 3–4 GB
 * RSS. The engine is already the Rust one (v5); the memory is the corpus, not the
 * implementation, so the fix is to bound the corpus rather than the version.
 */
const JSCPD_BYTES_PER_FILE = 285 * 1024;
const JSCPD_RAM_SHARE = 0.25;
const JSCPD_MIN_FILES = 500;
const JSCPD_DEFAULT_BUDGET = 5000;

/** How many files jscpd can take without risking the machine it runs on. */
export function jscpdFileBudget(availableBytes = memAvailableBytes()) {
  if (!availableBytes) return JSCPD_DEFAULT_BUDGET;
  return Math.max(JSCPD_MIN_FILES, Math.floor((availableBytes * JSCPD_RAM_SHARE) / JSCPD_BYTES_PER_FILE));
}

export async function runJscpd(plan, root, { execFn = exec, timeoutMs = 120_000, tmpDir = null, ignore, fileBudget = null } = {}) {
  const { thresholdPercent, minLines, minTokens } = plan.args;
  // Count first: a duplication number is not worth an OOM kill. "Not measured"
  // with a reason is the honest answer when the corpus does not fit.
  const corpusFiles = listSourceFiles(root, ignore);
  const corpus = corpusFiles.length;
  const budget = fileBudget === null ? jscpdFileBudget() : fileBudget;
  if (corpus > budget) {
    const gb = Math.round((corpus * JSCPD_BYTES_PER_FILE) / 1024 ** 3 * 10) / 10;
    return {
      error:
        `not measured — ${corpus} source files; jscpd holds the corpus in memory ` +
        `(~${Math.round(JSCPD_BYTES_PER_FILE / 1024)} KB/file measured, so ~${gb} GB). ` +
        `This machine's budget is ${budget} files. Narrow gate.source.exclude or run it on a bigger box.`,
    };
  }
  // Never write inside the measured repo: a gate that dirties the tree it
  // measures trips ASF's own dirty-tree guards and pollutes a user's project.
  const outDir = tmpDir || scratchDir("asf-jscpd-");
  const args = [
    "--threshold", String(thresholdPercent),
    "--min-lines", String(minLines),
    "--min-tokens", String(minTokens),
    "--reporters", "json",
    "--output", outDir,
    // The list used to be a literal, so a project's own ignore config could not
    // reach duplication: the one metric that most needs to skip vendored
    // bundles was the one that could not be told about them.
    "--ignore", anchoredIgnores(root, [...JSCPD_BASE, ...DEFAULT_IGNORE, ...(Array.isArray(ignore) ? ignore : [])]).join(","),
    root,
  ];
  const bin = resolveTools(root).bins.jscpd;
  if (!bin) return { error: "jscpd is not available — it ships with pi-aia-asf; reinstall the package" };
  const res = await execFn(bin, args, { cwd: root, timeoutMs });
  if (res.timedOut) return { error: `jscpd timed out after ${timeoutMs / 1000}s` };
  try {
    return await readJscpdReport(join(outDir, "jscpd-report.json"), { root, corpus, corpusFiles, minLines });
  } finally {
    // Clean up only the directory this call created; a caller's tmpDir is theirs.
    if (!tmpDir) scratchRemove(outDir);
  }
}
