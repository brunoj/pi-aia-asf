/**
 * Point the agent at the standard that governs the change it is about to make.
 *
 * Observer only: it never blocks and never alters a call. A read of a reference marks
 * that standard as in context; a source write queues one steer naming the standards
 * still unread for that file; a compaction forgets what was read, because the text is
 * gone from the context with it. The routing rule lives in `lib/gates/standards.mjs`.
 */
import { join } from "node:path";

import { standardRead, standardsDue, standardsSteer } from "../gates/standards.mjs";
import { queueSteer, appendEvidence } from "./evidence.ts";
import { runtime } from "./runtime.ts";
import { extensionDir } from "./run.ts";

/** Where this installed copy's references live — the path the agent can open. */
export function referencesDir(): string {
  return join(extensionDir(), "skills", "aia-asf", "references");
}

type Input = Record<string, unknown> | undefined;

/** Compactions seen this session: a re-point names it, so its text is new. */
let compactions = 0;

/**
 * How many standards steers one run may deliver.
 *
 * One per domain is the real rule (the `offered` set enforces it), so this is a
 * ceiling for the future rather than a budget in use today: six domains, six
 * steers. It exists so that adding a seventh route cannot quietly turn a run into
 * a stream of advice — the corpus already has 655 steers in one session as the
 * example of what that costs.
 */
export const MAX_STANDARD_STEERS_PER_RUN = 6;

function pathOf(input: Input): string {
  const p = input?.path ?? input?.file_path;
  return typeof p === "string" ? p : "";
}

/** A read (tool or shell) of a reference puts that standard in context. */
export function noteStandardRead(toolName: string, input: Input): void {
  if (toolName === "read") {
    const ref = standardRead(pathOf(input));
    if (ref) runtime.standardsConsulted.add(ref);
    return;
  }
  if (toolName === "bash") {
    const cmd = typeof input?.command === "string" ? input.command : "";
    if (!/\b(cat|sed|head|tail|less|bat)\b/.test(cmd)) return;
    for (const m of cmd.matchAll(/skills\/aia-asf\/references\/(0[\w-]+)\.md/g)) runtime.standardsConsulted.add(m[1]);
  }
}

/**
 * A source write: queue the standards still unread for this file, once each per run.
 * `mutates` is the activation classifier's answer, so excluded paths never get here.
 */
export function noteStandardsForChange(file: string | null | undefined, root: string): void {
  // Fenced here, not at the call site: guidance must never break the call it watches.
  try {
    if (file) pointAtStandards(file, root);
  } catch {
    /* an observer */
  }
}

function pointAtStandards(file: string, root: string): void {
  if (runtime.standardsSteers >= MAX_STANDARD_STEERS_PER_RUN) return;
  const due = standardsDue(file, root, { consulted: runtime.standardsConsulted, offered: runtime.standardsOffered });
  if (due.length === 0) return;
  for (const d of due) runtime.standardsOffered.add(d.ref);
  // An event (EVENT_KINDS), the same kind every other observer's steer is recorded as.
  appendEvidence({ kind: "steer", gate: "standards-routing", standards: due.map((d) => d.ref), file });
  runtime.standardsSteers++;
  queueSteer(standardsSteer({ file, due, referencesDir: referencesDir(), afterCompaction: compactions }));
}

/** After a compaction the text is gone: what was read must be read again, and may be offered again. */
/** The compaction ordinal, for text that must differ from the previous delivery. */
export function compactionCount(): number {
  return compactions;
}

export function forgetStandardsInContext(): void {
  compactions++;
  runtime.standardsConsulted = new Set();
  runtime.standardsOffered = new Set();
}
