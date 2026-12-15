/**
 * What a recorded release means for THIS run.
 *
 * A release is a TERMINAL evidence kind: the run's deliverable is the published
 * artifact, so a verified release is proof the deliverable exists. Without it, a run
 * whose whole job was "publish version X" had no way to say so — `npm run release` is
 * not a test command, so it recorded no `suite-run`, and the only release-shaped entry
 * (`clean-room`) could BLOCK on failure but never satisfy anything on success. The gate
 * kept demanding the evidence the release had already produced.
 *
 * The rule, in three parts:
 *
 *  1. A VERIFIED release satisfies the artifact floor, and names the version and tag so
 *     a reviewer can check them (07-release: package.json, the tag and the npm release
 *     must match).
 *  2. A verified release satisfies the suite floor ONLY when its own output showed a
 *     test runner. `suiteRan` is an observation, never an assumption: a pipeline that
 *     ships without testing keeps owing the suite, which is the correct outcome.
 *  3. An UNVERIFIED release is a finding, not a pass. A release that ran and did not
 *     verify the published artifact is the one case where the ship is worse than no
 *     ship — something was published that nobody installed.
 *
 * ADR-0019 — a health violation the baseline already recorded is reported debt, never a
 * blocker; only a metric worse than the baseline blocks. This module is the same
 * principle applied to delivery: a run is judged on what IT did, and what it did is
 * publish a verified artifact.
 */

import { coversProject } from "./project-scope.mjs";

/**
 * The latest release that speaks for this project.
 *
 * Scope matters for the same reason it does everywhere else: the ledger is one per
 * process, so a session that released two checkouts must not let one's ship close the
 * other's run. An entry with no root is never held against the run.
 */
export function latestRelease(ledger, root) {
  const entries = (ledger?.entries || []).filter((e) => e.kind === "release" && coversProject(e.root, root));
  return entries.length ? entries[entries.length - 1] : null;
}

/**
 * The release facts for a run: `{ verified, suiteRan, entry }`.
 *
 * Pushes the gap when a release ran and did not verify, and the report line when it
 * did. A run that never released gets `{ verified: false, suiteRan: false }` and no
 * gap — not releasing is not a failure, it is a different kind of run.
 */
export function releaseFacts(ledger, { root, missing, reported }) {
  const entry = latestRelease(ledger, root);
  if (!entry) return { verified: false, suiteRan: false, entry: null };

  const named = `${entry.package}@${entry.version}${entry.tag ? ` (tag ${entry.tag})` : ""}`;
  if (!entry.verified) {
    missing.push(
      `the release ran but the published artifact was NOT verified for ${named} — something was published that nobody installed; ` +
        "fix the release and run it again (07-release step 7 is mandatory, not optional)",
    );
    return { verified: false, suiteRan: false, entry };
  }

  reported.push(
    `released ${named} and the published artifact was verified from the registry — the ship is this run's delivery evidence` +
      (entry.suiteRan ? "" : "; the release output showed no test run, so the suite floor still applies"),
  );
  return { verified: true, suiteRan: !!entry.suiteRan, entry };
}
