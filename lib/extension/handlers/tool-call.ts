/**
 * tool_call: observe, then block only what is objectively blockable.
 *
 * Two jobs, in this order. First **observe**: turn what the extension watched
 * happen into evidence, because "I ran the full suite" and "I did not run the
 * full suite" must not be two sentences with no observable difference. Then
 * **block**: only rules decidable from the tool input plus session state, each
 * with an autonomous exit the agent can take itself.
 *
 * No gate here asks a human anything. `block: true, reason` returns the reason
 * to the model, which is agent-facing feedback; nothing calls a UI prompt to
 * seek approval. A blocker whose only exit is a human decision is misdesigned
 * and belongs in the report, not in the path.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { classifyToolCall, activationDecision } from "../../activation.mjs";
import { evaluateBlockers, BLOCKERS, failSafeBlock } from "../../gates/blockers.mjs";
import { deriveSuiteRun } from "../../gates/suite-runs.mjs";
import { noteTrackedCall, matchersFromConfig } from "../../gates/tracked.mjs";
import { observeDecisions } from "./observe-decisions.ts";
import { observeCleanRoom, observeSuiteAttempt, observeWebTouch, observeBrowserCall, observeSpecTransition, observeTrackedWork } from "./observe-work.ts";
import type { Input, Event } from "./observed.ts";
import path from "node:path";
import { readProjectConfig, sourceExclusions } from "../../gates/config.mjs";
import { projectName, runRoot } from "../paths.ts";
import { loadState, saveState, noteTouch } from "../state.ts";
import { measureRootSync, openAutoRun, gitDirty, numberConfig, projectOf } from "../run.ts";
import { appendEvidence, queueSteer, reportGateError } from "../evidence.ts";
import { gateStats, pendingSuiteRuns, pendingCleanRoom, suiteRuns, recordVerdict } from "../gate-state.ts";
import { authority } from "../gate-state.ts";
import { runtime, noteMeasureRoot, BLIND_EDIT_NUDGE_AFTER } from "../runtime.ts";
import { noteObservableMutation } from "../observe-mutation.ts";
import { noteStandardRead, noteStandardsForChange } from "../observe-standards.ts";
import { checkPromotion, checkDemotion } from "./gate-authority.ts";
import { routeAsk } from "../../gates/input-channel.mjs";
import { channelFor } from "../channel.ts";


/** P6: a long blind-editing stretch gets one steer, never a block. */
function nudgeBlindEdits(file: Awaited<ReturnType<typeof loadState>>, path: string | null): void {
  runtime.blindMutations++;
  if (runtime.blindMutations < BLIND_EDIT_NUDGE_AFTER || runtime.blindNudged) return;
  runtime.blindNudged = true;
  const recent = (file.current?.filesTouched || (path ? [path] : [])).slice(-4).join(", ");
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

/** A source mutation either opens a run or feeds the one already open (P1). */
async function observeActivation(toolName: string, input: Input): Promise<void> {
  // The exclusion globs are relative to the project the path belongs to, not to the
  // session workspace: a deploy script in checkout A must not be excluded by
  // checkout B's config.
  const raw = typeof input?.path === "string" ? input.path : typeof input?.file_path === "string" ? input.file_path : null;
  const root = (raw ? projectOf(raw, runRoot()) : null) ?? measureRootSync();
  const call = classifyToolCall(toolName, input, { exclude: sourceExclusions(root), root });
  if (!call.mutates) return;
  const project = projectName();
  if (!call.source) return noteOutOfScope(project, call.path);
  // The mutation clock the publish floor compares the suite runs against. Set for
  // EVERY source mutation, a passive run included: "no steering" is not "no floor"
  // — the irreversibility floor holds in passive mode, so it must not be able to
  // publish on a green that predates the edit.
  runtime.lastMutationAt = Date.now();
  noteObservableMutation(call.path, root);
  const file = await loadState(project);
  const decision = activationDecision({ call, activeRun: file.current, passiveRunId: file.current?.passiveRunId });
  noteStandardFor(call.path, root, decision.reason);
  if (decision.activate) {
    await openAutoRun(`${toolName}${call.via && call.via !== "tool" ? `:${call.via}` : ""}`, call.path);
  } else if (file.current && file.current.phase !== "none") {
    const cur = file.current;
    cur.sourceMutated = true;
    cur.lastMutationAt = Date.now();
    if (call.path) {
      noteTouch(cur, call.path);
      // The run follows the code: whatever the session touches last is the project the
      // gates, the config screen and a trace's testFile are judged against. The
      // decision state follows it too — ids are per-project, so a decision read in one
      // checkout must not look read in another.
      noteMeasureRoot(projectOf(call.path, runRoot()) ?? runtime.measureRoot);
    }
    cur.updatedAt = new Date().toISOString();
    await saveState(project, file);
  }
  if (decision.reason !== "passive") nudgeBlindEdits(file, call.path || null);
}

/** A suite run becomes evidence only because we saw the command, not the claim. */
/** Gate switches the project turned off, as evaluateBlockers wants them. */
function blockerSwitches(config: Record<string, unknown>): Record<string, boolean> {
  const enabled: Record<string, boolean> = {};
  for (const b of BLOCKERS) {
    const k = b.switch.replace(/^gate\./, "");
    if (config[`gate.block.${k}`] === false || config[b.switch] === false) enabled[b.switch] = false;
  }
  return enabled;
}

function emitVerdicts(res: { verdicts?: Array<{ gate: string; fired?: boolean; scanned?: number }> }): void {
  for (const v of res.verdicts || []) {
    recordVerdict(v.gate, v);
    appendEvidence({ kind: "gate-verdict", gate: v.gate, fired: !!v.fired, scanned: typeof v.scanned === "number" ? v.scanned : 0 });
  }
}

/**
 * How many times a steer-mode gate may speak in one run.
 *
 * One is enough: the steer names its exit, and the completion gate holds the
 * floor. Repeating it on every subset run is what turned ordinary test-driven
 * work into 320 interruptions in the corpus.
 */
const STEER_BUDGET_PER_RUN = 1;

/** Steer-mode gates never refuse: they queue guidance and let the call run. */
function emitSteers(res: { steers?: Array<{ gate: string; reason: string }> }): void {
  for (const s of res.steers || []) {
    const n = (runtime.steerFires[s.gate] || 0) + 1;
    runtime.steerFires[s.gate] = n;
    appendEvidence({ kind: "steer", gate: s.gate, reason: String(s.reason || "").slice(0, 300), fires: n });
    // One steer per gate per run. The corpus had 320 `test-subset-without-impact`
    // steers for the ordinary act of running a single test file — each a different
    // command, so each a different dedupe key, so the budget never applied. The
    // first steer carries the exit; the rest are recorded, not repeated. The
    // completion gate still holds the floor, so nothing is lost by staying quiet.
    if (n > STEER_BUDGET_PER_RUN) continue;
    queueSteer(`ASF (${s.gate}): ${s.reason}`);
  }
}

/** P3 third rung: park for the PO rather than refuse a fourth time. */
async function parkRun(park: { reason: string; question: string }): Promise<void> {
  appendEvidence({ kind: "park", reason: park.reason, question: park.question });
  try {
    const project = projectName();
    const file = await loadState(project);
    if (file.current) {
      file.current.parked = { reason: park.reason, question: park.question, at: new Date().toISOString() };
      await saveState(project, file);
    }
  } catch {
    /* the block below still holds */
  }
}

/** P3 second rung: the refusal carries the rule itself, not just the veto. */
function refusalReason(res: Record<string, unknown>, park: { question: string } | undefined, channel?: unknown): string {
  const ruleText = res.ruleText as string | null | undefined;
  const stage = res.refusalStage as number | undefined;
  const base = String(res.reason || "");
  if (ruleText) {
    return `${base}\n\nThis is the ${stage === 2 ? "second" : `${stage}th`} identical refusal — the rule, so it sticks: ${ruleText}`;
  }
  if (park) {
    // The third refusal is a stop, so it must name the channel that unblocks it:
    // a claimed ticket gets parked where the PO reads, not asked in a CLI nobody
    // is watching. Same rule as the completion gate's park, one shared renderer.
    const ask = channel ? routeAsk(park.question, channel as never) : `Parked for the PO: ${park.question}`;
    return `${base}\n\n${ask} Only this action waits.`;
  }
  return base;
}

interface Refusal {
  pi: ExtensionAPI;
  res: Record<string, unknown> & { reason?: string; rule?: string };
  park: { reason: string; question: string } | undefined;
  config: Record<string, unknown>;
}

async function handleBlock({ pi, res, park, config }: Refusal): Promise<{ block: true; reason: string }> {
  const gate = res.rule || "unknown";
  appendEvidence({ kind: "gate-block", gate, rule: res.rule || gate, reason: String(res.reason || "").slice(0, 400) });
  checkDemotion(pi, gate, { config });
  // Same adapter the completion gate's park uses — one rule, one resolution.
  const channel = park ? channelFor(pi as unknown as Parameters<typeof channelFor>[0]) : undefined;
  return { block: true, reason: refusalReason(res, park, channel) };
}

/**
 * Everything the call is watched for. Each observer is fenced on purpose: an
 * observer that cannot run must not stop the work it is watching, and none of
 * them is a gate — a missed observation shows up as a missing piece of evidence
 * at settle, which is where evidence is checked.
 */
async function observeCall({ toolName, input, ev, config, pi }: { toolName: string; input: Input; ev: Event; config: Record<string, unknown>; pi?: ExtensionAPI }): Promise<void> {
  observeSuiteAttempt(input, ev);
  observeCleanRoom(input, ev);
  observeWebTouch(input);
  observeBrowserCall(toolName);
  observeSpecTransition(toolName, input);
  noteStandardRead(toolName, input);
  observeTrackedWork({ toolName, input, config, channel: channelFor(pi as unknown as Parameters<typeof channelFor>[0]) });
  try {
    observeDecisions(toolName, input, config);
  } catch {
    /* never blocks the work it watches */
  }
}

/** The blockers, with the session facts they are allowed to consult. */
function runBlockers(toolName: string, input: Input, config: Record<string, unknown>) {
  return evaluateBlockers(toolName, input, {
    ctx: {
      suiteRuns,
      dirty: () => gitDirty(),
      impactStated: false,
      trackedPaths: undefined,
      // The publish floor is the settle floor: the LAST full run, green, and
      // started after the last source change — not "any green this session".
      // "Source change" means a change a test can observe: a deploy script no test
      // reads cannot make a green suite stale, and treating it as if it could is
      // what produced 524 full-suite runs in one session.
      lastMutationAt: runtime.lastObservableMutationAt || runtime.lastMutationAt,
      // What this run changed, so the subset gate can judge coverage instead of
      // treating every subset as a shortcut.
      touched: runtime.touchedFiles,
      root: measureRootSync(),
    },
    enabled: blockerSwitches(config),
  });
}

export function registerToolCallHandler(pi: ExtensionAPI): void {
  pi.on("tool_call", async (event) => {
    try {
      const ev = event as Event;
      const toolName = String(ev.toolName || "");
      const input = ev.input || {};
      // Activation FIRST: it is what moves the measured root to the project this call
      // belongs to. Reading the config before it meant the first call in a new project
      // applied the PREVIOUS project's config — `read_before_edit: false` set in one
      // checkout was invisible in the next, and the register was read from one root
      // while the switches came from another.
      try {
        await observeActivation(toolName, input);
      } catch {
        /* activation is an observer: it never breaks the call it watches */
      }
      // Read once, hand it to whoever needs it: the gate below and the tracked-work
      // matcher both ask, and a second read is a second answer to the same question.
      const config = readProjectConfig(measureRootSync());
      await observeCall({ toolName, input, ev, config, pi });

      const res = runBlockers(toolName, input, config);
      emitVerdicts(res);
      for (const v of res.verdicts || []) checkPromotion(pi, v.gate);
      emitSteers(res);

      const park = (res as { park?: { reason: string; question: string } }).park;
      if (park) await parkRun(park);
      if (!res.block) return undefined;
      return await handleBlock({ pi, res: res as Refusal["res"], park, config });
    } catch (e) {
      // An observer must never break the thing it observes — so this does not
      // stop the work. But it must not look like a clean pass either, and it must
      // not hand anyone a way past the irreversibility floor: an error raised
      // before the blockers ran is re-checked against the rules that guard
      // irreversible actions, from the raw tool input alone.
      reportGateError("tool_call gate", e);
      return failSafeBlock((event as { input?: Input } | null)?.input || {});
    }
  });
}
