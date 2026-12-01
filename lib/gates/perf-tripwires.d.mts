/** Type surface for perf-tripwires.mjs. Plain ESM JavaScript; this is the boundary index.ts may rely on. */
export interface PerfVerdict {
  gate: string;
  verdict: "pass" | "fail" | "no-evidence" | "skipped";
  fired: boolean;
  scanned: number;
  findings: string[];
  reasons: string[];
}
import type { PerfScenario, PerfVerdict } from "./perf-evidence.d.mts";
export function queryBudgetGate(scenarios: PerfScenario[], opts?: { budget?: number; scannedZeroIsPass?: boolean }): PerfVerdict;
export function planScanGate(scenarios: PerfScenario[], opts?: { threshold?: number; scannedZeroIsPass?: boolean }): PerfVerdict;
export function loadGate(scenarios: PerfScenario[], opts?: { linearity?: number; scannedZeroIsPass?: boolean }): PerfVerdict;
