/**
 * The scratch-directory contract, and the leak detector that enforces it.
 *
 * The failure this exists for: the suite leaked 13,006 temp dirs into /tmp and
 * filled it. A full /tmp makes an unrelated `write` fail with
 * `Unknown system error -122`, which reads as a release bug and cost two failed
 * releases and a full suite re-run each before anyone connected it to the tests.
 *
 * The important case is not "a dir is removed on a normal exit" — the first fix
 * did that and still leaked, because `timeout` kills a slow suite with SIGTERM
 * and a default SIGTERM handler does NOT run `process.on("exit")`. So the dirs
 * survived exactly the runs long enough to be killed.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

import { scratchDir, scratchRemove, scratchLive } from "./scratch.mjs";
import { snapshotTmp, newLeaks, leakReport } from "./leaks.mjs";

let pass = 0, fail = 0;
// This suite drives its own child processes and reports its own verdict, so the
// harness must not try to infer one from a return value it never gets.
export const selfReports = true;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};
const section = (s) => console.log(`\n=== ${s} ===`);

const HERE = path.dirname(new URL(import.meta.url).pathname);

/** Run a snippet in a child, return its stdout. */
function child(code, { signal = null, waitMs = 1500 } = {}) {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, ["--input-type=module", "-e", code], { cwd: HERE });
    let out = "";
    let sent = false;
    proc.stdout.on("data", (d) => {
      out += d;
      // Signal only once the child has said it is ready. A fixed delay killed the
      // child before it started whenever the machine was busy (a parallel suite
      // run), and the test then failed on timing, not on cleanup.
      if (signal && !sent && out.includes("\n")) {
        sent = true;
        setTimeout(() => proc.kill(signal), waitMs);
      }
    });
    proc.on("close", () => resolve(out.trim()));
  });
}

section("1. a scratch dir is created, tracked, and removed");

const a = scratchDir("asf-scratch-test-");
const liveBefore = scratchLive();
chk("the dir exists", fs.existsSync(a), a);
chk("it is under the temp dir", a.startsWith(fs.realpathSync(os.tmpdir())));
chk("it is tracked", liveBefore >= 1, String(liveBefore));
scratchRemove(a);
chk("removing it removes it", !fs.existsSync(a));
chk("and untracks it", scratchLive() === liveBefore - 1, `${liveBefore} -> ${scratchLive()}`);

section("2. a normal exit cleans up");

const normal = await child(`
  import { scratchDir } from "./scratch.mjs";
  const d = scratchDir("asf-scratch-normal-");
  console.log(d);
`);
chk("the child printed its dir", normal.length > 0, normal);
chk("the dir is gone after a normal exit", !fs.existsSync(normal), normal);

section("3. SIGTERM cleans up too — the case that actually leaked");

const killed = await child(`
  import { scratchDir } from "./scratch.mjs";
  const d = scratchDir("asf-scratch-sigterm-");
  console.log(d);
  setInterval(() => {}, 1000);
`, { signal: "SIGTERM", waitMs: 100 });
chk("the child printed its dir before being killed", killed.length > 0, killed);
chk("the dir is gone after SIGTERM", !fs.existsSync(killed), killed);

section("4. the leak detector sees a leak and stays quiet without one");

// Per-process prefix: concurrent copies of this suite must not see each other's probes.
const PROBE = `asf-scratch-probe-${process.pid}-`;
const before = snapshotTmp(PROBE);
chk("no leaks when nothing was created", newLeaks(before, snapshotTmp(PROBE)).length === 0);
chk("the report is empty when there is nothing to report", leakReport([]) === "");

const probe = path.join(os.tmpdir(), `${PROBE}leak`);
fs.mkdirSync(probe, { recursive: true });
const after = snapshotTmp(PROBE);
const found = newLeaks(before, after);
chk("a dir created after the snapshot IS a leak", found.length === 1 && found[0] === `${PROBE}leak`, JSON.stringify(found));
chk("the report names the directory, not just a count", leakReport(found).includes(`${PROBE}leak`));
chk("the report says what a full /tmp breaks", /Unknown system error -122/.test(leakReport(found)));
chk("the report names the fix", /scratchDir/.test(leakReport(found)));
fs.rmSync(probe, { recursive: true, force: true });
chk("NEGATIVE: a dir that existed BEFORE the snapshot is not a leak", newLeaks(after, after).length === 0);

section("5. the detector's CLI is the one run-all.sh calls");

const snapFile = path.join(os.tmpdir(), `asf-scratch-snap-${process.pid}.txt`);
fs.writeFileSync(snapFile, snapshotTmp(PROBE).join("\n"));
const verifyClean = await child(`
  import { spawnSync } from "node:child_process";
  const r = spawnSync(process.execPath, ["./leaks.mjs", "verify", ${JSON.stringify(snapFile)}, ${JSON.stringify(PROBE)}], { encoding: "utf8" });
  console.log(r.status);
`);
chk("verify exits 0 when nothing leaked", verifyClean === "0", verifyClean);

fs.mkdirSync(probe, { recursive: true });
const verifyLeak = await child(`
  import { spawnSync } from "node:child_process";
  const r = spawnSync(process.execPath, ["./leaks.mjs", "verify", ${JSON.stringify(snapFile)}, ${JSON.stringify(PROBE)}], { encoding: "utf8" });
  console.log(r.status);
`);
chk("verify exits 1 when something leaked", verifyLeak === "1", verifyLeak);
fs.rmSync(probe, { recursive: true, force: true });
fs.rmSync(snapFile, { force: true });

section("6. the harness itself leaves nothing behind");

// The probe suite prints the state dir the harness gave it, and the check is that
// THAT dir is gone afterwards. Counting every new `asf-harness-state-*` dir instead
// failed under the parallel runner, where other suites' live dirs are expected.
const emptySuite = path.join(HERE, `test-zz-scratch-probe-${process.pid}.mjs`);
fs.writeFileSync(emptySuite, "export async function run() { console.log('STATE=' + process.env.ASF_STATE_ROOT); return true; }\n");
let probeOut = "";
try {
  probeOut = await child(`
    import { spawnSync } from "node:child_process";
    const r = spawnSync(process.execPath, ["harness.mjs", ${JSON.stringify(path.join(HERE, ".."))}, ${JSON.stringify(emptySuite)}], { encoding: "utf8", env: { ...process.env, ASF_STATE_ROOT: "" } });
    console.log(r.stdout);
  `);
} finally {
  fs.rmSync(emptySuite, { force: true });
}
const stateDir = (probeOut.match(/STATE=(\S+)/) || [])[1] || "";
chk("the harness gave the suite its own state dir", stateDir.includes("asf-harness-state-"), stateDir || probeOut.slice(0, 200));
chk("and removes it when the suite ends", stateDir !== "" && !fs.existsSync(stateDir), stateDir);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
