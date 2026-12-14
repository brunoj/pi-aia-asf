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
import path from "node:path";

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
    id: "quota",
    when: () => true,
    // Only when statfs says there IS room. If it says there is not, `disk` already
    // reports it and a second line for the same cause is noise, not thoroughness.
    fails: (facts, need) => facts.freeBytes >= need.freeBytes && facts.probeOk !== true,
    detail: (facts, need) => {
      const asked = Math.round(need.freeBytes / MB);
      const probed = Math.round((facts.probeProbed || 0) / MB);
      const capped = probed > 0 && probed < asked ? ` (probed ${probed} MB of ${asked} MB — a larger write would consume RAM)` : "";
      return `cannot write ${asked} MB to ${facts.tmpdir} (${facts.probeError || "not probed"})${capped} — a per-user quota is invisible to statfs`;
    },
    remedy: "Free your own temp space: node scripts/sweep-temp.mjs --apply (it only touches /tmp/asf-*), or set TMPDIR elsewhere.",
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

/**
 * Can this machine actually WRITE the bytes the bar requires?
 *
 * `statfs` answers a different question. `/tmp` here is a tmpfs with a per-user
 * quota, and a spent quota leaves statfs reporting hundreds of megabytes free while
 * every write fails with EDQUOT — which Node reports as "Unknown system error -122".
 * That is exactly how 0.23.0 was published and then could not be verified: preflight
 * passed with 611 MB free, and the install gate died on a 400 MB write.
 *
 * So the check writes. But it writes a BOUNDED amount, because on tmpfs the bytes
 * are RAM: a 512 MB probe on a 7 GB machine that already has 4.6 GB in use is the
 * very failure it is meant to prevent. The first version wrote the full bar and
 * could have OOM-killed the machine it was checking.
 *
 * Two facts, therefore, not one:
 *   - a small real write, which catches an exhausted quota at any size (EDQUOT is
 *     immediate, so 64 MB is as good as 512 MB for that case);
 *   - available RAM, when the target is tmpfs, because that is what a large write
 *     would actually consume.
 *
 * A shortfall between the cap and the bar is not detected. That is a deliberate
 * trade: a precondition that can kill the machine is worse than one that misses a
 * narrow case.
 */
export const PROBE_CAP_BYTES = 64 * MB;
const TMPFS_MAGIC = 0x01021994;

/** True when `dir` lives on tmpfs, where every byte written is a byte of RAM. */
export function isTmpfs(dir = os.tmpdir()) {
  try {
    return fs.statfsSync(dir).type === TMPFS_MAGIC;
  } catch {
    return false;
  }
}

/** MemAvailable from /proc/meminfo — 0 when it cannot be read. */
export function memAvailableBytes() {
  try {
    const m = fs.readFileSync("/proc/meminfo", "utf8").match(/^MemAvailable:\s+(\d+) kB/m);
    return m ? Number(m[1]) * 1024 : 0;
  } catch {
    return 0;
  }
}

/**
 * Prove a directory can take a write of `bytes` without actually writing them.
 *
 * `freeBytes`, `memAvailable` and `tmpfs` are injectable so a test can assert the
 * decision without depending on the machine it runs on. A test that reads the real
 * numbers goes red on a loaded host for reasons that have nothing to do with the code
 * — and a suite that is red for the wrong reason is a suite people stop reading.
 *
 * `tmpfs` matters as much as the numbers: on the development box /tmp is a tmpfs, and
 * inside a container it is not. The same test then takes a different branch, so the
 * RAM guard silently stops being exercised exactly where flows are meant to run.
 */
export function probeWritable(
  dir = os.tmpdir(),
  bytes = DEFAULT_NEED.freeBytes,
  { memAvailable = null, freeBytes = null, tmpfs = null } = {},
) {
  const free = freeBytes === null ? diskFacts(dir).freeBytes : freeBytes;
  const required = bytes;
  if (free < bytes) {
    return { ok: false, probed: 0, required, error: `${Math.round(free / MB)} MB free, need ${Math.round(bytes / MB)} MB` };
  }
  const onTmpfs = tmpfs === null ? isTmpfs(dir) : tmpfs;
  if (onTmpfs) {
    const avail = memAvailable === null ? memAvailableBytes() : memAvailable;
    if (avail > 0 && avail < bytes) {
      return {
        ok: false,
        probed: 0,
        required,
        error: `${Math.round(avail / MB)} MB RAM available and ${dir} is tmpfs, need ${Math.round(bytes / MB)} MB`,
      };
    }
  }
  const probed = Math.min(bytes, PROBE_CAP_BYTES);
  const probe = path.join(dir, `asf-probe-${process.pid}-${Date.now()}`);
  try {
    writeBytes(probe, probed);
    return { ok: true, probed, required, tmpfs: onTmpfs };
  } catch (e) {
    return { ok: false, probed: 0, required, tmpfs: onTmpfs, error: String((e && e.code) || (e && e.message) || e) };
  } finally {
    try {
      fs.unlinkSync(probe);
    } catch {
      // never created, or already gone
    }
  }
}

/** Write `bytes` in bounded chunks — one 512 MB buffer would be its own failure. */
function writeBytes(file, bytes) {
  const chunk = Buffer.alloc(Math.min(8 * MB, bytes));
  const fd = fs.openSync(file, "w");
  try {
    for (let written = 0; written < bytes; ) {
      const n = Math.min(chunk.length, bytes - written);
      fs.writeSync(fd, chunk, 0, n);
      written += n;
    }
  } finally {
    fs.closeSync(fd);
  }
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
export function collectFacts(probes = {}, { dir = os.tmpdir(), need = DEFAULT_NEED } = {}) {
  const facts = {
    ...diskFacts(dir),
    dirty: false,
    dirtyFiles: 0,
    whoami: "",
    registryOk: false,
    probeOk: false,
    probeError: "",
    probeProbed: 0,
    probeRequired: 0,
  };
  // The probe is a fact like any other, and it is collected here rather than in the
  // CLI so that "a probe that throws is not a pass" holds for it too.
  const probe = probeWritable(dir, need.freeBytes);
  facts.probeOk = probe.ok;
  facts.probeError = probe.error || "";
  facts.probeProbed = probe.probed || 0;
  facts.probeRequired = probe.required || 0;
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
