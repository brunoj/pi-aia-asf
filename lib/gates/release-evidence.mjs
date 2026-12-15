/**
 * Is this a RELEASE, and what did it actually ship?
 *
 * The principle: a release is a TERMINAL evidence kind. The run's deliverable is the
 * published artifact, so the moment the artifact is published and verified the run has
 * its terminal fact — it does not need a fresh suite run *after* the ship to prove that
 * the ship happened.
 *
 * The bug it fixes: shipping produced no evidence ASF could read. `npm run release` is
 * not a test command, so it recorded no `suite-run`; it recorded a `clean-room` entry
 * that only ever BLOCKED on failure and never satisfied anything on success. A run whose
 * whole deliverable was "publish version X" therefore had no way to say so, and the
 * completion gate kept demanding the evidence the release had already produced. Measured
 * on 2026-12-15: a Betamaxx run open ten days, whose `filesTouched` held ten files and
 * zero source files, steered four times on a stale verdict produced by its own deploy.
 *
 * What this does NOT do: it does not invent a fact the output does not contain. A release
 * whose output cannot be parsed is NOT evidence (it returns null), and `suiteRan` is an
 * OBSERVATION of the release's own output — if the pipeline printed no test evidence,
 * ASF does not claim the tests ran, and the suite floor stands.
 *
 * ADR-0019 — a health violation the baseline already recorded is reported debt, never a
 * blocker. This module is the other half of the same principle: a run is judged on what
 * IT did, and what this run did is ship a verified artifact.
 */

/** A release command, in the shapes a project actually runs it. */
const RELEASE_COMMAND = /(^|[\s;&|(])(npm|pnpm|yarn|bun)\s+(run\s+)?release\b|\bscripts\/release\.sh\b/;

/** The published artifact was installed from the registry and loaded. */
const VERIFIED_LINE = /PUBLISHED ARTIFACT VERIFIED:\s*([^\s@]+)@(\S+)/;
/** The same check failed. A release that did not verify is not a ship. */
const FAILED_LINE = /PUBLISHED ARTIFACT NOT VERIFIED:\s*([^\s@]+)@(\S+)/;
/** `✅ Released 0.25.0 → v0.26.0` — the old and new versions, the new one tagged. */
const RELEASED_LINE = /Released\s+(\S+)\s*(?:→|->)\s*(\S+)/;
/** `   Tag:   v0.26.0` */
const TAG_LINE = /Tag:\s*(\S+)/;

/**
 * Did a test runner print anything during the release?
 *
 * This is the one inference in the module, and it is deliberately narrow: it reads the
 * counts the runners themselves print, plus the "N passed" shape this project's own
 * suite uses. A release that prints none of these records `suiteRan: false` — ASF then
 * keeps demanding the suite, which is the correct outcome for a pipeline that ships
 * without testing.
 */
const TEST_EVIDENCE = /\bTests:\s*\d+\s+passed\b|\b\d+\s+tests?\s+passed\b|\b\d+\s+passing\b|\bok\s+\.\.\.\s*\d+\s+tests?|\b\d+\s+passed\b|\bALL SUITES PASSED\b/i;

export function isReleaseCommand(command) {
  return typeof command === "string" && RELEASE_COMMAND.test(command);
}

/**
 * What the pipeline's output says it shipped.
 *
 * Split out so `deriveRelease` stays a decision and this stays a read: the `??` chains
 * are the whole of the parsing, and folding them into the caller pushed its cyclomatic
 * complexity over the limit ASF enforces on everyone else.
 */
function readShipped(text) {
  const verified = VERIFIED_LINE.exec(text);
  const failed = FAILED_LINE.exec(text);
  const released = RELEASED_LINE.exec(text);
  const tagLine = TAG_LINE.exec(text);
  return {
    verified,
    // The verification line names the version the registry actually served, so it wins
    // over the release banner. The banner is the fallback for a pipeline that does not
    // verify (which then records `verified: false`).
    packageName: verified?.[1] ?? failed?.[1] ?? null,
    version: (verified?.[2] ?? failed?.[2] ?? released?.[2] ?? "").replace(/^v/, ""),
    tag: tagLine?.[1] ?? released?.[2] ?? null,
  };
}

/**
 * What this release shipped, or null when it is not a release or cannot be read.
 *
 * Null is the honest answer for an unparseable release: an entry with a guessed version
 * would be evidence of nothing, and the gate would accept it as proof of a ship nobody
 * can identify.
 */
export function deriveRelease(command, { exitCode = 0, output = "", root } = {}) {
  if (!isReleaseCommand(command)) return null;
  const text = typeof output === "string" ? output : "";
  const shipped = readShipped(text);
  if (!shipped.packageName || !shipped.version) return null;
  return {
    kind: "release",
    package: shipped.packageName,
    version: shipped.version,
    // Recorded only when the pipeline printed it. A tag ASF guessed is a tag nobody
    // can check, and the whole point of the entry is that a reviewer can check it.
    ...(shipped.tag ? { tag: shipped.tag } : {}),
    // A release that exited non-zero did not ship, whatever it printed before dying.
    verified: !!shipped.verified && exitCode === 0,
    suiteRan: TEST_EVIDENCE.test(text),
    command: command.slice(0, 400),
    ...(root ? { root } : {}),
  };
}
