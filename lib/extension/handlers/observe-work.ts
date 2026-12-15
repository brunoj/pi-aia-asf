/**
 * The work observers: what a tool call told ASF about the session.
 *
 * These are observers, not gates — none of them may stop the call it watches. What
 * they record is what the gates later ask about, so a missed observation shows up
 * as a missing piece of evidence at settle, which is where evidence is checked.
 * Extracted from the tool_call handler for the same reason `observe-decisions.ts`
 * exists: the handler's job is to decide, and reading the session is a different job.
 */
import { resolve } from "node:path";
import { deriveSuiteRun } from "../../gates/suite-runs.mjs";
import { isReleaseCommand } from "../../gates/release-evidence.mjs";
import { noteTrackedCall, matchersFromConfig, dispositions, taskComplete } from "../../gates/tracked.mjs";
import type { InputChannel } from "../../gates/input-channel.mjs";
import { projectName } from "../paths.ts";
import { appendEvidence, queueSteer } from "../evidence.ts";
import { runtime } from "../runtime.ts";
import { loadState } from "../state.ts";
import { closeRun, evaluateRun } from "./settle.ts";
import { pendingSuiteRuns, pendingCleanRoom, pendingRelease } from "../gate-state.ts";
import type { Input, Event } from "./observed.ts";

/**
 * The clean-room install is something ASF *does*, not something it asserts: the
 * release pipeline packs the tarball, installs it into a fresh prefix and loads the
 * installed extension. When the session runs that pipeline, the outcome is recorded
 * from the command and its exit code — so the definition-of-done line about the
 * shipped artifact has a producer, and a run that never ran the pipeline has no
 * clean-room evidence to point at.
 */
export function observeCleanRoom(input: Input, event: Event): void {
  const command = typeof input.command === "string" ? input.command : "";
  if (!/verify-published\.mjs|npm\s+run\s+release/.test(command)) return;
  const pkg = projectName();
  // Where the release ran, so a clean-room result speaks for the tree it installed.
  pendingCleanRoom.set(String(event.toolCallId || Date.now()), { package: pkg, command, root: suiteCwd(input, command) });
}

/**
 * A release is a TERMINAL evidence kind: the run's deliverable is the published
 * artifact, so the ship is the proof. The entry is derived from the pipeline's own
 * output at `tool_result` time — the version the registry served, the tag, and whether
 * the published artifact was verified — so a run that shipped can say so, and a run
 * that published something nobody installed cannot.
 */
export function observeRelease(input: Input, event: Event): void {
  const command = typeof input.command === "string" ? input.command : "";
  if (!isReleaseCommand(command)) return;
  pendingRelease.set(String(event.toolCallId || Date.now()), { command, root: suiteCwd(input, command) });
}

export function observeSuiteAttempt(input: Input, event: Event): void {
  const command = typeof input.command === "string" ? input.command : undefined;
  if (!command) return;
  const started = Date.now();
  const derived = deriveSuiteRun(command);
  if (derived) {
    // Exit code and duration are filled in by tool_result; recording the attempt
    // here keeps the ledger chronological.
    (derived as Record<string, unknown>)._startedAt = started;
    // WHERE it ran. The ledger is one per process, so in a session that touches two
    // checkouts a green suite in one used to satisfy the other's completion gate.
    // The gate can only judge an entry if the entry says where it happened.
    (derived as Record<string, unknown>).root = suiteCwd(input, command);
    pendingSuiteRuns.set(String(event.toolCallId || started), derived);
  }
  if (!/\basf-approve\b/.test(command)) return;
  // A bypass is recorded as friction, never as evidence the gate is wrong:
  // otherwise the exploit is to bypass a gate until it demotes.
  appendEvidence({
    kind: "gate-block",
    gate: "asf-approve",
    rule: "bypass-requested",
    reason: "asf-approve invoked — recorded as friction; a bypass request is not evidence that a gate is wrong",
    bypassed: true,
  });
}

/**
 * The directory a suite command actually ran in.
 *
 * `cd other/place && npm test` is common enough that trusting the session cwd
 * would mislabel it, and a mislabelled root is worse than none: the gate would
 * blame a run for a suite that really did cover it.
 */
