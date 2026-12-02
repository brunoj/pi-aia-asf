/**
 * Turn and session boundaries.
 *
 * A nudge delivered at settle arrives when the run is already ending. On a turn
 * that executed tools another turn follows anyway, so an appended
 * custom_message is in context for that next request; `continue` is left
 * untouched — ASF never forces or stops a turn from here.
 *
 * The card is re-delivered whenever context was reset — a new session, a resumed
 * one, or a compaction, which is exactly when the previous card stopped
 * existing. In 18 days the installed SKILL.md was read 0 times; the card is
 * where the rules actually live.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { __clearProjectCache } from "../../project.mjs";
import { projectName } from "../paths.ts";
import { loadState } from "../state.ts";
import { cardFor } from "../run.ts";
import { appendEvidence, queueSteer } from "../evidence.ts";
import { checkBudget } from "../../skill-budget.mjs";
import { forgetStandardsInContext, compactionCount, referencesDir } from "../observe-standards.ts";
import { contractSteer } from "../../gates/contract.mjs";
import { ensureObligationsInstalled } from "../obligations-install.ts";
import { ASF_ROOT } from "../../code-health/tools.mjs";
import { join } from "node:path";
import { pendingSteers, deliveredSteers, MAX_REANCHORS_PER_RUN } from "../gate-state.ts";
import { runtime, REANCHOR_AFTER_MACHINE_TURNS, REANCHOR_MIN_INTERVAL_MS } from "../runtime.ts";

type Entry = Record<string, unknown>;

function takeCard(): Entry | null {
  if (!runtime.pendingCard) return null;
  const card = runtime.pendingCard;
  runtime.pendingCard = null;
  return { type: "custom_message", customType: "asf-run-card", content: card.text, display: true, details: { reason: card.reason } };
}

function takeSteers(): Entry[] {
  const entries: Entry[] = [];
  while (pendingSteers.length) {
    const text = pendingSteers.shift() as string;
    const key = text.replace(/\s+/g, " ").trim();
    if (deliveredSteers.has(key)) continue;
    deliveredSteers.add(key);
    entries.push({ type: "custom_message", customType: "asf-steer", content: text, display: true });
  }
  return entries;
}

async function rearmCard(reason: string): Promise<void> {
  try {
    const file = await loadState(projectName());
    if (file.current && file.current.phase !== "none") {
      runtime.pendingCard = { text: cardFor(file.current), reason };
    }
  } catch {
    /* a missing card is a gap, never a crash */
  }
}

/**
 * P5: provenance comes from pi itself — `interactive`, `rpc` or `extension` —
 * never from the text. ASF does not know or care which extension injected a turn.
 */
async function noteProvenance(source: string): Promise<void> {
  if (source !== "extension") {
    runtime.machineTurnsSinceHuman = 0;
    return;
  }
  runtime.machineTurnsSinceHuman++;
  const due =
    runtime.machineTurnsSinceHuman >= REANCHOR_AFTER_MACHINE_TURNS &&
    Date.now() - runtime.lastReanchorAt >= REANCHOR_MIN_INTERVAL_MS;
  if (!due) return;
  const file = await loadState(projectName());
  if (!file.current || file.current.phase === "none" || runtime.reanchorsThisRun >= MAX_REANCHORS_PER_RUN) return;
  runtime.lastReanchorAt = Date.now();
  runtime.machineTurnsSinceHuman = 0;
  runtime.reanchorsThisRun++;
  runtime.pendingCard = { text: cardFor(file.current), reason: "reanchor" };
  appendEvidence({ kind: "steer", gate: "reanchor", machineTurns: REANCHOR_AFTER_MACHINE_TURNS });
}

/**
 * The always-read budget is a share of the RUNNING model's context window (PO policy:
 * limited only by the window). The suite checks it against the smallest supported window;
 * this checks it against the real one, so a small-window model is told instead of
 * silently losing the work's share of its context. A model that reports no window is
 * judged against the minimum — never skipped.
 */
