/**
 * Opening, describing and closing a run: ids, cards, and the measurements a
 * run records about the machine it ran on.
 */

import { execFileSync } from "node:child_process";
import { runRoot, projectName } from "./paths.ts";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { isProjectRoot } from "../project.mjs";
import { ensureHome } from "../home.mjs";
import { cpus, loadavg } from "node:os";
import { cardSummary, CARD_CEILING_BYTES } from "../run-card.mjs";
import { cardFor, currentScale } from "./run-card.ts";
export { cardFor, currentScale } from "./run-card.ts";
import { ledger, suiteRuns, gateStats, resetRunScoped } from "./gate-state.ts";
import { appendEvidence } from "./evidence.ts";
import { noteTouch, loadState, saveState } from "./state.ts";
import { runtime, resetRuntimeRun, restoreRunScoped, snapshotRunScoped, noteMeasureRoot } from "./runtime.ts";
import { __resetRefusals } from "../gates/refusals.mjs";
import { cardIndex, registerAt } from "../decisions/consult.mjs";
import { hasSource } from "../decisions/backfill.mjs";
import { readProjectConfig, sourceExclusions } from "../gates/config.mjs";
import type { AsfState } from "./types.ts";
// Root resolution lives in its own module (0.21.11); re-exported so the one import
// a caller needs is still `run.ts`.
export { projectOf, measureRootFor, isCredibleRoot, measureRootSync, measureRoot } from "./measure-root.ts";
import { projectOf, measureRootFor, measureRootSync } from "./measure-root.ts";

