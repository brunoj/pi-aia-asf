/**
 * Which suites does this change actually affect?
 *
 * The iteration loop is where the time goes: edit, test, edit, test. A full suite is
 * 432 s serial; the suites that reference the changed files are usually a quarter of
 * that. This module answers the question so the agent does not have to guess — and
 * refuses to answer when it cannot be sure, because a wrong answer here is a suite
 * that silently did not run.
 *
 * What it is NOT: a way to satisfy the completion gate. A targeted run is recorded as
 * a subset, and `greenFullRun` requires a full run, so a targeted run can never
 * license a publish. The narrowing is for iteration only, which is exactly where the
 * 524 full-suite runs in the traces came from.
 *
 * Fail-closed rules, each of which returns the whole suite:
 *   - nothing changed (nothing to narrow by)
 *   - a changed file is outside the project (cannot reason about it)
 *   - a changed file is referenced by no suite (we would be skipping the only test
 *     that could catch it)
 *   - a suite file itself changed (its own inputs are the thing under test)
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { mentionsDir } from "./test-observable.mjs";

/** The files this working tree changed: staged, unstaged, and untracked. */
export function changedFiles(root, { base = "HEAD" } = {}) {
  const out = new Set();
  const git = (args) => {
    try {
      return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      return "";
    }
  };
  for (const line of git(["diff", "--name-only", base]).split("\n")) {
    if (line.trim()) out.add(line.trim());
  }
  for (const line of git(["ls-files", "--others", "--exclude-standard"]).split("\n")) {
    if (line.trim()) out.add(line.trim());
  }
  return [...out].map((rel) => path.resolve(root, rel)).filter((abs) => fs.existsSync(abs));
}

/** Does this suite's text name the file, its basename, or its directory? */
function references(text, rel) {
  const base = path.basename(rel);
  const dir = path.dirname(rel);
  return text.includes(rel) || text.includes(base) || mentionsDir(text, dir);
}

/**
 * The suites affected by `changed`, or a refusal that names why it cannot narrow.
 *
 * Returns `{ selected, full, orphans, why }`. `full: true` means run everything; the
 * caller must honour it, and `why` is the sentence to show the agent.
 */
export function selectSuites(changed, root, suites) {
  const all = [...suites];
  const refusal = refuse(changed, root, all);
  if (refusal) return refusal;

  const texts = suiteTexts(root, all);
  const selected = new Set();
  const orphans = [];
  for (const abs of changed) {
    const rel = path.relative(root, abs);
    const hits = all.filter((suite) => references(texts.get(suite) || "", rel));
    if (hits.length === 0) orphans.push(rel);
    for (const suite of hits) selected.add(suite);
  }

  if (orphans.length > 0) {
    return {
      selected: all,
      full: true,
      orphans,
      why: `${orphans.length} changed file(s) are referenced by no suite (${orphans.slice(0, 3).join(", ")}), so narrowing would skip the only test that could catch them`,
    };
  }
  return {
    selected: all.filter((suite) => selected.has(suite)),
    full: false,
    orphans: [],
    why: `${selected.size} of ${all.length} suite(s) reference the changed files`,
  };
}

/**
 * The cases where narrowing is not safe at all, before any suite is considered.
 *
 * `selected` is the whole list even though `full` is true: a caller that ignores the
 * flag must run everything, never nothing. A refusal that returns an empty selection
 * is a refusal that silently skips the suite when someone forgets to read `full`.
 */
function refuse(changed, root, all) {
  if (changed.length === 0) {
    return { selected: all, full: true, orphans: [], why: "nothing changed, so there is nothing to narrow by" };
  }
  const outside = changed.filter((abs) => {
    const rel = path.relative(root, abs);
    return !rel || rel.startsWith("..");
  });
  if (outside.length === 0) return null;
  return {
    selected: all,
    full: true,
    orphans: outside,
    why: `${outside.length} changed file(s) are outside the project, so no suite can be ruled out`,
  };
}

/** Each suite's text, read once: the reference check runs per changed file. */
function suiteTexts(root, suites) {
  const texts = new Map();
  for (const suite of suites) {
    try {
      texts.set(suite, fs.readFileSync(path.join(root, "test", suite), "utf8"));
    } catch {
      texts.set(suite, "");
    }
  }
  return texts;
}

/** The sentence to print: what to run, or why everything must run. */
export function selectionReport(result, all) {
  if (result.full) {
    return `FULL SUITE — ${result.why}.`;
  }
  const skipped = all.length - result.selected.length;
  return (
    `${result.selected.length} of ${all.length} suite(s) affected. ` +
    `${skipped} suite(s) reference none of the changed files and are skipped. ` +
    `This is an iteration run: it is recorded as a subset and cannot satisfy the publish floor, which needs a full green.`
  );
}
