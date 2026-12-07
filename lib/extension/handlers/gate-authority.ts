/**
 * The gate authority ladder: earned, and revocable.
 *
 * Split out of `tool-call.ts` (0.21.18): the handler had outgrown the file limit ASF
 * enforces on everyone else, and "how much power may this gate have" is a question
 * about the authority, not about the tool call that happened to trigger it.
 *
 * Both halves were broken in the same way — a mechanism that existed and nothing
 * invoked:
 *
 *   - `eligibility` was never called, so every gate stayed on probation forever and
 *     the delivery report described a ladder with no rungs;
 *   - `blocksThisRun` was cumulative across the session, so a gate that blocked once
 *     in each of four runs was demoted as if it had blocked four times in one.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { gateStats, authority } from "../gate-state.ts";
import { numberConfig } from "../run.ts";

function appendTransition(pi: ExtensionAPI, data: unknown): void {
  try {
    (pi as unknown as { appendEntry?: (t: string, d?: unknown) => void }).appendEntry?.("asf-gate-transition", data);
  } catch {
    /* reported where possible */
  }
}

/**
 * P44: authority is EARNED. A gate may act once it has been quiet AND has caught
 * something — promotion proves power, not quiet, because a gate that never fires looks
 * exactly like a gate that works.
 */
export function checkPromotion(pi: ExtensionAPI, gate: string, deps: { stats?: typeof gateStats; authority?: typeof authority } = {}): void {
  // The dependencies are explicit so the ladder can be driven by a test. jiti hands
  // every import its own module instance, so a suite cannot populate the handler's
  // `gateStats` from outside — and a function whose only test is a source-text
  // assertion is a function nobody has run.
  const stats = deps.stats || gateStats;
  const auth = deps.authority || authority;
  const s = stats[gate];
  if (!s) return;
  const e = auth.eligibility(gate, {
    cleanRuns: Math.max(0, s.verdicts - s.fired),
    caughtCases: s.fired,
    falsePositives: s.confirmedFalse,
    verdicts: s.verdicts,
  });
  if (!e.promote) return;
  const t = auth.transition({
    gate,
    to: "active",
    reason: `earned: ${s.verdicts} verdicts, ${s.fired} caught, ${s.confirmedFalse} confirmed false`,
  });
  if (!t.ok || !t.transition) return;
  appendTransition(pi, t.transition);
}

/** P45: a gate that blocks repeatedly in one run is interrupting, not guarding. */
export function checkDemotion(
  pi: ExtensionAPI,
  gate: string,
  opts: { config?: Record<string, unknown>; stats?: typeof gateStats; authority?: typeof authority } = {},
): void {
  const config = opts.config || {};
  const stats = opts.stats || gateStats;
  const auth = opts.authority || authority;
  const s = (stats[gate] ||= { verdicts: 0, fired: 0, examinedNothing: 0, confirmedFalse: 0, blocks: 0 });
  s.blocks++;
  const check = auth.checkBudget(gate, {
    blocksThisRun: s.blocks,
    verdicts: s.verdicts,
    falsePositives: s.confirmedFalse,
    budgets: {
      falsePositiveBudget: numberConfig(config, "gate.falsePositiveBudget", 0.05),
      blocksPerRunBudget: numberConfig(config, "gate.blocksPerRunBudget", 3),
    },
  });
  if (!check.demote || !check.report) return;
  // `checkBudget` already recorded the transition in the authority log. Recording a
  // hand-built `{gate, to, reason}` here instead of the real object dropped `from`,
  // `at` and `evidence` — so the transcript could not say what the gate was demoted
  // FROM, which is the one thing a power change has to make visible.
  appendTransition(pi, check.transition || { gate, to: "demoted", reason: check.reasons.join("; ") });
}
