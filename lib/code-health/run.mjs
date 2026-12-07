/**
 * Code Health Gate — execution.
 *
 * IO layer: list source files, spawn the metric tools with bounded timeouts
 * (06b Rule 15), collect results. `exec` is injectable for tests (fake tools).
 */

import { readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { rmSync } from "node:fs";
import { scratchDir, scratchRemove } from "../scratch.mjs";
import { memAvailableBytes } from "../preflight.mjs";
import { scanModel } from "./model-scan.mjs";
import { scanIndexCoverage, indexCoverageFindings, CODE_EXT_RE, TEST_PATH_RE } from "./index-coverage.mjs";
import { scanPlanAssertions, planAssertionFindings } from "./plan-assertion.mjs";
import { readCorpus } from "./files.mjs";
import { readStoreDeclaration } from "./store-declaration.mjs";
import { resolveTools, missingTools, ASF_ROOT } from "./tools.mjs";
import { listSourceFiles } from "./files.mjs";
import { DEFAULT_IGNORE } from "./glob.mjs";

/** jscpd's own floor, kept separate so the project's list reads as an addition. */
const JSCPD_BASE = [
  "**/node_modules/**", "**/dist/**", "**/build/**", "**/coverage/**",
  "**/test/**", "**/tests/**", "**/__tests__/**", "**/fixtures/**",
  "**/*.test.*", "**/*.spec.*",
];

export { listSourceFiles };

export { exec } from "./exec.mjs";
import { exec } from "./exec.mjs";

/**
 * Detect which metric tools are available. Resolution is ASF-first (see
 * tools.mjs): the gate ships its own toolchain, so a project without eslint is
 * still measured rather than skipped.
 */
export function detectTools(root) {
  const tools = resolveTools(root);
  return {
    eslint: tools.eslint,
    eslintSonarjs: tools.eslintSonarjs,
    jscpd: tools.jscpd,
    madge: tools.madge,
    dependencyCruiser: tools.dependencyCruiser,
    typescriptParser: tools.typescriptParser,
    bins: tools.bins,
    pkgs: tools.pkgs,
    sources: tools.sources,
    missing: missingTools(tools),
  };
}

/**
 * Build a flat-config eslint config for the requested rules and write it to a
 * temp file. Deterministic on purpose: `--no-config-lookup` means the project's
 * own config cannot change what the gate measures, and the plugin/parser are
 * imported by absolute file URL so they resolve from ASF's install.
 */
export { runEslint } from "./eslint-run.mjs";
export { runStoreFamily, runAccessPath, runQueryDiscipline, runEntityOwnership, runStructureFit, runMigrationSafety } from "./store-runners.mjs";
import { runEslint } from "./eslint-run.mjs";
import { unregisteredRules } from "./rules.mjs";
import { runStoreFamily, runAccessPath, runQueryDiscipline, runEntityOwnership, runStructureFit, runMigrationSafety, withStoreContext } from "./store-runners.mjs";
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
  const corpus = listSourceFiles(root, ignore).length;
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
    "--ignore", [...JSCPD_BASE, ...DEFAULT_IGNORE, ...(Array.isArray(ignore) ? ignore : [])].join(","),
    root,
  ];
  const bin = resolveTools(root).bins.jscpd;
  if (!bin) return { error: "jscpd is not available — it ships with pi-aia-asf; reinstall the package" };
  const res = await execFn(bin, args, { cwd: root, timeoutMs });
  if (res.timedOut) return { error: `jscpd timed out after ${timeoutMs / 1000}s` };
  const reportPath = join(outDir, "jscpd-report.json");
  try {
    const text = await (await import("node:fs/promises")).readFile(reportPath, "utf-8");
    const report = JSON.parse(text);
    const pct = report?.statistics?.total?.percentage;
    if (typeof pct !== "number") return { error: "jscpd report missing statistics.total.percentage" };
    return { value: Math.round(pct * 10) / 10 };
  } catch (err) {
    return { error: `jscpd report unreadable: ${err.message}` };
  } finally {
    // Clean up only the directory this call created; a caller's tmpDir is theirs.
    if (!tmpDir) scratchRemove(outDir);
  }
}

