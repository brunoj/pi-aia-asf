export interface HealthRow {
  key: string;
  status: string;
  value?: unknown;
  threshold?: string;
  details?: string[];
  [key: string]: unknown;
}

export interface HealthBaseline {
  generatedAt?: string;
  metrics?: Record<string, { value?: unknown; status?: string }>;
}

export interface DebtSplit {
  blocking: HealthRow[];
  debt: HealthRow[];
  errors: HealthRow[];
}

export function splitDebt(
  rows: HealthRow[] | null | undefined,
  baseline: HealthBaseline | null | undefined,
): DebtSplit;

export function ratchetBaseline(
  baseline: HealthBaseline | null | undefined,
  rows: HealthRow[] | null | undefined,
  opts?: { at?: string },
): HealthBaseline;

export function debtReport(
  rows: HealthRow[] | null | undefined,
  baseline: HealthBaseline | null | undefined,
  opts?: { maxPerMetric?: number },
): string;

export function debtCounts(
  rows: HealthRow[] | null | undefined,
  baseline: HealthBaseline | null | undefined,
): { blocking: number; debt: number };
