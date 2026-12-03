// Scratch directories for the test suite.
//
// The mechanism lives in lib/scratch.mjs, because ASF's own non-test processes
// (the health tools, the baseline worktree, the release gates) leak the same way
// and had no shared mechanism at all. This file keeps the suite's two habits:
// the `asf-test-` prefix, and signal handlers wired at import — a suite is its own
// process, so a killed suite must still clean up.
import {
  scratchDir as sharedDir,
  scratchRemove,
  scratchLive,
  scratchSignals,
} from "../lib/scratch.mjs";

scratchSignals();

/** Create a temp dir that is removed when the process ends, however it ends. */
export function scratchDir(prefix = "asf-test-") {
  return sharedDir(prefix);
}

export { scratchRemove, scratchLive };
