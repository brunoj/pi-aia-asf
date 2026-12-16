/**
 * Where the health ratchet and the debt report live on disk.
 *
 * Two files, two lifetimes:
 *
 *   .asf/code-health-baseline.json        durable, tracked  — the ratchet
 *   .asf/state/<project>/health-debt.json ephemeral, ignored — the last full report
 *
 * The baseline is tracked because it IS a decision: "this project's debt is 245
 * complexity violations, and that is the line". A reviewer can see it move. The
 * report is telemetry — it is regenerated from a measurement, and committing it
 * would dirty the tree on every health run.
 *
 * The split between the two is what makes the idle report cheap: the report is
 * written whenever the gate measures, so an idle session reads a file instead of
 * running 17 metrics to say the same thing.
 *
 * ADR-0019 — the baseline is the ratchet that makes past debt reportable instead of
 * blocking; it lives in the tracked home because it IS a decision a reviewer can see
 * move, and the report lives in state because it is telemetry regenerated from a
 * measurement.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { asfDir, homeStateDir, readPath, writePath, STATE_SUBDIR } from "../home.mjs";
import { runRoot } from "./paths.ts";
import type { HealthBaseline } from "../code-health/debt.d.mts";

/** The recorded baseline, or null when the project has never been measured. */
export function readBaseline(root: string): HealthBaseline | null {
  const file = readPath(root, "baseline");
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf-8")) as HealthBaseline;
  } catch {
    // An unreadable baseline is not a baseline. Returning null makes every failing
    // metric debt, which is the safe direction: it cannot manufacture a regression.
    return null;
  }
}

/** Write the baseline. The caller decides the value; this only places it. */
export function writeBaseline(root: string, payload: HealthBaseline): string {
  const file = writePath(root, "baseline");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(payload, null, 2) + "\n", "utf-8");
  return file;
}

/** The last full debt report for a project. */
export function debtFileFor(project: string): string {
  return join(homeStateDir(runRoot(), project), "health-debt.json");
}

/**
 * The same report at a path that does not depend on the project key.
 *
 * The keyed file is ASF's own state, and its key is a sanitisation rule
 * (`lib/project.mjs#sanitizeRoot`) that can change. A consumer outside ASF — betamaxx
 * relaying the report to a ticket — would have to replicate that rule, and a replicated
 * rule drifts. So the report is also written here, at a fixed path under the project,
 * and the contract is the path rather than the algorithm.
 *
 * It is deliberately NOT under `ASF_STATE_ROOT`: that override exists so a test cannot
 * corrupt the developer's live state, and this file is a contract with the project, not
 * ASF's private state. A test that writes it writes into its own fixture root.
 *
 * ADR-0019 — the debt is REPORTED, never a blocker, and "reported" means the PO can
 * reach it. The keyed path was reachable only by ASF; a report that an outside consumer
 * cannot find is reported to nobody, which is the same failure as leaving it in a TUI
 * the PO is not watching.
 */
export function stableDebtFile(root: string): string {
  return join(asfDir(root), STATE_SUBDIR, "health-debt.json");
}

export interface DebtCache {
  at?: string;
  report?: string;
  blocking?: number;
  debt?: number;
}

export function writeDebtReport(project: string, payload: DebtCache): void {
  const body = JSON.stringify(payload, null, 2) + "\n";
  const file = debtFileFor(project);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body, "utf-8");
  // The stable copy is the contract; a failure to write it must not lose the report, so
  // it is written after the keyed one and its failure is swallowed.
  try {
    const stable = stableDebtFile(runRoot());
    mkdirSync(dirname(stable), { recursive: true });
    writeFileSync(stable, body, "utf-8");
  } catch {
    /* the keyed copy is the record; the stable copy is a convenience */
  }
}

export function readDebtReport(project: string): DebtCache | null {
  const file = debtFileFor(project);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf-8")) as DebtCache;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}
