/**
 * agent_before_settle: no "done" without evidence.
 *
 * Registered here and not on `agent_settled` because pi documents the latter as
 * final and notification-only, while `agent_before_settle` is the final
 * actionable boundary. Nothing here awaits a resumed run: the loop guard
 * documents a production hang caused by exactly that.
 *
 * Every continuation MUST carry content. pi commits `entries` and only then
 * re-checks whether the context can run another provider request; at settle time
 * the context ends with the assistant's own message, so a bare
 * `{ continue: true }` is refused with "agent_before_settle requested
 * continuation without runnable model context". A custom_message projects to a
 * user-role message, which is what makes the next request runnable.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { decideSettlement } from "../../gates/settle.mjs";
import { storeTouched } from "../../gates/store.mjs";
import { projectName } from "../paths.ts";
import { loadState, saveState, sanitizeSteerFields, archiveRun } from "../state.ts";
import { untracedMetSpecs } from "../specs.ts";
// Re-exported so the trace gate keeps one import site (test/test-trace-gate.mjs).
export { untracedMetSpecs } from "../specs.ts";
import { appendEvidence } from "../evidence.ts";
import { ledger, suiteRuns, pendingSteers, deliveredSteers } from "../gate-state.ts";
import { steerLedgerFor, steerContinuationsAllowed, parkedAlready } from "../steer.ts";
import { currentScale, measureRootFor } from "../run.ts";
import { runtime } from "../runtime.ts";
import { decisionFacts } from "../decision-facts.ts";
import { routeAsk } from "../../gates/input-channel.mjs";
import { channelFor } from "../channel.ts";
import { idleDebtEntries } from "./idle-debt.ts";
import { handlePark, handleBlock, type BlockRequest, type SettleContext, type SettleResult } from "./settle-park.ts";
import type { AsfState, ProjectStateFile } from "../types.ts";

type Entry = Record<string, unknown>;

/** Queued steers go out first, once each; they ride the settle boundary. */
function drainSteers(prior: Entry[]): Entry[] {
  const entries: Entry[] = [...prior];
  if (runtime.pendingCard) {
    entries.push({ type: "custom_message", customType: "asf-run-card", content: runtime.pendingCard.text, display: true, details: { reason: runtime.pendingCard.reason } });
    runtime.pendingCard = null;
  }
  while (pendingSteers.length) {
    const text = pendingSteers.shift() as string;
    const key = text.replace(/\s+/g, " ").trim();
    if (deliveredSteers.has(key)) continue;
    deliveredSteers.add(key);
    entries.push({ type: "custom_message", customType: "asf-steer", content: text, display: true });
  }
  return entries;
}

/**
 * Close a run: archive it to history and clear `current`.
 *
 * The next piece of work then opens its own run and is judged on its own facts. A run
 * that is never closed accretes everything the session does — this project once carried
 * a single run opened three days earlier, with four releases and several unrelated
 * changes inside its `filesTouched`, so the gate was judging today's work against
 * Monday's evidence and nothing could settle.
 *
 * `by` records who closed it: the gate itself (`auto`) or the agent asking
 * (`asf_run_complete`), so a run that closed without the gate passing is visible.
 */
export async function closeRun(state: AsfState, file: ProjectStateFile, { project, by = "auto" }: { project: string; by?: string }): Promise<void> {
  const { duplicate } = archiveRun(file, state, { by });
  // A second close of the same run is recorded, not silently swallowed: it means two
  // sessions wrote one project's state, which is the condition the ledger is for.
  appendEvidence({ kind: "run-close", runId: state.runId, auto: by === "auto", by, duplicate });
  file.current = null;
  await saveState(project, file);
}

/** No run (or a passive one): deliver any pending card/steer, never judge. */
function noRunResult(project: string, entries: Entry[], priorCount: number): SettleResult {
  if (entries.length <= priorCount) return undefined;
  if (!steerContinuationsAllowed(steerLedgerFor(`${project}|no-run`))) return undefined;
  return { entries, continue: true };
}

