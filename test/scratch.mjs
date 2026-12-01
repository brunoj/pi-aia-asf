// Scratch directories that clean themselves up.
//
// The suite creates ~60 temp dirs. Three suites never removed theirs, and the
// harness's own exit handler did not run when `timeout` killed a slow suite —
// 13,006 dirs accumulated and filled /tmp. A full /tmp makes an unrelated
// `write` fail with `Unknown system error -122`, which reads as a release bug
// and costs a whole suite re-run to discover it is not.
//
// Two lessons are encoded here rather than in a comment somewhere:
//   - cleanup must be registered in ONE place, so a suite cannot forget it;
//   - `process.on("exit")` is not enough. A default SIGTERM handler terminates
//     the process WITHOUT running exit handlers, so the dirs survived exactly
//     the runs that were slow enough to be killed — the ones that matter most.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const live = [];
let wired = false;

function sweep() {
  for (const dir of live.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // A directory that is already gone is the goal, not an error.
    }
  }
}

function wire() {
  if (wired) return;
  wired = true;
  process.on("exit", sweep);
  for (const [signal, code] of [["SIGTERM", 143], ["SIGINT", 130], ["SIGHUP", 129]]) {
    process.on(signal, () => {
      sweep();
      process.exit(code);
    });
  }
}

/** Create a temp dir that is removed when the process ends, however it ends. */
export function scratchDir(prefix = "asf-test-") {
  wire();
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  live.push(dir);
  return dir;
}

/** Remove one scratch dir early (a test that wants to prove the removal works). */
export function scratchRemove(dir) {
  const at = live.indexOf(dir);
  if (at >= 0) live.splice(at, 1);
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // already gone
  }
}

/** How many dirs this process still owns — the leak assertion. */
export function scratchLive() {
  return live.length;
}
