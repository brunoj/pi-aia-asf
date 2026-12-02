export const CONTRACT: string[];
export const PHASE_READS: Record<string, string[]>;
export function phaseReads(phase: string, referencesDir: string): string[];
export function contractSteer(o: { phase?: string; compaction: number; referencesDir: string }): string;
