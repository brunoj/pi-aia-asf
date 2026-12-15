/**
 * The two ways a settle can refuse to settle: park for input, or steer and continue.
 *
 * Split out of `settle.ts` (0.24.12) so the handler stays inside the file limit ASF
 * enforces on everyone else, and because these two are the same concern — what the
 * run is told when it may not finish — while `judgeAndSettle` is the concern of
 * deciding whether it may.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendEvidence } from "../evidence.ts";
import { saveState } from "../state.ts";
import { parkedAlready } from "../steer.ts";
import { channelFor } from "../channel.ts";
import { routeAsk } from "../../gates/input-channel.mjs";
import type { AsfState, ProjectStateFile } from "../types.ts";

type Entry = Record<string, unknown>;
export type SettleResult = { entries: Entry[]; continue: true } | undefined;

export interface SettleContext {
  project: string;
  file: ProjectStateFile;
  state: AsfState;
  entries: Entry[];
  /** The host, so a park can ask what tools exist instead of assuming them. */
  pi?: ExtensionAPI;
}

/**
 * Park the run for input ASF cannot supply.
 *
 * The question is routed through the context's own channel (a claimed ticket is
 * parked where the PO answers it, never held open in the TUI). A repeat park is
 * recorded and settles: only something NEW to say continues the run.
 */
export async function handlePark(ctx: SettleContext, parkRequest: { reason: string; question: string }): Promise<SettleResult> {
  const { project, file, state, entries, pi } = ctx;
  const park = parkRequest;
  const parkKey = `${state.runId || "run"}|${park.reason}`;
  if (parkedAlready.has(parkKey)) {
    appendEvidence({ kind: "park-suppressed", reason: park.reason });
  } else {
    parkedAlready.add(parkKey);
    const channel = channelFor(pi as unknown as Parameters<typeof channelFor>[0]);
    entries.push({
      type: "custom_message",
      customType: "asf-park",
      content: `ASF: this needs input ASF cannot supply — ${park.question}\n${routeAsk(park.question, channel)}`,
      display: true,
      details: { park, channel },
    });
  }
  state.parked = { reason: park.reason, question: park.question, at: new Date().toISOString() };
  await saveState(project, file);
  appendEvidence({ kind: "park", reason: park.reason, question: park.question });
  return entries.some((e) => e.customType === "asf-park") ? { entries, continue: true } : undefined;
}

/** What the gate asks the run to do next, and the counters that bound the asking. */
export interface BlockRequest {
  steer?: number;
  fingerprint?: string;
  continuation?: string;
  missing: string[];
}

/**
 * Steer the run and continue.
 *
 * The steer counter is monotonic: the in-process memory is the authority, and the
 * persisted `steerCounts` is what the escalation reads to decide that the same gap
 * has been asked too many times.
 */
export async function handleBlock(
  ctx: SettleContext & { mem: { count: number; seen: Set<string> } },
  decision: BlockRequest,
): Promise<SettleResult> {
  const { project, file, state, entries, mem } = ctx;
  mem.count += 1;
  if (decision.fingerprint) mem.seen.add(decision.fingerprint);
  state.steers = Math.max(typeof decision.steer === "number" ? decision.steer : 0, mem.count);
  state.seenSteers = [...new Set([...(state.seenSteers || []), ...(decision.fingerprint ? [decision.fingerprint] : [])])].slice(-50);
  if (decision.fingerprint) {
    const counts = { ...(state.steerCounts || {}) };
    counts[decision.fingerprint] = (Number(counts[decision.fingerprint]) || 0) + 1;
    // Bounded: the map is keyed by an exact gap set, so a long session with many
    // distinct gaps cannot grow it without limit, but no counter is a reason to
    // lose the history that triggers the escalation.
    state.steerCounts = Object.fromEntries(Object.entries(counts).slice(-40));
  }
  state.updatedAt = new Date().toISOString();
  await saveState(project, file);
  entries.push({
    type: "custom_message",
    customType: "asf-completion-gate",
    content: decision.continuation || "",
    display: true,
    details: { missing: decision.missing, steer: decision.steer },
  });
  return { entries, continue: true };
}
