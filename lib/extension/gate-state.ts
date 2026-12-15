/**
 * Session gate state: the ledger, the authority, and the counters the handlers
 * mutate. One module so a handler can append evidence without importing the
 * extension entry point (which would be an import cycle).
 */

import { createLedger } from "../gates/ledger.mjs";
import { createAuthority } from "../gates/authority.mjs";

export const ledger = createLedger();
export const authority = createAuthority();

export interface GateStat {
  verdicts: number;
  fired: number;
  /**
   * Verdicts where the gate examined NOTHING. This used to be counted as
   * `confirmedFalse`, which made a gate that could not measure look like a gate that
   * was wrong — and `checkBudget` demotes on the false-positive rate. "I could not
   * look" and "I looked and you were right" are different facts.
   */
  examinedNothing: number;
  /** Verdicts where the gate fired on correct work. Nothing sets this yet; it is not a pass. */
  confirmedFalse: number;
  blocks: number;
}
export const gateStats: Record<string, GateStat> = {};

/** suite-run attempts awaiting their result, keyed by toolCallId. */
export const pendingSuiteRuns = new Map<string, Record<string, unknown>>();

/**
 * A release/clean-room command that has started and is waiting for its exit code.
 * Paired with `tool_result`, so the recorded result is what the command returned
 * rather than what anyone says it returned.
 */
export const pendingCleanRoom = new Map<string, { package: string; command: string; root?: string }>();
/**
 * A release command that has started and is waiting for its output.
 *
 * A release is a terminal evidence kind, and the entry is derived from what the
 * pipeline PRINTED — the version the registry served and whether the published
 * artifact was verified. Paired with `tool_result` so the recorded ship is the one
 * that actually happened, not one an agent says happened.
 */
export const pendingRelease = new Map<string, { command: string; root?: string }>();
/** Completed suite runs — the fact the push gate checks for. */
export const suiteRuns: Array<{ scope: string; exitCode: number; command: string; durationMs: number; testCount: number | string; at?: number; root?: string }> = [];

// `dirtyCache` and `lastSettleDecision` used to be declared here as well as on
// `runtime`, and nothing ever assigned the copies here: every reader used
// `runtime.dirtyCache` / `runtime.lastSettleDecision`. Two declarations of one
// piece of state is how a gate ends up reading a value nobody writes — the same
// shape as the `impactStated` flag that made the subset gate unclosable.

export let webTouched = false;

// ─── P1/P4/P5/P6 runtime state ─────────────────────────────────────────────────

/** A card waiting to be delivered at the next actionable boundary. */
export let pendingCard: { text: string; reason: string } | null = null;
/** P5: machine-authored turns since the last human one, and the last re-anchor. */
export let machineTurnsSinceHuman = 0;
export let lastReanchorAt = 0;
export const REANCHOR_AFTER_MACHINE_TURNS = 25;
export const REANCHOR_MIN_INTERVAL_MS = 30 * 60 * 1000;
/** P6: source mutations since the last test run in this run. */
export let blindMutations = 0;
export let blindNudged = false;
export const BLIND_EDIT_NUDGE_AFTER = 11;
/** Steers ASF wants to deliver (blocker steers, ladder rule text, nudges). */
export const pendingSteers: string[] = [];
/** Never deliver the same steer text twice in a session. */
export const deliveredSteers = new Set<string>();

/**
 * P2: persisted evidence is deduplicated by content. The traces held 97,278
 * gate-verdict entries with 13 distinct contents — every session wrote the
 * byte-identical verdict at every settle. After the first write it carries no
 * information. Events (gate-block, suite-run, transitions) are never deduped:
 * they are what a trace study measures.
 */
/**
 * The lifecycle vocabulary: things that happened, recorded for the transcript and the
 * report, read by no gate. It has to be stated next to `ENTRY_KINDS` (the evidence a gate
 * judges) because the two were drifting apart — kinds emitted but absent from both came
 * back from the ledger as `unknown entry kind` and were written up as rejected evidence.
 * `test-evidence-kinds.mjs` asserts every kind ASF emits lands in exactly one of them.
 */
export const EVENT_KINDS = new Set([
  "gate-error", "run-restored", "gate-block", "suite-run", "spec-transition",
  "browser-verify", "browser-na", "health-run", "run-open", "run-close", "park",
  "steer", "passive",
  // Emitted since the list was written; each was being rejected by the ledger validator.
  "run-cleared", "state-migrated", "park-suppressed", "tracked",
  "decision-read", "decision-cite", "decision-record", "decision-supersede", "decision-unread",
  "obligations-installed",
]);
export const persistedVerdicts = new Set<string>();
export let passiveHeartbeatWritten = false;
/** Re-anchoring is time-rate-limited AND count-limited per run. */
export const MAX_REANCHORS_PER_RUN = 5;

/**
 * Reset the gate state that belongs to ONE RUN.
 *
 * `webTouched` is the sharpest case: a web change in run A demanded browser evidence
 * for run B, which had touched no web at all — a gap the agent could not close
 * because there was nothing to verify.
 */
export function resetRunScoped(): void {
  webTouched = false;
  // `blocksThisRun` is read by the demotion budget and was cumulative across the whole
  // session: a gate that blocked once in each of four runs was demoted as if it had
  // blocked four times in one.
  for (const g of Object.keys(gateStats)) gateStats[g].blocks = 0;
  blindMutations = 0;
  blindNudged = false;
  pendingCard = null;
  passiveHeartbeatWritten = false;
}

/** Record one gate verdict. `scanned: 0` is examined-nothing, never a pass. */
export function recordVerdict(gate: string, v: { fired?: boolean; scanned?: number }): void {
  const s = (gateStats[gate] ||= { verdicts: 0, fired: 0, examinedNothing: 0, confirmedFalse: 0, blocks: 0 });
  s.verdicts++;
  if (v.fired) s.fired++;
  if (v.scanned === 0) s.examinedNothing++;
}