/** Run madge --circular; return { value: cycle count } or { error }. */
export async function runMadge(plan, root, { execFn = exec, timeoutMs = 120_000 } = {}) {
  const bin = resolveTools(root).bins.madge;
  if (!bin) return { error: "madge is not available — it ships with pi-aia-asf; reinstall the package" };
  const res = await execFn(bin, ["--circular", "--extensions", "js,jsx,ts,tsx,mjs,cjs", root], { cwd: root, timeoutMs });
  if (res.timedOut) return { error: `madge timed out after ${timeoutMs / 1000}s` };
  const text = res.stdout + res.stderr;
  if (res.code === 0) return { value: 0 };
  const match = text.match(/(\d+)\s+circular dependenc/i);
  return { value: match ? Number(match[1]) : 1 };
}

/** Run dependency-cruiser; return { value: 0|1 } or { error }. */
export async function runDepcruise(plan, root, { execFn = exec, timeoutMs = 120_000, ignore } = {}) {
  const cfg = plan.args.config;
  const files = listSourceFiles(root, ignore).filter((f) => /\.(js|jsx|mjs|cjs|ts|tsx|mts|cts)$/.test(f));
  if (files.length === 0) return { value: 0 };
  const bin = resolveTools(root).bins.depcruise;
  if (!bin) return { error: "dependency-cruiser is not available — install it in the project to use this metric" };
  const res = await execFn(bin, ["--config", cfg, "--output-type", "err", "--fail-on", "error", ...files], { cwd: root, timeoutMs });
  if (res.timedOut) return { error: `dependency-cruiser timed out after ${timeoutMs / 1000}s` };
  return { value: res.code === 0 ? 0 : 1 };
}

/**
 * Run the model level (P27). Built in: no spawn, no tool to be missing. Any
 * finding fails the level unless waived in-source with `asf-model-accept:`.
 */
export async function runModelScan(plan, root, opts = {}) {
  const res = await scanModel(root, { files: opts.files, readFile: opts.readFile, config: plan.args.model });
  return {
    value: res.findings.length,
    findings: res.findings,
    scanned: res.scanned,
    error: res.errors.length ? `unreadable file(s): ${res.errors.join("; ")}` : undefined,
  };
}

/** Index coverage: how many collections the code reads without an index. */
export async function runIndexCoverage(plan, root, opts = {}) {
  const res = opts.coverage || (await scanIndexCoverage({ root, files: opts.files, readFile: opts.readFile, corpus: opts.corpus, limit: opts.indexLimit }));
  if (res.storeFiles === 0) {
    return {
      value: 0,
      findings: [],
      scanned: res.scanned,
      skipReason: `no store call in ${res.scanned} file(s) scanned — this project's code does not read a collection or a table`,
    };
  }
  const findings = indexCoverageFindings(res);
  return {
    value: findings.length,
    findings,
    scanned: res.scanned,
    // A scan that stopped at its cap has not examined the project. Saying so is
    // the difference between "no unindexed collection" and "no unindexed
    // collection in the part I read".
    error: res.truncated ? `scanned ${res.scanned} of ${res.total} files — the rest were not examined` : undefined,
  };
}

/**
 * Plan assertions: how many collections the code reads have no test that asks
 * the database what the query costs. Shares the index scan with the coverage
 * metric — one pass over the corpus, two questions asked of it.
 */
