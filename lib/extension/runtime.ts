/**
 * Mutable session state.
 *
 * Every field here is written by a handler and read by a later one, so it lives
 * in a single object rather than as loose module-level `let`s: an imported
 * binding is read-only across modules, and a scattered global is what made the
 * 2026-11-07 loop possible in the first place (state nobody owned).
 */

import { createTracked, type TrackedState } from "../gates/tracked.mjs";

/** P5: machine turns before a re-anchor is due. */
export const REANCHOR_AFTER_MACHINE_TURNS = 25;
/** P5: and never more often than this, however many turns pass. */
export const REANCHOR_MIN_INTERVAL_MS = 30 * 60 * 1000;
/** P6: source mutations without a test before the blind-edit nudge. */
export const BLIND_EDIT_NUDGE_AFTER = 11;

export interface RuntimeState {
  /** Memoised dirty-tree answer, refreshed at most once per tool call. */
  dirtyCache: { at: number; dirty: boolean } | null;
  lastSettleDecision: { missing: string[] } | null;
  webTouched: boolean;
  /**
   * How many times each steer-mode gate has fired this run.
   *
   * A steer is guidance, and guidance that repeats is noise: the corpus had 320
   * `test-subset-without-impact` steers for the ordinary act of running one test
   * file, each one a different command and so a different dedupe key. The count
   * is what lets the first steer carry the exit and the rest stay in the record.
   */
  steerFires: Record<string, number>;
  /** A card waiting to be delivered at the next actionable boundary. */
  pendingCard: { text: string; reason: string } | null;
  /** P5: machine-authored turns since the last human one, and the last re-anchor. */
  machineTurnsSinceHuman: number;
  lastReanchorAt: number;
  /** P6: source mutations since the last test run in this run. */
  blindMutations: number;
  blindNudged: boolean;
  /**
   * Source mutations made while no run was open.
   *
   * A write no longer opens a run — enforcement attaches to a delivery CLAIM (a test
   * run, an explicit `/asf` start, `run_complete`), not to a file write. Research that
   * writes a throwaway script and never tests or commits it is not software delivery,
   * and opening a run for it made ASF gate questions and research as if they were
   * releases. The mutations are kept here so the run that a real claim opens still
   * knows what changed before it existed.
   */
  pendingMutations: Array<{ path: string | null; at: number }>;
  /**
   * In-process mirror of the active run's `lastMutationAt`, kept so an exit
   * floor can ask "did a test run start after the last edit?" without a file
   * read on every tool call. Session-scoped on purpose, exactly like the suite
   * runs it is compared against: after a restart there are no recorded runs and
   * no mutations, so the two clocks can only disagree about the past.
   */
  lastMutationAt: number;
  /**
   * The same clock, but only for mutations a test can observe.
   *
   * The suite-freshness gate compares its green run against this one, not against
   * `lastMutationAt`: a deploy script no test reads cannot make a green suite
   * stale, and treating it as if it could is what produced 524 full-suite runs in
   * one session and eight in a single afternoon. Zero means "not known", and the
   * gate then falls back to `lastMutationAt` — the conservative answer, never a
   * false green.
   */
  lastObservableMutationAt: number;
  /**
   * Files this run has changed, most recent last.
   *
   * The subset gate needs them to answer "does this subset cover the change?" — the
   * question it could not answer before, which is why it treated every subset as a
   * shortcut and fired 655 times in one session. Capped: the gate only needs the
   * recent window, and an unbounded list is a leak in a long session.
   */
  touchedFiles: string[];
  /**
   * Which ASF standards the agent has in context — read since the last compaction —
   * and which it has already been pointed at this run. The traces show the library
   * was almost never read; a pointer at the moment of the change is what gets
   * followed, and these two sets keep that pointer to once per standard.
   */
  standardsConsulted: Set<string>;
  standardsOffered: Set<string>;
  /** Standards steers delivered this run — the sparsity budget. */
  standardsSteers: number;
  passiveHeartbeatWritten: boolean;
  /**
   * The idle debt report is delivered once per session. Debt does not change
   * between turns, and a report repeated every idle turn is a nag, not a report.
   *
   * Session-scoped, not run-scoped: ADR-0017 makes a run a thing a delivery claim
   * opens, and the debt report is the opposite of that — it belongs to the moments
   * when NO run is open, so it cannot be reset by a run boundary it never crosses.
   */
  debtReported: boolean;
  /** Re-anchoring is count-limited per run. */
  reanchorsThisRun: number;
  /**
   * Tracked work opened this session (a claimed ticket, an assigned issue) and
   * whether it has a disposition. Session-scoped on purpose: a claim made before
   * a restart is re-opened by the agent's own progress text if it is still dangling.
   */
  tracked: TrackedState;
  /**
   * Decision ids this run has actually read through the tool. The read-before-edit
   * floor is about the decision being *in context* when the code is written — a
   * register nobody opened is a register nobody followed.
   */
  decisionsRead: string[];
  /** Decisions already steered on: one steer per decision per run, not per call. */
  decisionsSteered: string[];
  /** Accepted decisions the agent cited (in a plan, a message or a tool call). */
  decisionsCited: string[];
  /** Decisions this run wrote. Recording is engaging with the register too. */
  decisionsRecorded: string[];
  /**
   * Decisions this run superseded. Superseding IS engaging with the decision — it is
   * the remedy the gate names — but the recorded id is the NEW decision, so without
   * this list the superseded one still looked unengaged and the gap was unclosable.
   */
  decisionsSuperseded: string[];
  /**
   * The text of the decisions this run wrote. "Record that you are deliberately going
   * a different way" only engages a decision if the record actually names it, so the
   * gate reads the words instead of trusting the act.
   */
  decisionsRecordedText: string;
  /**
   * Whether this run has already been offered a backfill. One offer per run: an
   * empty register is an invitation with a concrete list attached, not a nag, and
   * a steer repeated every turn is how guidance stops being read.
   */
  backfillOffered: boolean;
  /** The root the offer was made for: "no register" is a fact about ONE project. */
  backfillRoot: string | null;
  /**
   * The project the run is ABOUT, remembered in-process: the git root of the most
   * recently touched file, or null before anything is touched. Every artifact that
   * belongs to the CODE (its config, its PLAN.md, a trace's testFile) resolves
   * against this rather than runRoot(), which is only where pi happened to start.
   */
  measureRoot: string | null;
  /**
   * Every `browser_*` call the session made, as ASF observed it. This is what
   * makes browser verification evidence rather than a claim: the tool checks the
   * session actually drove a browser before it will record that it was verified.
   * Bounded — it is a yes/no with receipts, not a log to mine.
   */
  browserCalls: Array<{ tool: string; at: number }>;
}

