/**
 * Type surface for the serial-or-parallel decision. Plain ESM JavaScript
 * implementation; this is the boundary index.ts may rely on.
 */
export interface WorkPackage {
  id: string;
  files: string[];
  dependsOn: string[];
  minutes: number;
}
export interface ParallelVerdict {
  verdict: "parallel" | "serial";
  serial?: number;
  criticalPath?: number;
  criticalPathIds?: string[];
  parallel?: number;
  speedup?: number;
  maxConcurrent?: number;
  independentCount?: number;
  conflicts?: unknown[];
  reasons: string[];
  errors?: string[];
  packages: number;
}
export function parseWorkPackages(markdown: string): { packages: WorkPackage[]; why: string };
export function parallelVerdict(opts?: { planText?: string; maxConcurrent?: number }): ParallelVerdict;
