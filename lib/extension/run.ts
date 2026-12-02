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
import { renderRunCard, cardSummary, CARD_CEILING_BYTES } from "../run-card.mjs";
import { ledger, suiteRuns, gateStats, resetRunScoped } from "./gate-state.ts";
import { appendEvidence } from "./evidence.ts";
import { loadState, saveState } from "./state.ts";
import { runtime, resetRuntimeRun, noteMeasureRoot } from "./runtime.ts";
import { __resetRefusals } from "../gates/refusals.mjs";
import { cardIndex, registerAt } from "../decisions/consult.mjs";
import { hasSource } from "../decisions/backfill.mjs";
import { readProjectConfig, sourceExclusions } from "../gates/config.mjs";
import type { AsfState } from "./types.ts";
// Root resolution lives in its own module (0.21.11); re-exported so the one import
// a caller needs is still `run.ts`.
export { projectOf, measureRootFor, isCredibleRoot, measureRootSync, measureRoot } from "./measure-root.ts";
import { projectOf, measureRootFor } from "./measure-root.ts";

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
 * Is this directory a project, or just where pi happened to be started?
 *
 * The card says "this project has no decision register". Saying that about
 * `$HOME` — a non-repo session workspace with unrelated checkouts under it —
 * told an agent to "adopt" five ADRs belonging to another project (and, before
 * 0.20.5, offered them as its own). A hint about the register only makes sense
 * where there is a project to have a register for.
 */
function decisionBlock(root: string): string {
  try {
    if (!isProjectRoot(root)) return "";
    const cfg = readProjectConfig(root);
    if (cfg["gate.decisions.inject"] === false) return "";
    const { records } = registerAt(root, cfg);
    const lines = cardIndex(records, {
      max: Number(cfg["gate.decisions.max_lines"]) || 3,
      bytes: Number(cfg["gate.decisions.max_bytes"]) || 600,
    });
    if (!lines.length) {
      // An empty register is not a defect, but it is invisible unless the card says so —
      // and an agent that never sees it never backfills it. Offered, not demanded: the
      // records have to be substantiated by whoever reads the code.
      return hasSource(root) ? "\n(no decision register yet — asf_decisions action=bootstrap lists what to recover; 5 records is enough to start)" : "";
    }
    return `\ndecisions in force:\n${lines.map((l) => `  ${l}`).join("\n")}\n  (asf_decisions action=get before changing governed code)`;
  } catch {
    // A broken register is reported by the register's own checks; it must never
    // be a reason for the card to disappear.
    return "";
  }
}

/** Standards ASF pointed at this run, split into read and still-unread. */
function standardsLine(): { read: string[]; unread: string[] } {
  const offered = [...runtime.standardsOffered].sort();
  if (offered.length === 0) return { read: [], unread: [] };
  return {
    read: offered.filter((r) => runtime.standardsConsulted.has(r)),
    unread: offered.filter((r) => !runtime.standardsConsulted.has(r)),
  };
}

export function cardFor(state: AsfState | null, nextStep?: string, remedy?: string): string {
  if (!state) return "";
  const openDod = (runtime.lastSettleDecision?.missing || []).slice(0, 6);
  const step =
    nextStep ||
    // The observable clock, not the raw one: a change no test can observe does not
    // make the suite stale, so the card must not tell the agent to re-run it.
    (state.sourceMutated && !suiteRuns.some((r) => r.exitCode === 0 && (r.at ?? 0) >= (runtime.lastObservableMutationAt || state.lastMutationAt || 0))
      ? "run the tests for what you changed, then the full suite"
      : state.phase === "implementation"
        ? "implement test-first; keep the suite green"
        : `advance the ${state.phase} phase`);
  const card = renderRunCard({
    phase: state.phase,
    // The scale the gate judges by, not the raw field: an unset scale is judged
    // small, and a card that printed "unset" (or the raw value) while the gate held
    // the run to another scale is how a stuck run became unreadable.
    scale: currentScale(state),
    workType: state.workType,
    objective: state.objective,
    openDod,
    nextStep: step,
    remedy,
    filesTouched: state.filesTouched,
    standards: standardsLine(),
    sourceExcluded: sourceExclusions(measureRootFor(state)),
    ticketId: state.ticketId,
    auto: state.auto,
    steers: state.steers,
  }).text;
  // The register follows the code (ADR-0005): the card must show the register the
  // tool writes and the settle floor reads, not the session workspace's.
  return card + decisionBlock(measureRootFor(state));
}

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

export async function openAutoRun(trigger: string, path: string | null): Promise<AsfState> {
  const project = projectName();
  const file = await loadState(project);
  const now = new Date().toISOString();
  // A new run gets its own backfill offer. The runtime is per-process, so without this
  // the "one offer per run" the comment promises would silently be one per session —
  // and a project opened twice would never hear about its missing register again.
  // A run is the unit the gates judge, so it is the unit the state resets on. Without
  // this, a decision cited in the previous run satisfied this one's decision floor.
  resetRuntimeRun();
  resetRunScoped();
  runtime.measureRoot = null;
  noteMeasureRoot(path ? projectOf(path, runRoot()) ?? null : null);
  const state = freshRunState(trigger, path, now);
  file.current = state;
  // The home is created when a run opens, not when a file is first needed: the
  // `.gitignore` inside it must exist before the first telemetry write, or the
  // ledger shows up as untracked noise in the user's `git status`.
  try {
    ensureHome(runRoot());
  } catch {
    /* a read-only project must not stop a run from opening */
  }
  await saveState(project, file);
  __resetRefusals();
  runtime.lastMutationAt = Date.now();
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
export function currentScale(state?: AsfState | null): "small" | "standard" | "major" {
  // Compared as strings: "standard" is not an AsfScale today, but a state file may
  // carry it (hand-edited, or written by a newer ASF), and it must keep its meaning.
  const raw = String(state?.scale ?? "");
  if (raw === "large") return "major";
  if (raw === "standard") return "standard";
  return "small";
}