/**
 * Reset the runtime state that belongs to ONE RUN.
 *
 * Every gate that reads these says "this run": a decision cited in run A satisfied
 * run B's decision floor, a decision read in run A counted as read in run B, and a
 * browser call in run A satisfied run B's browser evidence. The run is the unit the
 * gates judge, so it has to be the unit the state resets on.
 *
 * Deliberately NOT reset: `tracked` (a claimed work item belongs to the session's
 * work, not to the run that happens to be open) and the re-anchor pacing counters
 * (they pace the session, not the run).
 */
/**
 * The run-scoped state, as a value.
 *
 * A run opened by a CLAIM is opened after the work that armed it: the agent read a
 * decision, was steered on an unread one, or was offered a backfill BEFORE the run
 * existed. Resetting here threw that away, so the same run steered twice on the same
 * decision and offered the same register twice. The snapshot is what lets the run
 * adopt what happened while it was being armed — and it is deliberately the same
 * field list `resetRuntimeRun` clears, so the two cannot drift apart.
 */
export function snapshotRunScoped(): Record<string, unknown> {
  return {
    decisionsRead: [...runtime.decisionsRead],
    decisionsSteered: [...runtime.decisionsSteered],
    decisionsCited: [...runtime.decisionsCited],
    decisionsRecorded: [...runtime.decisionsRecorded],
    decisionsSuperseded: [...runtime.decisionsSuperseded],
    decisionsRecordedText: runtime.decisionsRecordedText,
    backfillOffered: runtime.backfillOffered,
    backfillRoot: runtime.backfillRoot,
    browserCalls: [...runtime.browserCalls],
    blindMutations: runtime.blindMutations,
    blindNudged: runtime.blindNudged,
    steerFires: { ...runtime.steerFires },
    reanchorsThisRun: runtime.reanchorsThisRun,
    standardsOffered: new Set(runtime.standardsOffered),
    standardsSteers: runtime.standardsSteers,
  };
}

