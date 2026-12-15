/** Type surface for the release-evidence reader (`release-evidence.mjs`). */

export interface ReleaseEntry {
  kind: "release";
  package: string;
  version: string;
  /** Recorded only when the pipeline printed it — a guessed tag is not evidence. */
  tag?: string;
  /** The published artifact was installed from the registry and loaded. */
  verified: boolean;
  /** The release's own output showed a test runner. An observation, not an assumption. */
  suiteRan: boolean;
  command: string;
  root?: string;
}

export declare function isReleaseCommand(command: unknown): boolean;

/**
 * What this release shipped, or null when it is not a release or cannot be read.
 * Null is the honest answer for an unparseable release: a guessed version would be
 * evidence of a ship nobody can identify.
 */
export declare function deriveRelease(
  command: unknown,
  opts?: { exitCode?: number; output?: string; root?: string },
): ReleaseEntry | null;
