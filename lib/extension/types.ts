/**
 * Run-state shapes shared by the extension modules.
 */

import { Type } from "typebox";

export type AsfPhase =
  | "none"
  | "classify"
  | "intake"
  | "research"
  | "specs"
  | "adversarial"
  | "plan"
  | "implementation"
  | "verification";

export type AsfScale = "small" | "large";

export interface AsfState {
  workType?: "new-project" | "feature" | "major-bugfix" | "refactor";
  scale?: AsfScale;
  phase: AsfPhase;
  planApproved?: boolean;
  startedAt?: string;
  updatedAt: string;
  /** P1: identity and provenance of the run. */
  runId?: string;
  /** True when the software-work detector opened this run, not a human. */
  auto?: boolean;
  /** What opened it: a command, or the shape of the work seen. */
  trigger?: string;
  /** One line: what this run is for. Goes on the card. */
  objective?: string;
  /** Claimed ticket, when this run is Betamaxx work. */
  ticketId?: string;
  /** P4 working-set anchor: paths this run has changed, newest last. */
  filesTouched?: string[];
  /**
   * When each touched path was last touched, as a monotonic counter.
   *
   * `filesTouched` alone cannot be merged correctly: it is ordered, and two
   * snapshots of it give no way to tell which entry is newer. A stale snapshot
   * written last therefore pushed its own older entries into the last-10 window
   * and evicted the newer ones — the gate then read "no source changed" and let
   * a run close without the tests its own edits required.
   */
  fileSeqs?: Record<string, number>;
  /** The counter behind `fileSeqs`; never decreases across a merge. */
  touchSeq?: number;
  /** True once this run changed source — the completion floor then needs a test. */
  sourceMutated?: boolean;
  /** Steers issued, and the exact gaps already raised (never raised twice). */
  steers?: number;
  seenSteers?: string[];
  /**
   * How many times each exact gap set has been steered. `seenSteers` is a set,
   * so it can answer "have we asked this before" but never "how many times" —
   * and without the count the gate could detect a repeat and still re-ask it
   * forever (the 2,349-steer loop).
   */
  steerCounts?: Record<string, number>;
  /** The run the PO silenced with `/asf passive`. */
  passiveRunId?: string;
  /** Epoch ms of the last source mutation in this run. */
  lastMutationAt?: number;
  /** Set when the run needs input ASF genuinely cannot supply. */
  parked?: { reason: string; question: string; at: string };
}

/**
 * The Definition of Done lives in `lib/gates/report.mjs` as `DOD_ITEMS`.
 *
 * There used to be a second list here — `QA_CHECKLIST`, fourteen items rendered as
 * `[ ]` boxes by `/asf verify`. Two vocabularies for one checklist is how an item
 * disappears from both: the QA list had items the DoD list did not, and the DoD
 * list had ticks the QA list could not compute. There is now one list, every item
 * carries a check, and `/asf verify` renders the state the harness can prove.
 */

/** Spec-to-code traceability (M1) — mirrors pi-vigilant's Trace. */
export interface Trace {
  outcome: string;
  codePath: string;
  testFile?: string;
  assertion?: string;
}

export interface SpecItem {
  id: string;
  requirement: string;
  area: string;
  priority: string;
  status: string;
  trace?: Trace;
}

export interface ProjectStateFile {
  current: AsfState | null;
  /** runIds this project has archived. A close is monotonic: a run listed here cannot be
   *  written back as `current` by a session that loaded the state before the close. */
  closedRuns?: string[];
  /** Completed runs, oldest first. `runId` identifies the run; `by` says what closed it
   *  (`auto`, `asf_run_complete`, `phase-none`). Written only through `archiveRun`. */
  history: Array<{ runId?: string | null; workType: string; phase: AsfPhase | string; startedAt: string; endedAt: string; by?: string }>;
}

// ─── Constants & helpers ───────────────────────────────────────────────────

