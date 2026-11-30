/**
 * Type surface for the Definition-of-Done checks. Plain ESM JavaScript
 * implementation; this is the boundary index.ts may rely on.
 */
import type { DodInput, DodVerdict } from "./report.d.mjs";

export { VERIFIED, UNOBSERVED, NOT_APPLICABLE, ATTESTED } from "./dod-states.d.mjs";

export function checkTests(input?: DodInput): DodVerdict;
export function checkBrowser(input?: DodInput): DodVerdict;
export function checkHealth(input?: DodInput): DodVerdict;
export function checkModel(input?: DodInput): DodVerdict;
export function checkPerfContract(input?: DodInput): DodVerdict;
export function checkDocs(input?: DodInput): DodVerdict;
export function checkSecurity(input?: DodInput): DodVerdict;
export function checkArtifact(input?: DodInput): DodVerdict;
export function checkSpecs(input?: DodInput): DodVerdict;
export function checkTrace(input?: DodInput): DodVerdict;
export function checkReview(input?: DodInput): DodVerdict;
