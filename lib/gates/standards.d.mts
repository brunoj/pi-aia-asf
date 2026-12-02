export interface StandardRoute {
  ref: string;
  why: string;
}
export const BASELINE: string[];
export const ROUTES: Array<StandardRoute & { match: RegExp }>;
export function isGovernedChange(rel: string): boolean;
export function standardsFor(file: string, root?: string): StandardRoute[];
export function standardRead(p: string): string | null;
export function standardsDue(
  file: string,
  root: string,
  opts?: { consulted?: Set<string>; offered?: Set<string> },
): StandardRoute[];
export function questionsFor(ref: string, referencesDir: string): string[];
export function standardsSteer(o: { file: string; due: StandardRoute[]; referencesDir: string; afterCompaction?: number }): string;
