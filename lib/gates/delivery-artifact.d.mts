/** The shapes a delivery step writes, as globs relative to the project root. */
export const DEFAULT_PATTERNS: string[];

/** The project's patterns: the defaults plus whatever it declared in `gate.deliveryArtifacts`. */
export function deliveryPatterns(config?: Record<string, unknown> | null): string[];

/**
 * Is `file` a delivery artifact under `root`? A file outside the project is never one.
 */
export function isDeliveryArtifact(
  file: string | null | undefined,
  root: string | null | undefined,
  patterns?: string[] | null,
): boolean;
