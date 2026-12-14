/**
 * Resume: do not re-run a suite whose inputs have not changed.
 *
 * The failure this exists for: `npm run release` failed at the LAST step
 * (verify-published) for a reason that had nothing to do with the code — a full
 * /tmp. The retry re-ran the whole 340 s suite to reach the same wall, twice.
 * Nothing in the source had changed between the attempts; the suite was re-run
 * purely because the pipeline has no memory.
 *
 * The safety rule is the whole design: the cache key is a hash of EVERY tracked
 * file in the repo plus the node version. Any change at all — one byte in one
 * file — invalidates every suite. That makes the cache conservative on purpose:
 * it can only ever skip work when the code is byte-identical to a run that was
 * already green, which is exactly the case a late unrelated failure produces.
 *
 * It is also not a substitute for the completion gate. A resumed run reports how
 * many suites it actually ran, and the gate still demands a recorded green full
 * run — so a resumed run cannot close a run on its own.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { ensureHome, homeStateDir } from "../lib/home.mjs";
import { projectKey } from "../lib/project.mjs";

/** Directories that are not inputs to a test run. */
const SKIP_DIRS = new Set([".git", "node_modules", ".asf", "dist", "coverage"]);

/** Every file that can change what a suite observes, sorted by path. */
export function inputFiles(root, dir = root, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) inputFiles(root, abs, out);
    else if (entry.isFile()) out.push(path.relative(root, abs));
  }
  return out;
}

/** sha256 over (relative path, bytes) for every input file, plus the node version. */
export function repoHash(root) {
  const hash = crypto.createHash("sha256");
  hash.update(`node:${process.version}\n`);
  for (const rel of inputFiles(root)) {
    hash.update(`file:${rel}\n`);
    try {
      hash.update(fs.readFileSync(path.join(root, rel)));
    } catch {
      // A file that vanished between listing and reading is a change, not a skip.
      hash.update("unreadable");
    }
  }
  return hash.digest("hex");
}

/** Where the cache lives: machine-local, per project, inside the gitignored state dir. */
export function cachePath(root) {
  return path.join(homeStateDir(root, projectKey(root)), "suite-cache.json");
}

export function loadCache(root) {
  try {
    const parsed = JSON.parse(fs.readFileSync(cachePath(root), "utf8"));
    if (!parsed || typeof parsed !== "object" || typeof parsed.suites !== "object") return { suites: {} };
    return parsed;
  } catch {
    // No cache, or a corrupt one, is the same answer: nothing is known to be green.
    return { suites: {} };
  }
}

export function saveCache(root, cache) {
  try {
    // ensureHome writes `.asf/.gitignore` containing `state/`. Without it the cache
    // lands in a tracked directory, the tree goes dirty, and the release refuses —
    // a cache that breaks the release it was meant to speed up.
    ensureHome(root);
    const file = cachePath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cache, null, 2));
  } catch {
    // A cache that cannot be written costs a re-run, never a wrong answer.
  }
}

/**
 * Which suites must run.
 *
 * A suite is skippable only when ITS OWN recorded hash matches the current one
 * and its last result was green. The hash is stored per suite, not once for the
 * cache: a partial run (say, a suite that failed at #30) records the new hash for
 * the suites it ran, and a single global hash would then let the suites it never
 * reached be skipped on their stale green — turning a partial run into a full one.
 */
export function planSuites(all, cache, hash) {
  const run = [];
  const skip = [];
  for (const suite of all) {
    const recorded = cache.suites?.[suite];
    if (recorded && recorded.ok === true && recorded.hash === hash) skip.push(suite);
    else run.push(suite);
  }
  return { run, skip, sameRepo: cache.hash === hash };
}

/** Record one suite's outcome against the hash it ran under. */
export function recordSuite(cache, suite, ok, hash, at = new Date().toISOString(), ms = 0) {
  const next = { ...cache, hash, suites: { ...(cache.suites || {}) } };
  next.suites[suite] = { ok: ok === true, at, hash, ms: Number(ms) || 0 };
  return next;
}

