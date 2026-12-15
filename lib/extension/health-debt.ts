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
import { homeStateDir, readPath, writePath } from "../home.mjs";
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

export interface DebtCache {
  at?: string;
  report?: string;
  blocking?: number;
  debt?: number;
}

export function writeDebtReport(project: string, payload: DebtCache): void {
  const file = debtFileFor(project);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(payload, null, 2) + "\n", "utf-8");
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