export function budgetNotice(contextWindow: number | undefined, skillDir = join(ASF_ROOT, "skills", "aia-asf")): string | null {
  const r = checkBudget(skillDir, { contextWindow });
  if (r.over.length === 0) return null;
  return `ASF: ${r.over.map((o) => o.msg).join("; ")}. This is guidance, not a stop.`;
}

export function registerLifecycleHandlers(pi: ExtensionAPI): void {
  pi.on("turn_end", async (event) => {
    try {
      const e = event as unknown as { entries?: Entry[]; toolResults?: unknown[] };
      if (!Array.isArray(e.toolResults) || e.toolResults.length === 0) return undefined;
      if (!runtime.pendingCard && pendingSteers.length === 0) return undefined;
      const entries: Entry[] = Array.isArray(e.entries) ? [...e.entries] : [];
      const card = takeCard();
      if (card) entries.push(card);
      entries.push(...takeSteers());
      return { entries } as never;
    } catch {
      return undefined;
    }
  });

  pi.on("session_start", async (_event, ctx) => {
    await startSession(ctx);
  });

  pi.on("session_compact", async () => {
    // The standards read before the compaction are no longer in context.
    forgetStandardsInContext();
    await restateContract();
    await rearmCard("session_compact");
  });

  pi.on("input", async (event) => {
    try {
      const source = String((event as { source?: unknown }).source || "interactive");
      await noteProvenance(source);
    } catch {
      /* an observer never alters input */
    }
    return { action: "continue" } as never;
  });

  pi.on("before_agent_start", async () => injectCard());
}

/**
 * After a compaction the contract is gone from context too. 1,588 compactions in
 * the corpus, 18 library reads near one: the instructions were read once and then
 * erased. This puts the floor back, once, short enough to read — never in a
 * passive run, never when no phase is open.
 */
async function restateContract(): Promise<void> {
  try {
    const file = await loadState(projectName());
    const cur = file.current;
    const passive = cur?.passiveRunId && cur.passiveRunId === cur.runId;
    if (!cur || cur.phase === "none" || passive) return;
    queueSteer(contractSteer({ phase: cur.phase, compaction: compactionCount(), referencesDir: referencesDir() }));
  } catch {
    /* guidance never breaks a compaction */
  }
}

/**
 * A new session re-arms the card and reads the model's own context window to judge the
 * always-read set against (a share of the window, never a fixed byte ceiling). Its own
 * function: the handler list is a table of registrations, and this had logic in it.
 */
async function startSession(ctx: unknown): Promise<void> {
  __clearProjectCache();
  runtime.machineTurnsSinceHuman = 0;
  // Seed the measured root while there is an async context. The sync readers
  // (project config, /asf inspect) cannot load state themselves; if nothing has
  // vouched for a root by the time they run, they fall back to the session
  // workspace — which, for a session started in $HOME, is not the project and
  // produced a health verdict about everyone else's code.
  try {
    const { measureRoot } = await import("../run.ts");
    await measureRoot();
  } catch {
    /* the fallback is still the session root; a failed seed is not a failure to start */
  }
  try {
    const model = (ctx as { getModel?: () => { contextWindow?: number } | undefined } | undefined)?.getModel?.();
    const notice = budgetNotice(model?.contextWindow);
    if (notice) queueSteer(notice);
  } catch {
    /* a budget reading never breaks session start */
  }
  // The guard reads declarations from <agentDir>/obligations.d, not from the npm
  // package directory ASF installs into — so without this the 17 obligations ASF
  // ships are loaded zero times. Idempotent; a failure is recorded, never fatal.
  try {
    const r = ensureObligationsInstalled();
    if (r.installed || !/already current/.test(r.reason)) {
      appendEvidence({ kind: "obligations-installed", path: r.path, installed: r.installed, reason: r.reason });
    }
  } catch {
    /* a read-only home must not stop a session */
  }
  await rearmCard("session_start");
}

function injectCard() {
  try {
    if (!runtime.pendingCard) return undefined;
    const card = runtime.pendingCard;
    runtime.pendingCard = null;
    return { message: { customType: "asf-run-card", content: card.text, display: true, details: { reason: card.reason } } };
  } catch {
    return undefined;
  }
}
