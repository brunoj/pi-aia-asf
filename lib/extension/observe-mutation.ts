/**
 * The mutation clocks: one for the whole tree, one only for what a test can see.
 *
 * Split out of `tool-call.ts` when that file outgrew the line limit ASF enforces on
 * everyone else. It is also the piece worth reading on its own: the difference
 * between these two clocks is the difference between one full-suite run and 524.
 */
import path from "node:path";

import { testObservable } from "../gates/test-observable.mjs";
import { runtime } from "./runtime.ts";

/**
 * Advance the clock the SUITE gate compares against, but only for changes a test
 * can observe.
 *
 * A deploy script no test reads cannot invalidate a green suite. Treating it as if
 * it could is what made one session run the full suite 524 times, and eight times
 * in a single afternoon. The full clock (`lastMutationAt`) is untouched: the health
 * and browser gates measure the whole tree and still need every mutation.
 */
export function noteObservableMutation(file: string | null | undefined, root: string): void {
  if (!file) return;
  // The subset gate reads this list to decide whether a subset covers the change.
  // Kept to a recent window: a long session touches hundreds of files and the gate
  // only ever asks about the ones this run is still working on.
  const abs = path.resolve(file);
  runtime.touchedFiles = [...runtime.touchedFiles.filter((f) => f !== abs), abs].slice(-20);
  if (testObservable(file, root).observable) runtime.lastObservableMutationAt = Date.now();
}
