export interface IndexSite {
  file: string;
  line: number;
  method: string;
  kind: "doc" | "sql";
}
export interface CollectionCoverage {
  name: string;
  sites: IndexSite[];
  indexed: boolean;
  waived: string | null;
}
export interface IndexCoverageResult {
  collections: CollectionCoverage[];
  unindexed: CollectionCoverage[];
  indexed: string[];
  waived: string[];
  scanned: number;
  storeFiles: number;
  total: number;
  truncated: boolean;
}
export interface IndexFinding {
  file: string;
  line: number;
  rule: string;
  message: string;
}
export const READ_METHODS: RegExp;
export const COLLECTION_RE: RegExp;
export const INDEX_CALL_RE: RegExp;
export const REGISTRY_KEY_RE: RegExp;
export const SQL_READ_RE: RegExp;
export const SQL_UPDATE_RE: RegExp;
export const SQL_INDEX_RE: RegExp;
export const SQL_PK_RE: RegExp;
export const WAIVER_RE: RegExp;
export const CODE_EXT_RE: RegExp;
export const DEFAULT_LIMIT: number;
export function lineOf(text: string, index: number): number;
export function filterIsIdOnly(rest: string): boolean;
export function readCallAt(text: string, index: number): { method: string; idOnly: boolean } | null;
export function collectionsQueried(text: string): Array<{ name: string; line: number; method: string; kind: "doc" }>;
export function stringLiterals(text: string): Array<{ text: string; offset: number }>;
export function sqlTexts(text: string, rel?: string): Array<{ text: string; offset: number }>;
export function docIndexDeclarations(text: string): Set<string>;
export function sqlIndexDeclarations(text: string, rel?: string): Set<string>;
export function indexDeclarations(text: string, rel?: string): Set<string>;
export function tablesQueried(text: string, rel?: string): Array<{ name: string; line: number; method: string; kind: "sql" }>;
export function scanIndexCoverage(o?: {
  root?: string;
  files?: string[];
  readFile?: (p: string, enc: string) => Promise<string>;
  limit?: number;
}): Promise<IndexCoverageResult>;
export function indexCoverageFindings(result: IndexCoverageResult): IndexFinding[];
export const TEST_PATH_RE: RegExp;