/**
 * Restore a snapshot taken before `resetRuntimeRun`.
 *
 * `decisions: false` skips the decision state, which follows the ROOT rather than the
 * run (see `noteMeasureRoot`): ids are per-project, so a decision read in one checkout
 * must never look read in another. Everything else belongs to the run that was armed.
 */
export function restoreRunScoped(snap: Record<string, unknown>, opts: { decisions?: boolean } = {}): void {
  if (opts.decisions === false) {
    const {
      decisionsRead, decisionsSteered, decisionsCited, decisionsRecorded,
      decisionsSuperseded, decisionsRecordedText, ...rest
    } = snap;
    Object.assign(runtime, rest);
    return;
  }
  Object.assign(runtime, snap);
}

export function resetRuntimeRun(): void {
  runtime.decisionsRead = [];
  runtime.decisionsSteered = [];
  runtime.decisionsCited = [];
  runtime.decisionsRecorded = [];
  runtime.decisionsSuperseded = [];
  runtime.decisionsRecordedText = "";
  runtime.browserCalls = [];
  runtime.backfillOffered = false;
  runtime.backfillRoot = null;
  runtime.blindMutations = 0;
  runtime.blindNudged = false;
  runtime.steerFires = {};
  runtime.reanchorsThisRun = 0;
  runtime.standardsOffered = new Set();
  runtime.standardsSteers = 0;
}

/**
 * The decision state belongs to the checkout being judged.
 *
 * `decisionsRead` is a flat list of ids and ids are per-project: reading ADR-0001 in
 * one checkout made ADR-0001 look read in another, so the unread gap never fired
 * there. The completion gate judges the run against ONE root (`measureRootFor`), so
 * the state follows that root rather than accumulating across every checkout the
 * session touched.
 */
export function noteMeasureRoot(root: string | null): void {
  if (!root || runtime.measureRoot === root) return;
  runtime.decisionsRead = [];
  runtime.decisionsSteered = [];
  runtime.decisionsCited = [];
  runtime.decisionsRecorded = [];
  runtime.decisionsSuperseded = [];
  runtime.decisionsRecordedText = "";
  runtime.measureRoot = root;
}

/**
 * Keep the words of a decision this run wrote.
 *
 * "Record that you are deliberately going a different way" only engages a decision if
 * the record names it; the gate reads the text rather than trusting the act, so a
 * record about an unrelated file cannot silently satisfy every governed decision.
 */
export function noteRecordedText(decision: string, body: string): void {
  const text = [decision, body].filter(Boolean).join(" ");
  if (text) runtime.decisionsRecordedText = `${runtime.decisionsRecordedText} ${text}`.trim();
}

export const runtime: RuntimeState = {
  dirtyCache: null,
  lastSettleDecision: null,
  webTouched: false,
  steerFires: {},
  pendingCard: null,
  machineTurnsSinceHuman: 0,
  lastReanchorAt: 0,
  blindMutations: 0,
  blindNudged: false,
  pendingMutations: [],
  lastMutationAt: 0,
  lastObservableMutationAt: 0,
  touchedFiles: [],
  standardsConsulted: new Set(),
  standardsOffered: new Set(),
  standardsSteers: 0,
  passiveHeartbeatWritten: false,
  debtReported: false,
  reanchorsThisRun: 0,
  tracked: createTracked(),
  decisionsRead: [],
  decisionsSteered: [],
  decisionsCited: [],
  decisionsRecorded: [],
  decisionsSuperseded: [],
  decisionsRecordedText: "",
  /** One backfill offer per run — an empty register is offered, never nagged about. */
  backfillOffered: false,
  backfillRoot: null,
  measureRoot: null,
  browserCalls: [],
};
