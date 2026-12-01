/**
 * Type surface for the delivery report. Plain ESM JavaScript implementation;
 * this is the boundary index.ts may rely on.
 */
import type { Ledger } from "./ledger.d.mjs";
import type { Authority, GateStat } from "./authority.d.mjs";

/** The four states a Definition-of-Done item can be in. */
export type DodState = "verified" | "unobserved" | "not-applicable" | "attested";

export interface DodVerdict {
  state: DodState;
  why: string;
}

/** Everything a check may look at. Every field is optional: a check that cannot
 * see its evidence reports `unobserved`, never a pass. */
export interface DodInput {
  ledger?: Ledger;
  root?: string;
  specs?: Array<{ id?: string; requirement?: string; status?: string }>;
  artifacts?: Array<{ path?: string; text?: string }>;
  fs?: { readdirSync: Function; readFileSync: Function };
  webTouched?: boolean;
  lastMutationAt?: number;
  /** The run's scale: the reviewer gate is large-work only. */
  scale?: string;
  findings?: Record<string, unknown>[];
  securityAcceptances?: Record<string, unknown>[];
  followUps?: Record<string, unknown>[];
  /** Met specs whose trace does not resolve — computed by the caller, which owns
   * the spec store and the filesystem. */
  untracedMet?: string[];
}

export interface DodItem {
  id: string;
  text: string;
  klass: "H" | "M" | "S";
  enforcedBy: string;
  check: (input: DodInput) => DodVerdict;
}

export const DOD_ITEMS: DodItem[];
export function itemState(item: DodItem, input: DodInput): DodVerdict;
export function renderDod(input?: DodInput): string;
export function renderDeliveryReport(input: {
  ledger: Ledger;
  authority: Authority;
  gateStats?: Record<string, GateStat>;
  /** `null` means the gate never ran this session — not the same as "it ran and found nothing". */
  completion?: { missing: string[]; exhausted?: boolean; reported?: string[]; park?: { reason: string } } | null;
  root?: string;
  specs?: Array<{ id?: string; requirement?: string; status?: string }>;
  artifacts?: Array<{ path?: string; text?: string }>;
  fs?: { readdirSync: Function; readFileSync: Function };
  webTouched?: boolean;
  lastMutationAt?: number;
  /** The run's scale: the reviewer gate is large-work only. */
  scale?: string;
  findings?: Record<string, unknown>[];
  securityAcceptances?: Record<string, unknown>[];
  followUps?: Record<string, unknown>[];
  untracedMet?: string[];
  perfAcceptances?: Record<string, unknown>[];
  measurements?: string[];
  notes?: string[];
}): string;
export function renderChecklist(): string;
