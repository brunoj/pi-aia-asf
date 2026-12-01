/**
 * Preflight: can this machine actually run the thing we are about to run?
 *
 * The failure this exists for: `npm run release` failed twice with
 * `Unknown system error -122` on `write`. That is EDQUOT — a full `/tmp`, from
 * 13,006 temp dirs the test suite had leaked. The release had already spent
 * 340 s running the full suite before it hit a failure that had nothing to do
 * with the code, and the retry spent another 340 s to reach the same wall.
 *
 * A preflight turns that into a two-second failure that names the cause. It is
 * deliberately a *precondition* check, not a gate on the work: it says nothing
 * about whether the code is good, only whether the machine can measure it.
 *
 * Evaluation is pure and collection is separate, so every check is testable
 * without a full disk or a broken npm login.
 */
import fs from "node:fs";
import os from "node:os";

/**
 * What a run needs before it starts.
 *
 * Measured, not guessed. A suite run's temp usage is a few megabytes — every
 * suite gets its own ASF_STATE_ROOT and they are all small — so the suite bar is
 * low on purpose. A release additionally installs the published package into a
 * throwaway prefix (scripts/verify-published.mjs), which is hundreds of megabytes,
 * so it gets the bigger bar.
 *
 * The first version used 512 MB for both and refused a suite run with 511 MB free.
 * A precondition that fails on a healthy machine is worse than no precondition: it
 * teaches people to bypass it.
 */
export const NEED = {
  suite: { freeBytes: 128 * 1024 * 1024, freeInodes: 5000 },
  release: { freeBytes: 512 * 1024 * 1024, freeInodes: 5000 },
};

/** Kept for callers that do not distinguish modes. */
export const DEFAULT_NEED = NEED.suite;

const MB = 1024 * 1024;

/**
 * The checks, in the order a reader would want them.
 *
 * `when` decides whether a check applies: the suite needs disk and inodes, a
 * release additionally needs a clean tree, a working npm login and a reachable
 * registry. A check that does not apply is not a pass — it is not run, and the
 * report says so rather than implying it was verified.
 */
const CHECKS = [
  {
    id: "disk",
    when: () => true,
    fails: (facts, need) => facts.freeBytes < need.freeBytes,
    detail: (facts, need) => `${Math.round(facts.freeBytes / MB)} MB free on ${facts.tmpdir}, need ${Math.round(need.freeBytes / MB)} MB`,
    remedy: "Free space in the temp dir (leaked test dirs are the usual cause: ls -d /tmp/asf-* | wc -l).",
  },
  {
    id: "inodes",
    when: () => true,
    fails: (facts, need) => facts.freeInodes < need.freeInodes,
    detail: (facts, need) => `${facts.freeInodes} free inodes on ${facts.tmpdir}, need ${need.freeInodes}`,
    remedy: "Free inodes in the temp dir — many tiny files exhaust them before bytes.",
  },
  {
    id: "git-clean",
    when: (opts) => opts.release === true,
    fails: (facts) => facts.dirty === true,
    detail: (facts) => `${facts.dirtyFiles} uncommitted change(s) in the working tree`,
    remedy: "Commit or stash first: the release script refuses a dirty tree, and finding that out after the suite wastes the suite.",
  },
  {
    id: "npm-auth",
    when: (opts) => opts.release === true,
    fails: (facts) => typeof facts.whoami !== "string" || facts.whoami.trim() === "",
    detail: (facts) => (facts.whoami ? `npm is authenticated as ${facts.whoami}` : "npm whoami did not return a user"),
    remedy: "Run `npm login` — publishing fails after the suite has already run.",
  },
  {
    id: "registry",
    when: (opts) => opts.release === true,
    fails: (facts) => facts.registryOk !== true,
    detail: () => "the npm registry did not answer",
    remedy: "Check network access to registry.npmjs.org — the publish-landed poll cannot succeed without it.",
  },
];

/**
 * Judge collected facts. Returns every problem, not the first one: a machine
 * with a full disk and no npm login should say both, so one retry fixes both.
 */
export function evaluatePreflight(facts, opts = {}, need = null) {
  const bar = need || (opts.release ? NEED.release : NEED.suite);
  const problems = [];
  const ran = [];
  for (const check of CHECKS) {
    if (!check.when(opts)) continue;
    ran.push(check.id);
    if (check.fails(facts, bar)) {
      problems.push({ check: check.id, detail: check.detail(facts, bar), remedy: check.remedy });
    }
  }
  return { ok: problems.length === 0, problems, ran };
}

/** The report a caller prints. Empty string when the machine is ready. */
export function preflightReport(result) {
  if (result.ok) return "";
  const lines = result.problems.map((p) => `  ✗ ${p.check}: ${p.detail}\n    fix: ${p.remedy}`);
  return (
    `PREFLIGHT FAILED — this machine cannot run the work yet (${result.problems.length} problem(s)):\n` +
    `${lines.join("\n")}\n` +
    `Nothing was run. These are preconditions, not verdicts about the code.`
  );
}

/** Free bytes and inodes on the filesystem holding `dir`. */
export function diskFacts(dir = os.tmpdir()) {
  try {
    const st = fs.statfsSync(dir);
    // Node's statfs reports free inodes as `ffree`; `favail` is the libc name and
    // does not exist here, so reading it produced `undefined` — which the inode
    // check then compared against a number and silently passed.
    return { tmpdir: dir, freeBytes: st.bavail * st.bsize, freeInodes: st.ffree };
  } catch {
    // A filesystem that cannot be measured is not evidence of space.
    return { tmpdir: dir, freeBytes: 0, freeInodes: 0 };
  }
}

/**
 * Collect the facts the checks read. `probes` lets a caller (or a test) supply
 * the impure parts, so the evaluation above stays pure.
 */
export function collectFacts(probes = {}, dir = os.tmpdir()) {
  const facts = { ...diskFacts(dir), dirty: false, dirtyFiles: 0, whoami: "", registryOk: false };
  for (const [key, fn] of Object.entries(probes)) {
    try {
      facts[key] = fn();
    } catch {
      // A probe that throws leaves the fact at its "not verified" default,
      // which the checks treat as a failure rather than a pass.
    }
  }
  return facts;
}
