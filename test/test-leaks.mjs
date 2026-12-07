/**
 * The leak detector, tested.
 *
 * It had no test, and it failed a full suite on a file this run could not have
 * made: a second account on this machine runs its own pi install, which writes
 * `asf-eslint-<pid>-<rand>.mjs` into the shared /tmp. The check counted every
 * `asf-*` entry that appeared during the run, so another user's temp file read as
 * this run's leak — and a leak check that cries wolf is a leak check that gets
 * switched off.
 *
 * Deterministic: the fixtures are files this process creates in a scratch dir, and
 * the ownership test passes the uid explicitly instead of needing a second account.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scratchDir, scratchRemove } from "../lib/scratch.mjs";
import { snapshotTmp, newLeaks, leakReport } from "./leaks.mjs";

let pass = 0;
let fail = 0;

function chk(name, ok, detail = "") {
  if (ok) {
    pass++;
    console.log(`  PASS  ${name}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

export async function run() {
  const dir = scratchDir("asf-leaks-test-");
  try {
    const uid = process.getuid();

    console.log("=== 1. snapshot lists the prefix, sorted ===");
    fs.mkdirSync(path.join(dir, "asf-b"));
    fs.mkdirSync(path.join(dir, "asf-a"));
    fs.mkdirSync(path.join(dir, "other-c"));
    const snap = snapshotTmp("asf-", dir);
    chk("both prefixed entries are listed", snap.includes("asf-a") && snap.includes("asf-b"));
    chk("an entry without the prefix is not", !snap.includes("other-c"));
    chk("the list is sorted", snap.join(",") === [...snap].sort().join(","));

    console.log("=== 2. a new entry is a leak ===");
    fs.mkdirSync(path.join(dir, "asf-new"));
    const leaks = newLeaks(["asf-a", "asf-b"], snapshotTmp("asf-", dir), { tmpdir: dir, uid });
    chk("the new entry is found", leaks.length === 1 && leaks[0] === "asf-new", leaks.join(","));

    console.log("=== 3. an entry that was already there is not ===");
    chk("nothing new means no leak", newLeaks(snapshotTmp("asf-", dir), snapshotTmp("asf-", dir), { tmpdir: dir, uid }).length === 0);

    console.log("=== 4. another user's entry is not this run's leak ===");
    // The temp-hygiene rule is "clean only what you created". A file owned by a
    // different uid is one this run cannot remove, so counting it fails the suite
    // for something no fix in this repo could change.
    const foreign = newLeaks(["asf-a"], snapshotTmp("asf-", dir), { tmpdir: dir, uid: uid + 1 });
    chk("an entry owned by another uid is ignored", foreign.length === 0, foreign.join(","));
    const beforeNew = snapshotTmp("asf-", dir).filter((n) => n !== "asf-new");
    chk("and the same entry is a leak for its owner", newLeaks(beforeNew, snapshotTmp("asf-", dir), { tmpdir: dir, uid }).length === 1);

    console.log("=== 5. an entry that vanished is not a leak ===");
    chk("a name with no file behind it is ignored", newLeaks([], ["asf-gone"], { tmpdir: dir, uid }).length === 0);

    console.log("=== 6. the report names what leaked ===");
    const report = leakReport(["asf-x", "asf-y"], dir);
    chk("it names each directory", report.includes(`${dir}/asf-x`) && report.includes(`${dir}/asf-y`));
    chk("it says how many", /left 2 temp directories/.test(report));
    chk("it says what to do instead", /scratchDir\(\)/.test(report));
    chk("no leaks means no report", leakReport([], dir) === "");

    console.log(`\n${pass} passed, ${fail} failed`);
    return fail === 0;
  } finally {
    scratchRemove(dir);
  }
}
