/**
 * A temp tree is never inside the project.
 *
 * The failure this exists for, reported from a real project: its test helper created a
 * temp tree under `.bmx-tmp` INSIDE the repo, and a check (`attestFromBuiltPack`) walked
 * up from that temp tree and found the REAL pack instead of the temp one. The suite then
 * passed or failed for a reason that had nothing to do with the code under test — and the
 * workaround was "run the root suite with the default TMPDIR and the platform suite with
 * TMPDIR inside the repo", which is a hidden coupling between a test's verdict and an
 * ambient environment variable. A suite whose result depends on where TMPDIR points is
 * not a test; it is a coin flip with a stack trace.
 *
 * Two rules, both checkable:
 *
 *  1. **A temp tree lives outside the project.** Anything that resolves a path by walking
 *     up from a temp tree then cannot reach the real project, so a check cannot silently
 *     attest the wrong artifact.
 *  2. **TMPDIR is never inside the project.** If it is, every temp tree the suite makes is
 *     inside the repo, and rule 1 is violated by construction — no matter what the suite's
 *     own code does.
 *
 * This module is the rule; `scripts/temp-isolation.mjs` is the CLI the suite runs, and
 * `lib/scratch.mjs` refuses to create a temp tree that breaks it.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Is `p` the project root, or anywhere under it? Symlinks are resolved first. */
export function isInside(root, p) {
  if (!root || !p) return false;
  const real = (v) => {
    try {
      return fs.realpathSync(v);
    } catch {
      return path.resolve(v);
    }
  };
  const r = real(root);
  const t = real(p);
  // A root that IS the separator (`/`) must not become `//`, which no path starts with —
  // that made every path look outside `/`, so `safeTmpdir("/")` returned a directory and
  // the "no safe temp dir" refusal was unreachable.
  const prefix = r.endsWith(path.sep) ? r : r + path.sep;
  return t === r || t.startsWith(prefix);
}

/**
 * Is this entry name a temp tree?
 *
 * Deliberately narrow: `tmp` and `.tmp` and `tmp-1` and `.bmx-tmp` are temp trees;
 * `tmpTree`, `template` and `tmpdir` are not. A detector that flags ordinary source is a
 * detector people turn off.
 */
const STARTS_TMP = /^\.?tmp(?:[-_.].*)?$/i;
const ENDS_TMP = /[-_.]tmp(?:[-_.].*)?$/i;

export function isTempName(name) {
  if (typeof name !== "string" || !name) return false;
  return STARTS_TMP.test(name) || ENDS_TMP.test(name);
}

/** Temp-shaped entries directly inside the project — the ones a suite leaves behind. */
export function tempEntriesIn(root) {
  try {
    return fs.readdirSync(root).filter(isTempName).sort();
  } catch {
    return [];
  }
}

/**
 * Every way this project breaks the temp-isolation rule, as sentences a reviewer can act
 * on. Empty means isolated.
 */
export function tempIsolationGaps({ root, tmpdir = os.tmpdir() } = {}) {
  const gaps = [];
  if (!root) return gaps;
  if (isInside(root, tmpdir)) {
    gaps.push(
      `TMPDIR is inside the project (${tmpdir}) — every temp tree the suite makes lands under the repo, ` +
        "so anything that walks up from one finds the real project and a check can attest the wrong artifact; " +
        "point TMPDIR outside the project (e.g. ~/.cache/asf/tmp)",
    );
  }
  for (const name of tempEntriesIn(root)) {
    gaps.push(
      `a temp tree lives inside the project: ${name} — a check that walks up from it finds the real project, ` +
        "so the suite can pass or fail for the wrong reason; move it outside the repo (lib/scratch.mjs does this for you)",
    );
  }
  return gaps;
}

/**
 * A temp directory that is guaranteed outside `root`.
 *
 * Candidates are tried in order and the first that exists, is writable, and is outside the
 * project wins. Returns null when there is none — a caller must then refuse rather than
 * fall back to a temp tree inside the repo, because that is the defect.
 */
export function safeTmpdir(root = process.cwd()) {
  const candidates = [os.tmpdir(), path.join(os.homedir(), ".cache", "asf", "tmp"), "/var/tmp"];
  for (const candidate of candidates) {
    if (!candidate || isInside(root, candidate)) continue;
    try {
      fs.mkdirSync(candidate, { recursive: true });
      fs.accessSync(candidate, fs.constants.W_OK);
      return candidate;
    } catch {
      // not usable; try the next
    }
  }
  return null;
}
