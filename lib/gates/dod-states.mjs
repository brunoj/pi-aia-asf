/**
 * The four states a Definition-of-Done item can be in.
 *
 * Its own module because three files need them and a string literal repeated in
 * three places is how "not-measured" and "not measured" become two states that
 * nobody can compare.
 *
 *   verified        evidence exists, and it says the item holds
 *   unobserved      the item applies but nothing was measured
 *   not-applicable  the item does not apply to this run, with the reason
 *   attested        no producer exists in this install; the agent's word is all there is
 *
 * `attested` is not a failure and is not a pass. It is the honest name for an item
 * ASF cannot check, and it is why the report can be trusted about the ones it can.
 */

export const VERIFIED = "verified";
export const UNOBSERVED = "unobserved";
export const NOT_APPLICABLE = "not-applicable";
export const ATTESTED = "attested";

export const STATES = [VERIFIED, UNOBSERVED, NOT_APPLICABLE, ATTESTED];

export const verified = (why) => ({ state: VERIFIED, why });
export const unobserved = (why) => ({ state: UNOBSERVED, why });
export const notApplicable = (why) => ({ state: NOT_APPLICABLE, why });
export const attested = (why) => ({ state: ATTESTED, why });
