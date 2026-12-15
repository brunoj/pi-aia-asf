// Detect temp directories a suite run left behind.
//
// The suite leaked 13,006 dirs into /tmp and filled it. A full /tmp makes an
// unrelated `write` fail with `Unknown system error -122`, which reads as a
// release bug and costs a whole suite re-run to discover it is not.
//
// Fixing the three suites that leaked is not the durable part — the durable part
// is that the NEXT leak is caught by the run that causes it, instead of by a
// release failing a week later for a reason nobody can connect to the suite.
import fs from "node:fs";
import os from "node:os";
import { tempIsolationGaps } from "../lib/temp-isolation.mjs";

/**
 * Every temp entry whose name starts with `prefix`, sorted.
 *
 * `tmpdir` is a parameter so the detector can be tested against a fixture instead
 * of the real /tmp: a test that lists the machine's temp dir is a test whose result
 * depends on what else is running.
 */
export function snapshotTmp(prefix = "asf-", tmpdir = os.tmpdir()) {
  try {
    return fs
      .readdirSync(tmpdir)
      .filter((name) => name.startsWith(prefix))
      .sort();
  } catch {
    return [];
  }
}

/**
 * Who owns a temp entry, or null when it is already gone.
 *
 * The leak check used to count every `asf-*` entry that appeared during the run,
 * including entries another user on the same machine created — this box has a
 * second account whose pi install writes `asf-eslint-<pid>-<rand>.mjs` into the
 * shared /tmp, and a full suite failed on a file this run could not have made.
 * The temp-hygiene rule is "clean only what you created", so the check is the same
 * rule: an entry owned by someone else is not this run's leak.
 */
function ownerOf(name, tmpdir) {
  try {
    return fs.statSync(`${tmpdir}/${name}`).uid;
  } catch {
    return null;
  }
}

/** Entries present after a run that were not present before it, and that this uid owns. */
export function newLeaks(before, after, { tmpdir = os.tmpdir(), uid = typeof process.getuid === "function" ? process.getuid() : null } = {}) {
  const seen = new Set(before);
  return after.filter((name) => {
    if (seen.has(name)) return false;
    const owner = ownerOf(name, tmpdir);
    // Gone already, or not ours: neither is a leak this run can clean.
    return owner !== null && (uid === null || owner === uid);
  });
}

/** The message a leaking run prints — names the dirs, not just the count. */
export function leakReport(leaks, tmpdir = os.tmpdir()) {
  if (leaks.length === 0) return "";
  const shown = leaks.slice(0, 10).map((name) => `  ${tmpdir}/${name}`);
  const more = leaks.length > shown.length ? `\n  … and ${leaks.length - shown.length} more` : "";
  return (
    `LEAK: this run left ${leaks.length} temp director${leaks.length === 1 ? "y" : "ies"} behind.\n` +
    `${shown.join("\n")}${more}\n` +
    `A suite that does not clean up fills /tmp, and a full /tmp fails an unrelated write with\n` +
    `"Unknown system error -122" — which looks like a release bug. Use scratchDir() from\n` +
    `test/scratch.mjs instead of mkdtempSync, so cleanup cannot be forgotten.`
  );
}

// CLI: `node test/leaks.mjs snapshot` prints the current list; `verify <file>`
// compares against it and exits 1 on a leak. `project <root>` reports temp trees left
// INSIDE the project — a different defect from a leak in /tmp, and a worse one: a temp
// tree under the repo is not isolated, so a check that walks up from it finds the real
// project and can attest the wrong artifact.
if (import.meta.url === `file://${process.argv[1]}`) {
  const [mode, file, prefix] = process.argv.slice(2);
  if (mode === "snapshot") {
    process.stdout.write(snapshotTmp(prefix || "asf-").join("\n"));
  } else if (mode === "verify") {
    const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
    const leaks = newLeaks(before, snapshotTmp(prefix || "asf-"));
    if (leaks.length > 0) {
      console.error(leakReport(leaks));
      process.exit(1);
    }
  } else if (mode === "project") {
    const gaps = tempIsolationGaps({ root: file || process.cwd() });
    if (gaps.length > 0) {
      console.error(`TEMP ISOLATION: ${gaps.length} problem(s) in ${file || process.cwd()}`);
      for (const gap of gaps) console.error(`  - ${gap}`);
      process.exit(1);
    }
  } else {
    console.error("usage: leaks.mjs snapshot [prefix] | leaks.mjs verify <snapshot-file> [prefix] | leaks.mjs project [root]");
    process.exit(2);
  }
}
