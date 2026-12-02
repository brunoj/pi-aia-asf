/**
 * The test-subset gate: proportional, and honest about what it cannot see.
 *
 * Moved out of `blockers.mjs` when that file outgrew the line limit ASF enforces on
 * everyone else — and because this gate now has its own rule (coverage) rather than
 * a regex, which is the kind of thing that deserves a file a reader can find.
 */
import path from "node:path";

import { executedText, IMPACT_DECLARED } from "./shell-text.mjs";
import { coversChange, selectedTests } from "./subset-coverage.mjs";
import { isSubsetCommand, isTestCommand, trailingStep } from "./suite-runs.mjs";

/** Read the command from the tool input, whatever the tool calls it. */
function str(input, keys) {
  for (const key of keys) {
    const v = input?.[key];
    if (typeof v === "string" && v.trim()) return v;
  }
  return "";
}

// The scope rule lives with the ledger that records the scope, so the gate and the
// recorder cannot drift apart. The gate used to carry its own narrower copy, which
// only recognised `.test`/`.spec` filenames — so `npx vitest run test/foo.mjs`, this
// repo's own convention, was recorded as a subset and steered as a full run.

/**
 * How an agent states the impact area. The gate used to read a `ctx.impactStated`
 * flag that nothing ever set, so its steer named an exit that did not exist and
 * the only real exit was the full suite — 320 of the 440 corpus steers. The exit
 * is now something the agent can actually type, and the steer names it.
 */

export function blockTestSubset(input, ctx = {}) {
  const command = str(input, ["command"]);
  if (!command) return { fired: false, scanned: 0 };
  const executed = executedText(command);
  if (!isTestCommand(executed)) return { fired: false, scanned: 0 };
  if (!isSubsetCommand(executed)) return { fired: false, scanned: 1, detail: "full run" };
  if (IMPACT_DECLARED.test(command)) return { fired: false, scanned: 1, detail: "impact area stated" };

  // Proportionality: a subset that covers every file this run changed is the right
  // run, not a shortcut. Without this the gate fired 655 times in one session and
  // every one of them pushed the agent toward a full suite it did not need.
  const touched = Array.isArray(ctx.touched) ? ctx.touched : [];
  const root = typeof ctx.root === "string" && ctx.root ? ctx.root : process.cwd();
  const coverage = touched.length > 0 ? coversChange(selectedTests(executed, root), touched, root) : null;
  if (coverage && coverage.covered) {
    return { fired: false, scanned: 1, detail: `the subset covers every changed file (${coverage.why})` };
  }

  const uncovered = coverage && coverage.uncovered.length > 0
    ? ` The subset does NOT cover: ${coverage.uncovered.map((f) => path.basename(f)).join(", ")}.`
    : "";
  return {
    fired: true,
    steerOnly: true,
    scanned: 1,
    rule: "test-subset-without-impact",
    reason:
      // The command is part of the text on purpose: two different subsets are
      // two different steers (the agent must be told WHICH run it skipped the
      // suite for), and the dedupe in index.ts keys on this exact string.
      `"${String(command).replace(/\s+/g, " ").slice(0, 120)}" runs a test SUBSET without stating the impact area.${uncovered} ` +
      `Autonomous exit: run the full suite (the default), or state the area you are testing by ` +
      `prefixing the command with ASF_IMPACT=<area> — e.g. ` +
      `ASF_IMPACT=billing npx vitest run test/billing.test.ts — so the subset is a decision ` +
      `rather than a shortcut.`,
  };
}


// ─── the exit code belongs to a later step ──────────────────────────────────

/**
 * `./test/run-all.sh | grep -c FAIL` exits with grep's status, not the suite's.
 *
 * This is the one shape where the recorded result is not merely imprecise but
 * backwards: grep exits 0 exactly when the suite printed FAIL, so a red suite is
 * recorded green and the publish floor accepts it. `greenFullRun` refuses such a run
 * outright; this steer says so at the moment it is typed, when it can still be fixed.
 */
export function blockCompoundTestExit(input, ctx = {}) {
  const command = str(input, ["command"]);
  if (!command) return { fired: false, scanned: 0 };
  const executed = executedText(command);
  if (!isTestCommand(executed)) return { fired: false, scanned: 0 };
  const trailing = trailingStep(executed);
  if (!trailing) return { fired: false, scanned: 1, detail: "the suite owns the exit code" };
  return {
    fired: true,
    steerOnly: true,
    scanned: 1,
    rule: "test-exit-from-trailing-step",
    reason:
      `"${String(command).replace(/\s+/g, " ").slice(0, 120)}" runs the suite and then \`${trailing.tail}\`, ` +
      `so the exit code you get back is ${trailing.operator === "|" ? "the pipe's" : "the last step's"}, not the suite's. ` +
      `A piped \`grep -c FAIL\` exits 0 exactly when the suite printed FAIL, so a red suite is recorded as green ` +
      `and the publish floor will accept it. Autonomous exit: run the suite on its own, or capture its status first: ` +
      `bash test/run-all.sh; status=$?; echo "$status"`,
  };
}
