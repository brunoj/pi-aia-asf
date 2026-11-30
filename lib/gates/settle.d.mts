import type { Ledger } from "./ledger.d.mjs";
export interface ParkRequest {
  reason: string;
  question: string;
  item?: string;
}
export interface SettleDecision {
  block: boolean;
  missing: string[];
  continuation?: string;
  report?: string | null;
  park?: ParkRequest;
  fingerprint?: string;
  steer?: number;
}
export function decideSettlement(
  ledger: Ledger,
  opts?: {
    scale?: "small" | "standard" | "major";
    webTouched?: boolean;
    continuationsSoFar?: number;
    seenSteers?: string[];
    /**
     * How many times each exact gap-set fingerprint has already been steered.
     * The escalation to a park is keyed on this count — `seenSteers` is a set
     * and cannot answer "how many times".
     */
    steerCounts?: Record<string, number>;
    /** The checkout the suite must have run in (see `coversProject`). */
    root?: string | null;
    /**
     * When this run last changed source. Evidence recorded before it (a health
     * verdict, a browser verification) is about code that has since changed.
     */
    lastMutationAt?: number;
    sourceMutated?: boolean;
    testRunRecorded?: boolean;
    reportFields?: string[];
    untracedMet?: string[];
    /** Tracked work opened this session; dangling items are a gap. */
    tracked?: import("./tracked.mjs").TrackedState;
    /**
     * Where a legitimate question belongs. When it is a work-item channel the
     * dangling-work steer names the park tool and the item instead of describing a
     * queue — with a ticket claimed, a question typed into the CLI blocks the session
     * on someone who is not watching it.
     */
    channel?: import("./input-channel.mjs").InputChannel | null;
    /** Pre-computed decision floor gaps (see lib/gates/decisions.mjs). */
    decisionGaps?: { gate?: string; gap: string; remedy: string }[];
  },
): SettleDecision;
export function renderCompletionGate(decision: { missing: string[]; park?: ParkRequest }): string;
export function classifyPark(missing?: string[]): ParkRequest | null;
export function steerFingerprint(missing?: string[]): string;
export const MAX_STEERS: number;
