/**
 * The run card: what governs the code, what ASF pointed at, and what to do next.
 *
 * Split out of `run.ts` because the card rendering is a self-contained concern and
 * `run.ts` outgrew the file limit ASF enforces on everyone else.
 */

import { isProjectRoot } from "../project.mjs";
import { renderRunCard } from "../run-card.mjs";
import { suiteRuns } from "./gate-state.ts";
import { runtime } from "./runtime.ts";
import { cardIndex, registerAt } from "../decisions/consult.mjs";
import { hasSource } from "../decisions/backfill.mjs";
import { readProjectConfig, sourceExclusions } from "../gates/config.mjs";
import { measureRootFor } from "./measure-root.ts";
import type { AsfState } from "./types.ts";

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

export function currentScale(state?: AsfState | null): "small" | "standard" | "major" {
  // Compared as strings: "standard" is not an AsfScale today, but a state file may
  // carry it (hand-edited, or written by a newer ASF), and it must keep its meaning.
  const raw = String(state?.scale ?? "");
  if (raw === "large") return "major";
  if (raw === "standard") return "standard";
  return "small";
}
