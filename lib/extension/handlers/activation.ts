/**
 * Activation: a source mutation either opens a run or feeds the one already open.
 *
 * Split out of `tool-call.ts` because the decision tree is a concern of its own and
 * the handler outgrew the file limit ASF enforces on everyone else.
 *
 * Enforcement attaches to a CLAIM, not to a write (ADR-0017). Opening a run on the first
 * source mutation meant research that wrote a throwaway probe script was gated like a
 * release — full suite, health gate, run_complete — which is not software delivery.
 * A write ARMS a run (it is remembered, and the blind-edit nudge still fires); a real
 * test run, an explicit `/asf` start or `run_complete` CLAIMS one, and the run adopts
 * what was armed before it existed.
 */

import { classifyToolCall, activationDecision } from "../../activation.mjs";
import { sourceExclusions } from "../../gates/config.mjs";
import { projectName, runRoot } from "../paths.ts";
import { loadState, saveState, noteTouch } from "../state.ts";
import { measureRootSync, openAutoRun, projectOf } from "../run.ts";
import { appendEvidence, queueSteer } from "../evidence.ts";
import { runtime, noteMeasureRoot, BLIND_EDIT_NUDGE_AFTER } from "../runtime.ts";
import { noteObservableMutation, noteDeliveryArtifact } from "../observe-mutation.ts";
import { noteStandardsForChange } from "../observe-standards.ts";
import { isDeliveryArtifact, deliveryPatterns } from "../../gates/delivery-artifact.mjs";
import { configFor } from "../channel.ts";
import type { Input } from "./observed.ts";

/** P6: a long blind-editing stretch gets one steer, never a block. */
function nudgeBlindEdits(file: Awaited<ReturnType<typeof loadState>>, path: string | null): void {
  runtime.blindMutations++;
  if (runtime.blindMutations < BLIND_EDIT_NUDGE_AFTER || runtime.blindNudged) return;
  runtime.blindNudged = true;
  // With no run open, the armed mutations are the record of what changed — using only
  // `path` named the single latest file and dropped the rest, so the steer could not
  // tell the agent which edits it was talking about.
  const touched = file.current?.filesTouched || runtime.pendingMutations.map((m) => m.path).filter(Boolean);
  const recent = (touched.length ? touched : path ? [path] : []).slice(-4).join(", ");
  queueSteer(
    `ASF: ${runtime.blindMutations} source changes this run without a test run${recent ? ` (latest: ${recent})` : ""}. ` +
      `Run the tests that cover them now — a regression found here is cheaper than one found after the next ${BLIND_EDIT_NUDGE_AFTER}. ` +
      `This is guidance, not a stop.`,
  );
  appendEvidence({ kind: "steer", gate: "blind-edits", count: runtime.blindMutations });
}

/**
 * Record an out-of-scope write on the open run without marking it a mutation.
 *
 * Out of source scope (docs/source-scope.md): the run still did this work, so it is
 * recorded on the card and in the evidence trail — it just does not set
 * `sourceMutated`, so it does not open a run and does not demand a suite run the
 * suite could never make meaningful.
 */
async function noteOutOfScope(project: string, path: string | null): Promise<void> {
  if (!path) return;
  const open = await loadState(project);
  const cur = open.current;
  if (!cur || cur.phase === "none") return;
  noteTouch(cur, path);
  cur.updatedAt = new Date().toISOString();
  await saveState(project, open);
}

/**
 * Point at the governing standard at the moment of the change — the routing that a
 * table in SKILL.md never achieved (the traces: 0 of ~5,400 domain edits had their
 * standard in context). A passive run is never steered: the floor still holds, the
 * guidance does not. Fenced inside the observer, so it never breaks the call.
 */
function noteStandardFor(path: string | null, root: string, reason?: string): void {
  if (reason !== "passive") noteStandardsForChange(path, root);
}