export async function runPlanAssertion(plan, root, opts = {}) {
  const coverage = opts.coverage || (await scanIndexCoverage({ root, files: opts.files, readFile: opts.readFile, corpus: opts.corpus, limit: opts.indexLimit }));
  if (coverage.storeFiles === 0) {
    return {
      value: 0,
      findings: [],
      scanned: coverage.scanned,
      skipReason: `no store call in ${coverage.scanned} file(s) scanned — this project's code does not read a collection or a table`,
    };
  }
  // A migration-only project reads nothing, so there is no query to assert a
  // plan for. That is not the same as a project that reads collections and has
  // no test: the first has nothing to prove, the second has looked at nothing.
  if (!coverage.collections || coverage.collections.length === 0) {
    return {
      value: 0,
      findings: [],
      scanned: coverage.scanned,
      skipReason: `no collection or table is read in ${coverage.scanned} file(s) scanned — there is no query to assert a plan for`,
    };
  }
  const assertions = await scanPlanAssertions({ root, readFile: opts.readFile, corpus: opts.corpus, limit: opts.testLimit, collections: coverage.collections.map((c) => c.name) });
  const findings = planAssertionFindings(coverage, assertions);
  return { value: findings.length, findings, scanned: assertions.scanned, error: planScanError(assertions) };
}

/**
 * A project with no test files at all is not the same as a project whose tests
 * all assert a plan: the first has looked at nothing.
 */
function planScanError(assertions) {
  if (assertions.total === 0) return "no test file found — nothing asserts a query plan";
  if (assertions.truncated) return `scanned ${assertions.scanned} of ${assertions.total} test files — the rest were not examined`;
  return undefined;
}

/**
 * eslint answers for every eslint-backed metric at once, or fails for all of
 * them. Either way the result belongs to the plans that asked, and a metric that
 * was never asked must not inherit the error.
 */
function mergeEslint(results, eslintResults, runnable) {
  if (eslintResults.__error) {
    for (const p of runnable.filter((x) => x.tool === "eslint" || x.tool === "eslint-sonarjs")) {
      results[p.key] = { error: eslintResults.__error };
    }
    return;
  }
  for (const [key, value] of Object.entries(eslintResults)) results[key] = value;
}

/**
 * Tool → runner. A table, not a chain of `else if`: the chain grew one branch per
 * metric and became the most complex function in the module, which is a strange
 * thing for a dispatcher to be.
 */
const TOOL_RUNNERS = {
  jscpd: runJscpd,
  madge: runMadge,
  "dependency-cruiser": runDepcruise,
  "asf-model": runModelScan,
  "asf-index": runIndexCoverage,
  "asf-plan": runPlanAssertion,
  "asf-family": runStoreFamily,
  "asf-path": runAccessPath,
  "asf-query": runQueryDiscipline,
  "asf-owner": runEntityOwnership,
  "asf-structure": runStructureFit,
  "asf-migration": runMigrationSafety,
};

/** Tools whose results come from one shared eslint run, not from a runner. */
const ESLINT_TOOLS = new Set(["eslint", "eslint-sonarjs"]);

/** Run all plans; returns key → result. */
export async function runAll(plans, root, opts = {}) {
  const results = {};
  const runnable = plans.filter((p) => p.status === "run");
  mergeEslint(results, await runEslint(runnable, root, opts), runnable);
  const shared = await withStoreContext(runnable, root, opts);
  for (const p of runnable) {
    if (ESLINT_TOOLS.has(p.tool)) continue;
    const runner = TOOL_RUNNERS[p.tool];
    // A plan with no runner used to `continue`, so a metric wired to nothing
    // reported nothing and the report said "pass 0". Six store metrics did exactly
    // that for a whole session. A metric that cannot run is an error, not a zero.
    if (!runner) {
      results[p.key] = { error: `no runner for tool "${p.tool}" — the metric is wired to nothing` };
      continue;
    }
    const result = await runner(p, root, shared);
    const bad = unregisteredRules(result.findings);
    results[p.key] = bad.length ? { error: `unregistered rule(s): ${bad.join(", ")}` } : result;
  }
  return results;
}
