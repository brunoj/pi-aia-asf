/**
 * Type surface for the Definition-of-Done items with no producer. Plain ESM
 * JavaScript implementation; this is the boundary index.ts may rely on.
 */
import type { DodVerdict } from "./dod-states.d.mjs";
export function checkRegression(): DodVerdict;
export function checkSecrets(): DodVerdict;
export function checkAnswered(): DodVerdict;
export function checkBuild(): DodVerdict;
export function checkTriggers(): DodVerdict;
export function checkObservable(): DodVerdict;
export function checkSurface(): DodVerdict;
export function checkE2e(): DodVerdict;
