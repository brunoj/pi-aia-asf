/** Type surface for perf-dod.mjs. Plain ESM JavaScript; this is the boundary index.ts may rely on. */
export interface PerfVerdict {
  gate: string;
  verdict: "pass" | "fail" | "no-evidence" | "skipped";
  fired: boolean;
  scanned: number;
  findings: string[];
  reasons: string[];
}
import type { PerfScenario, PerfVerdict } from "./perf-evidence.d.mts";
export function runPerfGates(scenarios: PerfScenario[], params?: Record<string, { value: unknown }>): PerfVerdict[];
export function checkPerfEvidence(input?: { root?: string; fs?: unknown }): { state: string; why: string };