/**
 * Judge a run: the same decision the completion gate makes, in one place.
 *
 * Exported because the agent needs to ask the same question before it claims a run is
 * finished (`asf_run_complete`). Two implementations of "is this run done" drift, and
 * the drift shows up as a run the agent closed and the gate still thinks is open —
 * which is how a run from three days ago was still being carried into new work.
 *
 * ADR-0001: `closeRun` is the only closer and `archiveRun` the only writer of run
 * history, both reached through this one judge. The `pi` argument is optional so the
 * tool and the gate can share the signature; it is used only to resolve the input
 * channel, so a refusal names the park tool instead of describing a queue.
 */
/** A store edit owes a store measurement at every scale — see ledger-facts. */
async function storeFact(state: AsfState, root: string) {
  const store = await storeTouched(state.filesTouched || [], { root });
  return store.touched;
}

export async function evaluateRun(project: string, state: AsfState, pi?: ExtensionAPI) {
  // Only a passing test that STARTED after the last source change validates it.
  const since = typeof state.lastMutationAt === "number" ? state.lastMutationAt : 0;
  const testRunRecorded = suiteRuns.some((r) => r.exitCode === 0 && (r.at ?? 0) >= since);
  // Traces are checked against the project the run is about (the code the specs
  // describe), not the directory pi happened to be started in.
  const root = measureRootFor(state);
  const untracedMet = await untracedMetSpecs(state.startedAt, root);
  const touchedStore = await storeFact(state, root);
  // The in-process ledger is the authority; the file is a record that may be
  // stale, raced or hand-edited. max() means a counter can never go down.
  const mem = steerLedgerFor(`${project}|${state.runId || "run"}`);
  sanitizeSteerFields(state);
  return decideSettlement(ledger, {
    untracedMet,
    scale: currentScale(state),
    webTouched: runtime.webTouched,
    continuationsSoFar: Math.max(state.steers || 0, mem.count),
    seenSteers: [...new Set([...(state.seenSteers || []), ...mem.seen])],
    // How many times THIS exact gap set has already been asked. A Set of
    // fingerprints cannot answer that (duplicates collapse), which is why the
    // gate could detect a repeat but never escalate on one — the 2,349-steer
    // loop. The count is what turns "keep working" into "ask the human".
    steerCounts: state.steerCounts || {},
    sourceMutated: !!state.sourceMutated,
    testRunRecorded,
    tracked: runtime.tracked,
    // A store edit owes a store measurement at every scale (see ledger-facts).
    storeTouched: touchedStore,
    // Where a legitimate question belongs, resolved from the tools the host reports.
    // With a ticket claimed and a park tool registered this is a work-item channel,
    // and the dangling-work steer then names the tool and the item instead of
    // describing a queue. Without one it is the conversation, and the steer says so.
    channel: channelFor(pi as unknown as Parameters<typeof channelFor>[0]),
    decisionGaps: decisionFacts(state),
    // Which checkout the suite has to have run in. Without it a green suite in one
    // project of a multi-checkout session satisfied another project's gate.
    root,
    // Evidence about code that has since changed is evidence about the old code. The
    // suite gate already compared against this; the health and browser gates did not,
    // so measuring and then editing closed the run on a stale verdict.
    lastMutationAt: since,
    // The suite gate judges freshness against observable mutations only; the health
    // and browser gates keep the full clock, because they measure the whole tree.
    lastObservableMutationAt: runtime.lastObservableMutationAt,
  });
}

