/**
 * Does this test subset actually cover what the run changed?
 *
 * The failure this exists for, counted from the traces: `test-subset-without-impact`
 * fired 655 times in one Betamaxx session and was still firing daily at the end of
 * it (115 on 2026-11-25, 105 on 11-26, 93 on 11-27). The gate could not tell a
 * legitimate one-file run — the right thing to do after a one-file edit — from a
 * shortcut, so every subset was treated as one and the only exit it offered was the
 * full suite. That is the same defect as the deploy script one level down: a gate
 * with no notion of proportion.
 *
 * The rule here is the proportional one: a subset is sufficient when every file the
 * run changed is covered by a test the subset actually runs. Coverage is decided by
 * reference — the selected test names the file, its basename, or the directory
 * holding it — which is the same check `test-observable.mjs` uses, applied to the
 * subset instead of the whole suite.
 *
 * It fails closed in every direction that matters:
 *   - the command names no test file we can resolve -> not covered
 *   - a name filter narrows the run                -> still file-level covered, and
 *                                                    the steer says so
 *   - a changed file nothing in the subset names   -> not covered, and it is named
 */
import fs from "node:fs";
import path from "node:path";

import { isTestFile, mentionsDir, testIndex } from "./test-observable.mjs";

/** Where the runner starts, so `cd /repo && npx vitest run test/l0` is read from `run`. */
const RUNNER = /\b(?:npx\s+)?(vitest|jest|pytest|mocha|ava|tap|rspec|phpunit)\b|\b(?:npm|pnpm|yarn)\s+(?:run\s+)?test\b/;

/**
 * The test files this command runs.
 *
 * A directory argument expands to every test file under it, because that is what
 * the runner does. An argument that is neither a test file nor an existing
 * directory is ignored — guessing at it would be worse than not covering.
 */
/** Every test file under a directory argument, since that is what the runner does. */
function testsUnder(dir, root) {
  const out = [];
  for (const t of testIndex(root)) {
    const full = path.resolve(root, t.rel);
    if (full.startsWith(dir + path.sep)) out.push(full);
  }
  return out;
}

/** One argument: a test file, a directory of them, or nothing we can resolve. */
function testsForToken(token, root) {
  if (!token || token.startsWith("-") || token.includes("=")) return [];
  const abs = path.resolve(root, token);
  if (isTestFile(token)) return [abs];
  try {
    return fs.statSync(abs).isDirectory() ? testsUnder(abs, root) : [];
  } catch {
    // Not a path — a runner flag value or a name filter. Ignored, not guessed.
    return [];
  }
}

export function selectedTests(command, root) {
  const match = RUNNER.exec(command);
  if (!match) return [];
  const rest = command.slice(match.index + match[0].length);
  const out = new Set();
  for (const raw of rest.split(/[\s;&|]+/)) {
    for (const file of testsForToken(raw.replace(/^["']|["']$/g, ""), root)) out.add(file);
  }
  return [...out];
}

/** Does any selected test reference this file? */
function referencedBy(file, root, selected) {
  const abs = path.resolve(file);
  if (selected.includes(abs)) return true;
  const rel = path.relative(path.resolve(root), abs);
  if (!rel || rel.startsWith("..")) return true; // outside the project: cannot rule it out
  const base = path.basename(rel);
  const dir = path.dirname(rel);
  const target = { rel, base, dir };
  return selected.some((test) => mentions(test, target));
}

/** Does this selected test name the file, its basename, or its directory? */
function mentions(test, target) {
  let text;
  try {
    text = fs.readFileSync(test, "utf8");
  } catch {
    // An unreadable selected test cannot vouch for anything. `false` here means
    // "not covered" — the steer fires, which is the safe direction for a gate.
    return false;
  }
  return text.includes(target.rel) || text.includes(target.base) || mentionsDir(text, target.dir);
}

/**
 * Is the subset sufficient for this run's changes?
 * Returns the uncovered files so the steer can name them instead of describing a rule.
 */
export function coversChange(selected, touched, root) {
  if (selected.length === 0) {
    return { covered: false, uncovered: [...touched], why: "the command names no test file that could be resolved" };
  }
  const uncovered = touched.filter((file) => !referencedBy(file, root, selected));
  if (uncovered.length === 0) {
    return { covered: true, uncovered: [], why: `every changed file is covered by ${selected.length} selected test file(s)` };
  }
  return {
    covered: false,
    uncovered,
    why: `${uncovered.length} changed file(s) are not covered by the selected tests`,
  };
}
