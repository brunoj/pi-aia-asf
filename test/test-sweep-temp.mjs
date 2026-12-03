/**
 * The sweep: ASF removes its own temp artefacts, and nothing else.
 *
 * The limits are the whole point, so most of these are negative controls — a sweep
 * that removes too much is worse than no sweep. On this machine two log files were
 * open by running processes while a pattern sweep would have deleted them.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { candidates, isHeld, openTargets, sizeOf } from "../scripts/sweep-temp.mjs";
import { scratchDir } from "./scratch.mjs";

let pass = 0, fail = 0;
export const selfReports = true;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOUR = 3600_000;
const tmp = scratchDir("asf-sweep-test-");

/** Make an entry with a chosen age, in the sweep's own fixture dir. */
function make(name, { ageHours = 48, bytes = 10 } = {}) {
  const abs = path.join(tmp, name);
  fs.mkdirSync(abs, { recursive: true });
  fs.writeFileSync(path.join(abs, "f"), "x".repeat(bytes));
  const when = new Date(Date.now() - ageHours * HOUR);
  fs.utimesSync(abs, when, when);
  return abs;
}

console.log("=== 1. only the prefix is a candidate ===");
const mine = make("asf-old");
const theirs = make("bmx-old");
const res = candidates({ tmpdir: tmp, prefix: "asf-", hours: 24, open: new Set() });
chk("an old asf- entry is removable", res.removable.some((e) => e.name === "asf-old"), res.removable.map((e) => e.name).join(","));
chk("NEGATIVE: another project's entry is never a candidate", !res.removable.some((e) => e.name === "bmx-old"));
chk("NEGATIVE: and it is not in the young or held lists either", ![...res.young, ...res.held].some((e) => e.name === "bmx-old"));
chk("the fixture really exists", fs.existsSync(mine) && fs.existsSync(theirs));

console.log("=== 2. only old entries are candidates ===");
make("asf-fresh", { ageHours: 0 });
const res2 = candidates({ tmpdir: tmp, prefix: "asf-", hours: 24, open: new Set() });
chk("a fresh entry is not removable", !res2.removable.some((e) => e.name === "asf-fresh"));
chk("it is reported as young, not silently ignored", res2.young.some((e) => e.name === "asf-fresh"), res2.young.map((e) => e.name).join(","));
chk("the age limit is honoured", candidates({ tmpdir: tmp, prefix: "asf-", hours: 0, open: new Set() }).removable.some((e) => e.name === "asf-fresh"));

console.log("=== 3. anything a live process holds open is kept ===");
const held = make("asf-held");
const openFile = path.join(held, "f");
const fd = fs.openSync(openFile, "r");
try {
  const open = openTargets();
  chk("the open file is visible in /proc", open.has(openFile), openFile);
  chk("so its directory is held", isHeld(held, open));
  const res3 = candidates({ tmpdir: tmp, prefix: "asf-", hours: 24, open });
  chk("NEGATIVE: a held entry is not removable", !res3.removable.some((e) => e.name === "asf-held"));
  chk("and it is reported as held", res3.held.some((e) => e.name === "asf-held"), res3.held.map((e) => e.name).join(","));
} finally {
  fs.closeSync(fd);
}
const res4 = candidates({ tmpdir: tmp, prefix: "asf-", hours: 24, open: openTargets() });
chk("once closed, it becomes removable", res4.removable.some((e) => e.name === "asf-held"));

console.log("=== 4. sizeOf counts the tree, not just the dir ===");
const sized = make("asf-sized", { bytes: 1000 });
chk("sizeOf finds the bytes", sizeOf(sized) >= 1000, String(sizeOf(sized)));
chk("NEGATIVE: a missing path is zero, not a throw", sizeOf(path.join(tmp, "nope")) === 0);

console.log("=== 5. the CLI is a dry run unless --apply, and only ever on --tmpdir ===");
// The CLI is pointed at a fixture, never at the real temp dir. This is the fix for
// the incident: a test that runs `--apply` against os.tmpdir() deletes real data the
// moment one check inside the sweep is wrong. It deleted 1.65 GB of recordings.
const cli = scratchDir("asf-cli-fixture-");
const mk = (name) => {
  const abs = path.join(cli, name);
  fs.mkdirSync(abs, { recursive: true });
  fs.writeFileSync(path.join(abs, "f"), "x");
  return abs;
};
const a = mk("asf-a");
const b = mk("asf-b");
const other = mk("bmx-other");
const run = (args) => execFileSync(process.execPath, ["scripts/sweep-temp.mjs", "--tmpdir", cli, ...args], { cwd: ROOT, encoding: "utf8" });
const dry = run(["--older-than", "0"]);
chk("a dry run says it would sweep", /would sweep/.test(dry), dry.trim().split("\n").pop());
chk("and says how to apply it", /--apply/.test(dry));
chk("NEGATIVE: the dry run removed nothing", fs.existsSync(a) && fs.existsSync(b));
const applied = run(["--older-than", "0", "--apply"]);
chk("--apply removes them", !fs.existsSync(a) && !fs.existsSync(b), applied.trim().split("\n").pop());
chk("and reports what it swept", /swept 2 entr/.test(applied), applied.trim().split("\n").pop());
chk("NEGATIVE: it did not touch another project's entry", fs.existsSync(other));
chk("NEGATIVE: the fixture dir itself survived", fs.existsSync(cli));

console.log("=== 6. a bad age limit is refused, not defaulted ===");
let refused = false;
try {
  execFileSync(process.execPath, ["scripts/sweep-temp.mjs", "--older-than", "soon"], { cwd: ROOT, encoding: "utf8", stdio: "pipe" });
} catch (e) {
  refused = e.status === 2;
}
chk("a non-numeric age exits 2", refused);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
