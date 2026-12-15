export function scratchSignals(): void;
/**
 * Create a temp dir removed when the process ends, however it ends.
 *
 * Guaranteed OUTSIDE `root` (default: cwd). A temp tree inside the repo is not isolated —
 * a walk-up from it finds the real project — so this refuses rather than fall back.
 */
export function scratchDir(prefix?: string, opts?: { root?: string }): string;
export function scratchFile(prefix?: string, name?: string): string;
export function scratchRemove(dir: string): void;
export function scratchLive(): number;