function suiteCwd(input: Input, command: string): string {
  const cd = /(?:^|&&|;)\s*cd\s+([^\s&|;]+)/.exec(command);
  const base = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  if (cd) {
    try {
      return resolve(base, cd[1].replace(/^['"]|['"]$/g, ""));
    } catch {
      /* fall through to the session cwd */
    }
  }
  try {
    return resolve(base);
  } catch {
    return base;
  }
}
/** A write to a web surface means browser verification is owed. */
export function observeWebTouch(input: Input): void {
  const touched = typeof input.path === "string" ? input.path : typeof input.file_path === "string" ? input.file_path : "";
  if (touched && /\.(tsx|jsx|html|vue|svelte|css)$/i.test(touched)) runtime.webTouched = true;
}

/**
 * What the session did with a browser, observed rather than reported. The browser
 * verification tool checks this list before it will record anything: a gate that
 * accepts "I checked it" is a gate that measures nothing.
 */
export function observeBrowserCall(toolName: string): void {
  if (!toolName.startsWith("browser_")) return;
  runtime.browserCalls.push({ tool: toolName, at: Date.now() });
  // A yes/no with receipts, not a log to mine.
  if (runtime.browserCalls.length > 200) runtime.browserCalls.splice(0, runtime.browserCalls.length - 200);
}

/**
 * A spec moving to met/not-met is an observed fact, not a claim: ASF sees the
 * call to the spec tool, so the delivery report can render real transitions without
 * anyone having to remember to record them. Only a transition with evidence counts —
 * the ledger's own validator says so, and a status change with nothing behind it is
 * the thing the completion floor exists to refuse.
 */
export function observeSpecTransition(toolName: string, input: Input): void {
  if (!/^(update_spec_status|update_spec\w*)$/.test(toolName)) return;
  const specId = typeof input.id === "string" ? input.id : typeof input.specId === "string" ? input.specId : "";
  const status = typeof input.status === "string" ? input.status : "";
  const evidence = typeof input.evidence === "string" ? input.evidence : "";
  if (!specId || !status) return;
  appendEvidence({ kind: "spec-transition", specId, status, evidence, by: "observed", at: new Date().toISOString() });
}

/**
 * Close the run when the task it was opened for is finished.
 *
 * The gate is not bypassed: the run is evaluated first, and a run with blocking gaps
 * keeps being steered. What changes is that a CLEAN task ends its run immediately
 * instead of waiting for a settle that may never come, so the next task opens a fresh
 * run judged on its own facts.
 *
 * ADR-0001 — a run closes only through `closeRun`, reached either by the settle gate or
 * by `asfruncomplete`, both calling the same `evaluateRun`; run history is written only
 * through `archiveRun`. This calls `evaluateRun` and then `closeRun`, which is the same
 * pair the settle gate uses — the task boundary changes WHEN the gate is asked, never
 * whether it is asked. A run with gaps is left open and steered, so resolving a ticket
 * is not a way to skip the gate.
 */
async function settleCompletedTask(): Promise<void> {
  try {
    const project = projectName();
    const file = await loadState(project);
    const state = file.current;
    if (!state || state.phase === "none") return;
    const decision = await evaluateRun(project, state);
    if (!decision || (decision.missing && decision.missing.length)) return;
    await closeRun(state, file, { project, by: "task-complete" });
  } catch {
    /* an observer never stops the work it watches */
  }
}

/**
 * What this call did to tracked work (a claimed ticket, an assigned issue).
 *
 * The gate needs to know that the session *owns* something, because the failure
 * it prevents is invisible in the source tree: an agent that ends its run with a
 * claimed item neither resolved nor parked has stopped, and written a paragraph
 * about it instead. Claim / resolve / park are read off the tool's name; a
 * narrated wait is read off the text the agent wrote for the reviewer.
 */
export async function observeTrackedWork(
  { toolName, input, config, channel }: { toolName: string; input: Input; config: Record<string, unknown>; channel?: InputChannel | null },
): Promise<void> {
  const kind = noteTrackedCall(runtime.tracked, { toolName, input, matchers: matchersFromConfig(config) });
  if (!kind) return;
  // A resolved ticket is the end of a TASK, and a task boundary is a run boundary.
  // Without this the run outlives every ticket it served: measured on 2026-12-15, one
  // Betamaxx run was ten days old and spanned tickets 636-639, so each ticket was
  // judged against the union of everything the others touched.
  if (kind === "resolve" && taskComplete(runtime.tracked)) await settleCompletedTask();
  appendEvidence({ kind: "tracked", action: kind, tool: toolName, item: String(input.ticket_id || input.ticketId || input.id || "") || null });
  if (kind === "wait") {
    // The same three dispositions the settle gate offers, with the park NAMED when the
    // session has a channel for it. This steer used to say "park it where the reviewer
    // sees it" — a description the agent has to interpret — while the settle gate had
    // already been fixed to name the tool and the item. Two wordings for one rule is
    // how the vague one survives: the fix landed in the path that was being tested.
    const [park, next, keepGoing] = dispositions(channel);
    queueSteer(
      `ASF: you described tracked work as waiting — that is not a disposition ASF recognises, and the run cannot close on it. ` +
        `Either ${park}; or ${next}; or ${keepGoing}.`,
    );
  }
}

