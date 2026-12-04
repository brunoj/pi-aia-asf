export interface StoreEvidence {
  file: string;
  signal: string;
}
export const STORE_PATH_RE: RegExp;
export const STORE_CALL_RE: RegExp;
export const DRIVER_RE: RegExp;
export const DEFAULT_LIMIT: number;
export function isStorePath(rel: string): boolean;
export function storeSignalIn(text: string): string | null;
export function storeTouched(
  files: string[],
  o?: { root?: string; readFile?: (p: string, enc: string) => Promise<string>; limit?: number },
): Promise<{ touched: boolean; evidence: StoreEvidence[] }>;
