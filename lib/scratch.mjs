/**
 * Temp paths that clean themselves up, however the process ends.
 *
 * The failure this exists for: the suite created ~60 temp dirs, three suites never
 * removed theirs, and `process.on("exit")` did not run when `timeout` killed a slow
 * suite — 13,006 dirs accumulated and filled /tmp. A full /tmp makes an unrelated
 * `write` fail with `Unknown system error -122`, which reads as a release bug and
 * costs a whole suite re-run to discover it is not.
 *
 * Two lessons are encoded here rather than in a comment somewhere:
 *   - cleanup must be registered in ONE place, so a caller cannot forget it;
 *   - `process.on("exit")` is not enough. A default SIGTERM handler terminates the
 *     process WITHOUT running exit handlers, so the dirs survived exactly the runs
 *     that were slow enough to be killed — the ones that matter most.
 *
 * The signal half is opt-in (`scratchSignals`) because a library cannot know whether
 * it owns the process. A CLI entry point does; an extension loaded into a host does
 * not, and installing a SIGTERM handler there would hijack the host's shutdown.
 */
import fs from "node:fs";
import path from "node:path";
import { safeTmpdir } from "./temp-isolation.mjs";

const live = [];
let exitWired = false;
let signalsWired = false;

function sweep() {
  for (const dir of live.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      // "Already gone" is the goal, not an error. Anything else is a leak, and a
      // silent catch is how a leak becomes invisible: the suite reports green and
      // the directory is still there. Retry once, then say so.
      if (err && err.code === "ENOENT") continue;
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (again) {
        console.error(`scratch: could not remove ${dir}: ${again && again.message}`);
      }
    }
  }
}

function wireExit() {
  if (exitWired) return;
  exitWired = true;
  // Additive and safe in a host process: this never replaces an existing handler.
  process.on("exit", sweep);
}

/**
 * Also sweep when the process is killed. Only a CLI entry point should call this —
 * see the note at the top of the file.
 */
export function scratchSignals() {
  if (signalsWired) return;
  signalsWired = true;
  wireExit();
  for (const [signal, code] of [["SIGTERM", 143], ["SIGINT", 130], ["SIGHUP", 129]]) {
    process.on(signal, () => {
      sweep();
      process.exit(code);
    });
  }
}

/**
 * Create a temp dir that is removed when the process ends, however it ends.
 *
 * The directory is guaranteed OUTSIDE the project. A temp tree inside the repo is not
 * isolated: anything that resolves a path by walking up from it finds the real project,
 * so a check can attest the wrong artifact and the suite passes or fails for a reason
 * that has nothing to do with the code. A real project hit exactly this — its helper made
 * a temp tree under `.bmx-tmp` and a pack attestation walked up to the real pack — and the
 * workaround was "run this suite with TMPDIR inside the repo", which is a hidden coupling
 * between a verdict and an environment variable.
 *
 * `root` defaults to the current directory, which is the project for a CLI and for a
 * suite. A caller that knows better passes the project root.
 */
export function scratchDir(prefix = "asf-", { root = process.cwd() } = {}) {
  wireExit();
  const base = safeTmpdir(root);
  if (!base) {
    // Refusing is the point: falling back to a temp tree inside the repo is the defect.
    throw new Error(
      `scratch: no temp directory outside ${root} is usable — refusing to create one inside the project ` +
        "(a temp tree under the repo is not isolated: a walk-up from it finds the real project)",
    );
  }
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(base, prefix)));
  live.push(dir);
  return dir;
}

/** A path inside a fresh scratch dir — for tools that need a file, not a directory. */
export function scratchFile(prefix = "asf-", name = "file") {
  return path.join(scratchDir(prefix), name);
}

/** Remove one scratch dir early (a caller that wants the space back before exit). */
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
