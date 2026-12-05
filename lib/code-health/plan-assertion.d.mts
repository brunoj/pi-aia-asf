import type { IndexCoverageResult, IndexFinding } from "./index-coverage.mjs";
export interface PlanAssertionFile {
  file: string;
  line: number;
}
export interface PlanAssertionResult {
  asserted: Set<string>;
  files: PlanAssertionFile[];
  scanned: number;
  total: number;
  truncated: boolean;
}
export const TEST_FILE_RE: RegExp;
export const PLAN_CALL_RE: RegExp;
export const ASSERT_RE: RegExp;
export const PLAN_FIELD_RE: RegExp;
export const WINDOW: number;
export const DEFAULT_LIMIT: number;
export function planAssertionAt(text: string, index: number): boolean;
export function planAssertions(text: string): Array<{ line: number }>;
export function mentions(text: string, name: string): boolean;
export function scanPlanAssertions(o?: {
  root?: string;
  files?: string[];
  readFile?: (p: string, enc: string) => Promise<string>;
  collections?: string[];
  limit?: number;
}): Promise<PlanAssertionResult>;
export function planAssertionFindings(coverage: IndexCoverageResult, plan: PlanAssertionResult): IndexFinding[];
