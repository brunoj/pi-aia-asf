/**
 * Type surface for the Definition-of-Done states. Plain ESM JavaScript
 * implementation; this is the boundary index.ts may rely on.
 */
export type DodState = "verified" | "unobserved" | "not-applicable" | "attested";
export interface DodVerdict {
  state: DodState;
  why: string;
}
export const VERIFIED: "verified";
export const UNOBSERVED: "unobserved";
export const NOT_APPLICABLE: "not-applicable";
export const ATTESTED: "attested";
export const STATES: DodState[];
export function verified(why: string): DodVerdict;
export function unobserved(why: string): DodVerdict;
export function notApplicable(why: string): DodVerdict;
export function attested(why: string): DodVerdict;
