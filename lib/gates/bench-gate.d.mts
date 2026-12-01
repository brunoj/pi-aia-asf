/** Type surface for bench-gate.mjs. Plain ESM JavaScript; this is the boundary index.ts may rely on. */
export interface PerfVerdict {
  gate: string;
  verdict: "pass" | "fail" | "no-evidence" | "skipped";
  fired: boolean;
  scanned: number;
  findings: string[];
  reasons: string[];
}
import type { PerfScenario, PerfVerdict } from "./perf-evidence.d.mts";
export function benchGate(scenarios: PerfScenario[], opts?: {
  samples?: number; warmups?: number; significance?: number; effectRatio?: number;
  loadAverageFactor?: number; interleaved?: boolean; rawSamplesRetained?: boolean; scannedZeroIsPass?: boolean;
}): PerfVerdict;
