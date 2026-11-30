/**
 * The Definition-of-Done items with NO producer in this install.
 *
 * Split out of `dod-checks.mjs` (0.21.20): the file had outgrown the limit ASF
 * enforces on everyone else, and these checks have nothing in common with the ones
 * next door — every one of them returns `attested`, because nothing in this install
 * records the fact the item asks for.
 *
 * `attested` is the honest name for that. It is not a pass and not a failure: it
 * says "ASF cannot check this, and here is exactly what is missing". The alternative
 * — a tick, or silence — is how a checklist becomes a decoration.
 *
 * Each reason names the producer that does not exist, so the next person can build
 * it instead of guessing what the item meant.
 */

import { attested } from "./dod-states.mjs";


/** Items with no producer at all: named honestly rather than ticked. */
export function checkRegression() {
  return attested(
    "ASF records suite runs, not which fixes carried a regression test — the subset gate refuses a " +
      "path-scoped run that declares no impact area, which is a different fact",
  );
}

export function checkSecrets() {
  return attested(
    "enforced at write time by the secret-in-tracked-file blocker, which refuses the write; " +
      "no scan evidence exists, so a session that never attempted one has nothing to show",
  );
}

export function checkAnswered() {
  return attested("self-attested by design — this item is the agent answering the checklist");
}

/** Items whose producer is a build/behaviour harness ASF does not ship. */
export function checkBuild() {
  return attested(
    "ASF records no build evidence — the release pipeline runs typecheck, but nothing records its exit " +
      "code as an entry the report can read",
  );
}

export function checkTriggers() {
  return attested(
    "ASF records suite runs, not which conditionals were exercised — a trigger/non-trigger pair is a " +
      "property of the tests, and nothing enumerates it",
  );
}

export function checkObservable() {
  return attested(
    "the observable end state is the agent's account of what it saw — browser verification covers the " +
      "pages it drove, and nothing else is captured",
  );
}

export function checkSurface() {
  return attested(
    "ASF has no reachability graph — nothing proves a delivered feature is consumed by a UI or API, so " +
      "a dead feature is invisible to it",
  );
}

export function checkE2e() {
  return attested(
    "ASF records that a suite ran, not which entry point it went through — an end-to-end test and a unit " +
      "test are the same suite-run entry",
  );
}