async function judgeAndSettle(ctx: SettleContext, priorCount: number): Promise<SettleResult> {
  const { project, file, state, entries } = ctx;
  const mem = steerLedgerFor(`${project}|${state.runId || "run"}`);
  const decision = await evaluateRun(project, state, ctx.pi);
  runtime.lastSettleDecision = decision;
  appendEvidence({
    kind: "gate-verdict",
    gate: "completion",
    fired: decision.missing.length > 0,
    // The gate judged the ledger, so the ledger is what it scanned. Omitting this
    // made every completion verdict fail validation and vanish into
    // `asf-evidence-rejected` — 11,052 times in one session. The gate's own verdict
    // was the one piece of evidence the ledger never held, and the rejection noise
    // it produced is what makes a real rejected entry impossible to see.
    scanned: ledger.entries.length,
    missing: decision.missing,
  });

  if (decision.park) {
    const parked = await handlePark(ctx, decision.park as { reason: string; question: string });
    // A park that says "ASF cannot tell whether this is this run's work or debt it
    // inherited" is a boundary, not a loop. The park recorded the ambiguity; leaving
    // the run open meant the next ticket re-entered the identical state, which is
    // exactly what happened for ten days. Closing it archives the gap in history so
    // the next task is judged on its own facts.
    //
    // ADR-0001 — a run closes only through `closeRun`, and history only through
    // `archiveRun`. This is `closeRun`, after the gate has already judged the run and
    // decided the park; the park is the gate's own verdict, so the close is the gate
    // acting, not a caller going around it. A park for INPUT is NOT closed: the PO's
    // answer is what the run is waiting for, and closing would discard it.
    //
    // ADR-0006 — a required question is routed through the context's own input channel.
    // That is exactly why an input park must survive: the ask has been routed to the
    // ticket or the conversation, and the run is the thing waiting on the answer. Only
    // `work-outside-run-scope` — the gate saying it cannot tell whose work this is — is
    // a boundary rather than a question.
    if (decision.park.reason === "work-outside-run-scope") {
      await closeRun(state, file, { project, by: "parked" });
    }
    return parked;
  }
  if (decision.block) return await handleBlock({ ...ctx, mem }, decision as BlockRequest);
  if (decision.missing.length === 0 && state.auto) await closeRun(state, file, { project });
  // A continuation for guidance alone is also bounded: an agent that keeps
  // producing new distinct steers must not be kept alive by its own advice.
  if (entries.length > priorCount && steerContinuationsAllowed(mem)) return { entries, continue: true };
  return undefined;
}

/**
 * An internal error is NOT a pass. Silently returning undefined let the run
 * settle with its evidence gaps unexamined — the gate simply vanished. The error
 * is recorded and surfaced once, deduped on the error CLASS: an I/O error's
 * message carries a random tmp filename, so keying on it would make every
 * occurrence look new and the gate would apologise forever.
 */
function gateErrorResult(e: unknown): SettleResult {
  const msg = `ASF: the completion gate hit an internal error and could not judge this run: ${(e && (e as Error).message) || String(e)}. Record it and continue; the gate did not pass, it failed to run.`;
  appendEvidence({ kind: "gate-error", error: String((e && (e as Error).message) || e).slice(0, 300) });
  const key = `gate-error|${(e && (e as { code?: string }).code) || (e && (e as Error).name) || "unknown"}`;
  if (deliveredSteers.has(key)) return undefined;
  deliveredSteers.add(key);
  return { entries: [{ type: "custom_message", customType: "asf-gate-error", content: msg, display: true }], continue: true };
}

export function registerSettleHandler(pi: ExtensionAPI): void {
  pi.on("agent_before_settle", async (event) => {
    try {
      if (!event || typeof event !== "object") return undefined;
      const ev = event as unknown as { entries?: Entry[] };
      const prior: Entry[] = Array.isArray(ev?.entries) ? [...ev.entries] : [];
      const priorCount = prior.length;
      const project = projectName();
      const file = await loadState(project);
      const state = file.current;
      const entries = drainSteers(prior);

      if (!state || state.phase === "none" || (state.passiveRunId && state.passiveRunId === state.runId)) {
        if (!state && !runtime.passiveHeartbeatWritten) {
          runtime.passiveHeartbeatWritten = true;
          appendEvidence({ kind: "passive", by: "no-run" });
        }
        // Idle: no run is open, so nothing is being gated — and that is exactly when
        // the project's inherited debt is worth reporting. The loop is broken by not
        // blocking on debt (health-facts.mjs); the debt is not forgotten, it is
        // reported here, in full, at the one moment the PO can act on it.
        //
        // ADR-0001: this branch does not close a run — there is none to close, and
        // `closeRun` stays the only closer. It adds an entry to a settle that would
        // otherwise return nothing, which is why it runs before `noRunResult` decides
        // whether there is anything to say.
        // ADR-0006: the report is routed through the session's own channel — a ticket
        // session is told to put it on the claimed item, never to leave it in a TUI
        // nobody is watching.
        const debt = await idleDebtEntries(project, pi);
        const base = noRunResult(project, entries, priorCount);
        if (!debt.length) return base as never;
        return { entries: [...(base ? base.entries : entries), ...debt], continue: true } as never;
      }
      return (await judgeAndSettle({ project, file, state, entries, pi }, priorCount)) as never;
    } catch (e) {
      return gateErrorResult(e) as never;
    }
  });
}
