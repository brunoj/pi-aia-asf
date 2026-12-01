/** Type surface for perf-placement.mjs. Plain ESM JavaScript; this is the boundary index.ts may rely on. */
export interface PerfVerdict {
  gate: string;
  verdict: "pass" | "fail" | "no-evidence" | "skipped";
  fired: boolean;
  scanned: number;
  findings: string[];
  reasons: string[];
}
import type { PerfScenario, PerfVerdict } from "./perf-evidence.d.mts";
export const TIERS: string[];
export function placementGate(scenarios: PerfScenario[], opts?: { cheapBudgetSeconds?: number; scheduledBudgetSeconds?: number; scannedZeroIsPass?: boolean }): PerfVerdict;
export function resolveTarget(claim: { target?: string } | null, opts?: { target?: string }): { target: string | null; origin: string; ok: boolean; verdict?: string; reason?: string };
export function targetGate(scenarios: PerfScenario[], opts?: { target?: string; scannedZeroIsPass?: boolean }): PerfVerdict;
export function judgeAgainstTarget(measured: Record<string, number>, target: string): boolean | null;
