/** Type surface for perf-evidence.mjs. Plain ESM JavaScript; this is the boundary index.ts may rely on. */
export interface PerfVerdict {
  gate: string;
  verdict: "pass" | "fail" | "no-evidence" | "skipped";
  fired: boolean;
  scanned: number;
  findings: string[];
  reasons: string[];
}
export interface PerfScenario { scenario: string; file: string; [k: string]: unknown }
export const PERF_DIR: string;
export function loadPerfEvidence(root: string, opts?: { fs?: unknown }): { scenarios: PerfScenario[]; problems: string[]; dir: string; present: boolean };
export function scannedIsPass(scanned: number, opts?: { scannedZeroIsPass?: boolean }): { pass: boolean; reason: string };
export function perfVerdict(v: { gate: string; verdict: PerfVerdict["verdict"]; scanned: number; findings?: string[]; reasons?: string[] }): PerfVerdict;
export function noEvidence(gate: string, what: string): PerfVerdict;
export function renderPerfVerdict(v: PerfVerdict): string;