/**
 * Suites longest-first, for the parallel runner.
 *
 * A parallel run finishes when its slowest shard does, so starting the long
 * suites last leaves a tail of short ones with nothing to overlap. Longest-first
 * (LPT) is the standard fix and it costs nothing but a sort.
 */
export function orderByDuration(suites, cache) {
  const ms = (name) => cache.suites?.[name]?.ms || 0;
  return [...suites].sort((a, b) => ms(b) - ms(a) || a.localeCompare(b));
}

/**
 * How long a suite may take before the runner kills it.
 *
 * A fixed 120 s is a guess, and it was wrong twice: `test-store-audit` takes 36 s on an
 * idle machine and was killed at 120 s under load 16, and `test-worktree` measured 105 s
 * — one busy machine away from the same fate. The limit exists to catch a HANG, not to
 * enforce speed, and a hang is infinite, so a multiple of the measured cost catches it
 * just as well while leaving a loaded machine room.
 *
 * The floor is 120 s (an unmeasured suite, or a fast one, keeps the old bar) and the
 * multiplier is 4x. Measured cost comes from the resume cache, which already records it.
 */
export function suiteTimeoutMs(suite, cache, { floorMs = 120_000, multiplier = 4 } = {}) {
  const measured = cache.suites?.[suite]?.ms || 0;
  return Math.max(floorMs, Math.ceil(measured * multiplier));
}

/** The line a resumed run prints — it must not look like a full run. */
export function resumeReport(plan, total) {
  if (plan.skip.length === 0) return "";
  if (plan.run.length === 0) {
    return `RESUMED: 0 of ${total} suites ran — the repo is byte-identical to the last green run.`;
  }
  return `RESUMED: ${plan.run.length} of ${total} suites ran, ${plan.skip.length} skipped (unchanged and already green).`;
}

// CLI used by run-all.sh:
//   resume.mjs plan <suite>...      print the suites that must run
//   resume.mjs record <suite> <0|1> record one suite's outcome
//   resume.mjs reset                forget everything
//   resume.mjs status               what the cache knows
if (import.meta.url === `file://${process.argv[1]}`) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const [mode, ...rest] = process.argv.slice(2);
  const cache = loadCache(root);
  if (mode === "plan") {
    const hash = repoHash(root);
    const plan = planSuites(rest, cache, hash);
    const note = resumeReport(plan, rest.length);
    if (note) console.error(note);
    process.stdout.write(plan.run.join("\n"));
  } else if (mode === "hash") {
    process.stdout.write(repoHash(root));
  } else if (mode === "timeout") {
    // Seconds, for `timeout` in run-all.sh.
    process.stdout.write(String(Math.ceil(suiteTimeoutMs(rest[0], cache) / 1000)));
  } else if (mode === "durations") {
    process.stdout.write(orderByDuration(rest, cache).join("\n"));
  } else if (mode === "record") {
    // The hash is passed in rather than recomputed: run-all.sh hashes once, and
    // recomputing it per suite would add 148 ms x 50 to the run it is meant to shorten.
    const [suite, exitCode, hash, ms] = rest;
    saveCache(root, recordSuite(cache, suite, exitCode === "0", hash || repoHash(root), undefined, ms));
  } else if (mode === "reset") {
    saveCache(root, { suites: {} });
    console.error("resume cache cleared");
  } else if (mode === "status") {
    const entries = Object.entries(cache.suites || {});
    const green = entries.filter(([, v]) => v.ok).length;
    console.log(`${green}/${entries.length} suites recorded green (repo hash ${String(cache.hash || "none").slice(0, 12)})`);
  } else {
    console.error("usage: resume.mjs plan <suite>... | hash | durations <suite>... | timeout <suite> | record <suite> <exit> [hash] [ms] | reset | status");
    process.exit(2);
  }
}
