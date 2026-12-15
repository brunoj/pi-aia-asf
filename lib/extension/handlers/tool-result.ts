/**
 * tool_result: complete the evidence for an observed suite run.
 *
 * The exit code and duration are what make a suite run a fact rather than an
 * attempt, and they come from what the tool returned — not from what the agent
 * says it returned. Test counts are recorded only where a known runner's output
 * can actually be read; otherwise they stay 'unknown', never 0.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { deriveSuiteRun } from "../../gates/suite-runs.mjs";
import { deriveRelease } from "../../gates/release-evidence.mjs";
import { appendEvidence, reportGateError } from "../evidence.ts";
import { pendingSuiteRuns, pendingCleanRoom, pendingRelease, suiteRuns } from "../gate-state.ts";
import { openAutoRun } from "../run.ts";
import { runtime } from "../runtime.ts";

type ResultEvent = { toolCallId?: unknown; content?: unknown; isError?: boolean };

function outputOf(content: unknown): string {
  return typeof content === "string" ? content : JSON.stringify(content ?? "");
}

async function completeSuiteRun(event: ResultEvent, pending: Record<string, unknown>): Promise<void> {
  const startedAt = typeof pending._startedAt === "number" ? pending._startedAt : Date.now();
  const derived = deriveSuiteRun(String(pending.command || ""), {
    exitCode: event.isError ? 1 : 0,
    durationMs: Date.now() - startedAt,
    output: outputOf(event.content),
  });
  if (!derived) return;
  delete (derived as Record<string, unknown>)._startedAt;
  // The entry is re-derived from the command here, so anything the observer learned
  // at call time has to be carried across explicitly — otherwise where the suite
  // ran was recorded on the pending row and silently dropped from the ledger.
  if (typeof pending.root === "string" && pending.root) (derived as Record<string, unknown>).root = pending.root;
  // P6: any real test run ends the blind stretch.
  runtime.blindMutations = 0;
  runtime.blindNudged = false;
  // A test run is a CLAIM: it says "this is a deliverable, and here is its proof". That
  // is what opens a run now — a bare write only arms one. Research that writes a probe
  // script and never runs the project's suite never makes this claim, so it is never
  // gated. The run adopts the mutations that preceded it (openAutoRun does that), so the
  // gate still sees edits older than the green it is judging.
  if (runtime.pendingMutations.length > 0) {
    const last = runtime.pendingMutations[runtime.pendingMutations.length - 1];
    await openAutoRun("test-run", last ? last.path : null);
  }
  suiteRuns.push({
    at: startedAt,
    scope: derived.scope,
    exitCode: derived.exitCode,
    command: derived.command,
    durationMs: derived.durationMs,
    testCount: derived.testCount,
    root: (derived as Record<string, unknown>).root as string | undefined,
  });
  // An emitter that ignores a rejection is how the gate's own verdict vanished
  // 11,052 times: the entry was refused, the ledger recorded the refusal, and
  // nothing told the agent that the evidence it thought it had written was gone.
  const res = appendEvidence({ ...derived });
  if (!res.ok) reportGateError("suite-run record", new Error(`the ledger refused the suite-run entry: ${res.error}`));
}

function completeCleanRoom(pending: { package: string; command: string; root?: string }, isError?: boolean): void {
  const res = appendEvidence({
    kind: "clean-room",
    package: pending.package,
    result: isError ? "fail" : "pass",
    command: pending.command,
    by: "observed",
    ...(pending.root ? { root: pending.root } : {}),
    at: new Date().toISOString(),
  });
  if (!res.ok) reportGateError("clean-room record", new Error(`the ledger refused the clean-room entry: ${res.error}`));
}

function completeRelease(pending: { command: string; root?: string }, ev: ResultEvent): void {
  // Derived from the pipeline's own output, never from a claim. An unparseable release
  // returns null and records NOTHING: an entry with a guessed version would be evidence
  // of a ship nobody can identify, and the gate would accept it as proof.
  //
  // ADR-0017 — enforcement attaches to a delivery claim, never to a bare write. A release
  // is the strongest claim there is: the agent published a version. It is recorded HERE,
  // at `tool_result`, from what the command returned, so the claim cannot be asserted —
  // an agent that says "I released 1.2.3" records nothing, and one that ran the pipeline
  // records exactly what the registry served.
  const derived = deriveRelease(pending.command, {
    exitCode: ev.isError ? 1 : 0,
    output: outputOf(ev.content),
    root: pending.root,
  });
  if (!derived) return;
  const res = appendEvidence({ ...derived, by: "observed", at: new Date().toISOString() });
  if (!res.ok) reportGateError("release record", new Error(`the ledger refused the release entry: ${res.error}`));
}

export function registerToolResultHandler(pi: ExtensionAPI): void {
  pi.on("tool_result", async (event) => {
    try {
      const ev = event as ResultEvent;
      const id = String(ev.toolCallId || "");
      const release = pendingRelease.get(id);
      if (release) {
        pendingRelease.delete(id);
        completeRelease(release, ev);
      }
      const cleanRoom = pendingCleanRoom.get(id);
      if (cleanRoom) {
        pendingCleanRoom.delete(id);
        completeCleanRoom(cleanRoom, ev.isError);
      }
      const pending = pendingSuiteRuns.get(id);
      if (!pending) return undefined;
      pendingSuiteRuns.delete(id);
      await completeSuiteRun(ev, pending);
      return undefined;
    } catch (e) {
      // Swallowing this one silently is how the publish floor becomes an
      // unclosable gap: the run happened, the recorder failed, and the gate then
      // demands a run that can never register.
      reportGateError("suite recorder", e);
      return undefined;
    }
  });
}