/** Classify the call against the project the path belongs to. */
function classifyFor(toolName: string, input: Input) {
  // The exclusion globs are relative to the project the path belongs to, not to the
  // session workspace: a deploy script in checkout A must not be excluded by
  // checkout B's config.
  const raw = typeof input?.path === "string" ? input.path : typeof input?.file_path === "string" ? input.file_path : null;
  const root = (raw ? projectOf(raw, runRoot()) : null) ?? measureRootSync();
  return { call: classifyToolCall(toolName, input, { exclude: sourceExclusions(root), root }), root };
}

/**
 * What a source mutation does to the run.
 *
 * Three outcomes, each with its own reason to exist:
 *  - CLAIM: something declared this work a deliverable, so a run opens.
 *  - ARM: nothing did. The write is remembered for the run a claim will open, and the
 *    blind-edit nudge still tells the agent a test has not followed the edit.
 *  - FEED: a run is already open, so the mutation joins it.
 */
async function applyDecision(args: {
  decision: { activate?: boolean; reason?: string };
  file: Awaited<ReturnType<typeof loadState>>;
  project: string;
  call: { path: string | null; via?: string | null };
  toolName: string;
}): Promise<void> {
  const { decision, file, project, call, toolName } = args;
  if (decision.activate) {
    await openAutoRun(`${toolName}${call.via && call.via !== "tool" ? `:${call.via}` : ""}`, call.path);
    return;
  }
  if (decision.reason === "write") {
    runtime.pendingMutations.push({ path: call.path, at: Date.now() });
    runtime.lastMutationAt = Date.now();
    nudgeBlindEdits(file, call.path || null);
    return;
  }
  if (!file.current || file.current.phase === "none") return;
  const cur = file.current;
  cur.sourceMutated = true;
  cur.lastMutationAt = Date.now();
  if (call.path) {
    noteTouch(cur, call.path);
    // The run follows the code: whatever the session touches last is the project the
    // gates, the config screen and a trace's testFile are judged against. The decision
    // state follows it too — ids are per-project, so a decision read in one checkout
    // must not look read in another.
    noteMeasureRoot(projectOf(call.path, runRoot()) ?? runtime.measureRoot);
  }
  cur.updatedAt = new Date().toISOString();
  await saveState(project, file);
}

/** A source mutation either opens a run or feeds the one already open (P1). */
export async function observeActivation(toolName: string, input: Input): Promise<void> {
  const { call, root } = classifyFor(toolName, input);
  if (!call.mutates) return;
  const project = projectName();
  if (!call.source) return noteOutOfScope(project, call.path);
  // A delivery artifact is not evidence that the CODE changed. Shipping must not
  // invalidate the proof of shipping: a deploy script or a run report moved the
  // mutation clock, which made the health verdict stale by definition, so every
  // deploy re-opened the gap it had just closed (ADR-0019's sibling rule). The file
  // is still recorded for the subset gate — it is just not a source mutation.
  //
  // ADR-0017 — a source write ARMS a run; only a delivery claim OPENS one. This branch
  // sits on the ARM path, so it decides what counts as a source write at all. A deploy
  // script is not one: it is the delivery step performing the delivery, and treating it
  // as a mutation made the claim path adopt the deploy as if the code had changed.
  if (isDeliveryArtifact(call.path, root, deliveryPatterns(configFor()))) return noteDeliveryArtifact(call.path);
  // The mutation clock the publish floor compares the suite runs against. Set for EVERY
  // source mutation, a passive run included: "no steering" is not "no floor" — the
  // irreversibility floor holds in passive mode, so it must not be able to publish on a
  // green that predates the edit.
  runtime.lastMutationAt = Date.now();
  noteObservableMutation(call.path, root);
  const file = await loadState(project);
  const decision = activationDecision({ call, activeRun: file.current, passiveRunId: file.current?.passiveRunId });
  noteStandardFor(call.path, root, decision.reason);
  await applyDecision({ decision, file, project, call, toolName });
  if (decision.reason !== "passive") nudgeBlindEdits(file, call.path || null);
}
