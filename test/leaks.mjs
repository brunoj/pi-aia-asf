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

/** Every temp entry whose name starts with `prefix`, sorted. */
export function snapshotTmp(prefix = "asf-") {
  try {
    return fs
      .readdirSync(os.tmpdir())
      .filter((name) => name.startsWith(prefix))
      .sort();
  } catch {
    return [];
  }
}

/** Entries present after a run that were not present before it. */
export function newLeaks(before, after) {
  const seen = new Set(before);
  return after.filter((name) => !seen.has(name));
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
// compares against it and exits 1 on a leak.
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
  } else {
    console.error("usage: leaks.mjs snapshot [prefix] | leaks.mjs verify <snapshot-file> [prefix]");
    process.exit(2);
  }
}
