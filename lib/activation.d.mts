export interface CallClass {
  mutates: boolean;
  source: boolean;
  path: string | null;
  via: string | null;
}
export function isSourcePath(p: unknown, exclude?: string[], root?: string | null): boolean;
export function isExcluded(p: unknown, exclude?: string[], root?: string | null): boolean;
export function bashWritesSource(cmd: unknown, exclude?: string[], root?: string | null): { writes: boolean; via?: string };
export function classifyToolCall(
  toolName: unknown,
  input: unknown,
  opts?: { exclude?: string[]; root?: string | null },
): CallClass;
export function activationDecision(o?: {
  call?: CallClass;
  activeRun?: { phase?: string; runId?: string } | null;
  passiveRunId?: string | null;
}): { activate: boolean; reason?: string };
export function delegatesUnguardedWrites(cmd: unknown): boolean;
