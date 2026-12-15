export interface HealthVerdictSource {
  healthy?: boolean;
  exitCode?: number;
  ran?: number;
  skipped?: number;
  /** Per-metric rows: `{ key, status }`. The keys that did not measure are what
   * the delivery report needs to tell "not applicable" from "not observed". */
  rows?: Array<{ key: string; status: string }>;
  /** Failing metrics that got WORSE than the recorded baseline — this run's regression. */
  blocking?: number;
  /** Failing metrics the baseline already recorded — inherited debt, reported not blocking. */
  debt?: number;
}

export interface HealthRecord {
  verdict: string;
  scanned: number;
  skipped: number;
  level: string;
  recorded: boolean;
  error: string;
}

export function measuredMetrics(res: HealthVerdictSource | null | undefined): number;
export function skippedMetrics(res: HealthVerdictSource | null | undefined): number;
export function skippedMetricKeys(res: HealthVerdictSource | null | undefined): string[];
export function verdictOf(res: HealthVerdictSource | null | undefined): string;
export function measureSummary(res: HealthVerdictSource | null | undefined, level: string): string;
export function healthRunEntry(
  res: HealthVerdictSource | null | undefined,
  level: string,
): {
  kind: "health-run";
  level: string;
  verdict: string;
  scanned: number;
  skippedMetrics?: string[];
  blocking?: number;
  debt?: number;
};
export function recordLine(rec: HealthRecord): string;