export function newRunId(): string {
  return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * The decision index, budgeted separately from the card.
 *
 * It rides the card's delivery because a register nobody has in context is a
 * register nobody follows — but it does not share the card's ceiling, so adding
 * a decision can never push the DoD list off the card. Titles are rules, so
 * three lines steer; that is the whole point of the format.
 */
/**
 * Open an ASF run because software work was seen (P1). `small` is the floor that
 * auto-opened runs get — validation and evidence, not the plan/approval gates,
 * which stay reserved for runs a human scales to `large`.
 */
/**
 * The state a brand-new run starts from.
 *
 * Split out of `openAutoRun` because the function outgrew the line limit ASF
 * enforces on everyone else, and because the fields are a list a reader wants to
 * see in one place rather than interleaved with the side effects of opening a run.
 */
function freshRunState(trigger: string, path: string | null, now: string): AsfState {
  return {
    phase: "implementation",
    scale: "small",
    startedAt: now,
    updatedAt: now,
    runId: newRunId(),
    auto: true,
    trigger,
    filesTouched: path ? [path] : [],
    fileSeqs: path ? { [path]: 1 } : {},
    touchSeq: path ? 1 : 0,
    sourceMutated: true,
    lastMutationAt: Date.now(),
    steers: 0,
    seenSteers: [],
    // The ladder belongs to a run. Inheriting it would park a fresh run's first
    // honest gap because a previous run had already asked three times.
    steerCounts: {},
  };
}

/**
 * Adopt the mutations made before this run existed.
 *
 * A write no longer opens a run, so the run that a real CLAIM opens must still know
 * what changed — otherwise the gate would see a clean run and a green suite that
 * predates the edits it is judging.
 *
 * Returns the mutation clock: the EARLIEST adopted edit, not "now". A run opened by a
 * test run is opened AFTER that run completed, so stamping `now` would make every green
 * suite look older than the edit it just proved — and the gate would demand a test that
 * had already happened.
 */
function adoptArmedMutations(state: AsfState): number {
  const pending = runtime.pendingMutations.slice();
  runtime.pendingMutations = [];
  // The run changed source — that is why it exists. Without this the gate read
  // `sourceMutated: false` and skipped every source-dependent floor (the decision gaps,
  // the store check), so a run opened by a claim looked like a run that had touched
  // nothing.
  if (pending.length) state.sourceMutated = true;
  let openedAt = 0;
  for (const m of pending) {
    if (m.path) noteTouch(state, m.path);
    if (!openedAt || m.at < openedAt) openedAt = m.at;
  }
  return openedAt;
}

/**
 * Reset the per-run runtime and point it at the root this run is about.
 *
 * Returns the snapshot of what the agent did while ARMING the run, and the root it was
 * measured against, so the caller can adopt it once the run exists.
 */
function beginRun(path: string | null): { armed: Record<string, unknown> | null; armedRoot: string | null } {
  // Captured BEFORE the reset: a run opened by a CLAIM is opened after the work that
  // armed it. The agent may already have read a decision, been steered on an unread
  // one, or been offered a backfill — and resetting here made the same run steer twice
  // on the same decision and offer the same register twice.
  const armed = runtime.pendingMutations.length > 0 ? snapshotRunScoped() : null;
  // The root the armed work was measured against. `null` means nothing was measured
  // yet, so the state the agent built up belongs to the root this run is about to adopt.
  const armedRoot = runtime.measureRoot;
  // A run is the unit the gates judge, so it is the unit the state resets on. Without
  // this, a decision cited in the previous run satisfied this one's decision floor.
  resetRuntimeRun();
  resetRunScoped();
  runtime.measureRoot = null;
  // `projectOf` returns null for a path it cannot resolve against the workspace (a
  // relative path in a non-repo directory), and `noteMeasureRoot(null)` is a no-op —
  // so the run opened with NO root, and the decision state from the previous checkout
  // was restored into it. The fallback is the same one `observeActivation` uses.
  noteMeasureRoot(path ? projectOf(path, runRoot()) ?? measureRootSync() : null);
  return { armed, armedRoot };
}

export async function openAutoRun(trigger: string, path: string | null): Promise<AsfState> {
  const project = projectName();
  const file = await loadState(project);
  const now = new Date().toISOString();
  const { armed, armedRoot } = beginRun(path);
  const state = freshRunState(trigger, path, now);
  const openedAt = adoptArmedMutations(state);
  file.current = state;
  // The home is created when a run opens, not when a file is first needed: the
  // `.gitignore` inside it must exist before the first telemetry write, or the
  // ledger shows up as untracked noise in the user's `git status`.
  try {
    ensureHome(runRoot());
  } catch {
    /* a read-only project must not stop a run from opening */
  }
  // Both clocks, set BEFORE the save: `runtime` is the in-process mirror, `state` is what
  // the gate reads — and the gate re-reads it from disk, so a value assigned after
  // saveState never reaches it. Setting only the mirror left the run's own clock at
  // "now", so a green suite that started before the run opened looked older than the
  // edit it had just proved.
  runtime.lastMutationAt = openedAt || Date.now();
  state.lastMutationAt = runtime.lastMutationAt;
  await saveState(project, file);
  __resetRefusals();
  if (armed) restoreRunScoped(armed, { decisions: armedRoot === null || armedRoot === runtime.measureRoot });
  // A run opens because source changed, so the suite must cover at least that much.
  // Setting the observable clock here is what lets 0 mean "not tracked" rather than
  // "nothing observable happened": without it the two are indistinguishable and the
  // gate would have to fall back to the conservative answer every time.
  runtime.lastObservableMutationAt = Date.now();
  appendEvidence({ kind: "run-open", runId: state.runId, auto: true, trigger, project });
  runtime.pendingCard = { text: cardFor(state), reason: "activation" };
  return state;
}

/**
 * The project the gates should MEASURE.
 *
 * `runRoot()` is the git root of the session's cwd, which is right for where state
 * lives and wrong for what to measure: a session started in a parent repository
 * (a home directory that is itself a git repo is the common case) would have every
 * gate measure that parent. It did — `asf_health` reported 363 model findings from an
 * unrelated project checked out underneath $HOME, and every measurement tool then
 * timed out scanning a tree nobody was working in. A gate that measures the wrong
 * directory is worse than no gate: it blocks on findings in code the run must not
 * touch, or waves through the one project that is actually unhealthy.
 *
 * The run already knows what it changed, so the answer is taken from there: the git
 * root of the most recently touched file wins. It is deliberately NOT used to locate
 * state — a root that moved mid-run would orphan the run's own ledger — only to
 * decide what a measurement looks at.
 */
/**
 * The project a file belongs to — but only when that project is INSIDE the session
 * workspace and is a real project root.
 *
 * `projectRoot(dir)` echoes `dir` back when git finds no repository, so a naive call
 * with a file's directory returns that directory. Reading a register from
 * `<src>/​.asf/decisions` then comes up empty and the run silently consults nothing —
 * which is worse than reading the workspace register, because it looks like a project
 * with no decisions. So a candidate that is merely the directory we asked about is
 * rejected, and so is one that does not contain the file.
 */
/**
 * Where this extension is installed — the PACKAGE root, not the module's directory.
 *
 * `obligations.d/aia-asf.json` and `skills/` ship at the package root, beside
 * `index.ts`. Returning `lib/extension` (this file's own directory) made `/asf rules`
 * look for `lib/extension/obligations.d/aia-asf.json`, which does not exist — so every
 * installed copy answered "the declaration file is missing — ASF without declared
 * obligations has no enforcement surface" and the command never worked outside the
 * repo. The test suite passed because it hands the repo root in directly.
 */
export function extensionDir(): string {
  try {
    return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  } catch {
    return process.cwd();
  }
}

/**
 * Project characteristics the adaptation band may calibrate within. Anything
 * not measured is simply absent, so the general default is used rather than a
 * guess — a default that cannot explain itself is a guess with better formatting.
 */
export function collectMeasurements(): Record<string, unknown> {
  const m: Record<string, unknown> = {};
  const last = [...ledger.entries].reverse().find((e: any) => e.kind === "suite-run" && e.scope === "full");
  if (last && typeof last.durationMs === "number") m.suiteRuntimeMs = last.durationMs;
  const cores = cpus()?.length;
  if (cores) m.cores = cores;
  const la = loadavg()?.[0];
  if (typeof la === "number" && cores) m.machineQuiet = la <= cores;
  return m;
}

/** Is the working tree dirty? Fail-open: an unknown state must not block. */
export function gitDirty(): boolean {
  const now = Date.now();
  if (runtime.dirtyCache && now - runtime.dirtyCache.at < 5000) return runtime.dirtyCache.dirty;
  let dirty = false;
  try {
    const out = execFileSync("git", ["status", "--porcelain"], { cwd: runRoot(), encoding: "utf-8", timeout: 5000 });
    dirty = String(out).trim().length > 0;
  } catch {
    // Not a repo, or git unavailable: we cannot claim the tree is dirty, and a
    // convenience gate must not block on its own blindness.
    dirty = false;
  }
  runtime.dirtyCache = { at: now, dirty };
  return dirty;
}

export function numberConfig(config: Record<string, unknown>, key: string, fallback: number): number {
  const v = config[key];
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

/**
 * The scale every gate judges a run by.
 *
 * PO policy: "If no scale, assume small." A run nobody scaled — auto-opened, or one
 * whose scale was never written (`/asf verify` calls setPhase without one) — is held
 * to the small floor: a real test run and evidence, not the health audit and full
 * suite that standard demands. Only an explicit reading widens it. This used to fall
 * back to standard unless an earlier `/asf small` had flipped a process-wide flag, so
 * the same unscaled run was judged differently depending on what an earlier run in
 * the same process had done — and the card, which printed the raw field, said "small"
 * while the gate demanded standard's ceremony.
 */


