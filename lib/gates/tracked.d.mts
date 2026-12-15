/** Type surface for the tracked-work gate (`tracked.mjs`). */

export interface TrackedItem {
  at: number;
  by: string;
}

export interface TrackedState {
  /** Open items by id. A key here is work with no disposition yet. */
  open: Record<string, TrackedItem>;
  /** Ids whose agent has narrated a wait instead of acting. */
  waits: string[];
  /** Every id ever opened, for the evidence trail. */
  seen: string[];
  /** Ids resolved — the task boundary. A run opened for tracked work ends here. */
  resolved: string[];
  /** Ids parked. A park is NOT completion: the PO still has to answer. */
  parked: string[];
}

export declare const DISPOSITIONS: string[];

export interface TrackedMatchers {
  claim: RegExp;
  resolve: RegExp;
  park: RegExp;
  wait: RegExp;
}

/** Built-in matchers, widened (never replaced) by `gate.tracked.*` in the project config. */
export function matchersFromConfig(config?: Record<string, unknown>): TrackedMatchers;

export function createTracked(): TrackedState;

export function noteTrackedCall(
  tracked: TrackedState,
  call: { toolName?: string; input?: Record<string, unknown>; matchers?: TrackedMatchers },
): "claim" | "resolve" | "park" | "wait" | null;

export function danglingGaps(
  tracked: TrackedState | undefined,
  channel?: import("./input-channel.mjs").InputChannel | null,
): string[];
export function dispositions(
  channel?: import("./input-channel.mjs").InputChannel | null,
): string[];

export function trackedClear(tracked: TrackedState | undefined): boolean;

/**
 * Is the task this run was opened for finished? Claimed, nothing open, and at least
 * one item RESOLVED — a park does not count, because the PO still has to answer.
 */
export function taskComplete(tracked: TrackedState | undefined): boolean;
