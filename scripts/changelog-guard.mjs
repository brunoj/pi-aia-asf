/**
 * The release's own changelog guard.
 *
 * The defect this exists for: `scripts/release.sh` fell back to
 * `- (describe changes for X)` when `[Unreleased]` was empty, and because the test suite
 * runs BEFORE the changelog is written, no test ever saw the placeholder. It shipped —
 * 0.28.1 went out with the placeholder, and the anti-pattern suite only caught it on the
 * NEXT run, after the tag and the publish. A gate that runs before the thing it checks is
 * not a gate.
 *
 * So the check lives here, is called by the release script BEFORE anything is bumped, and
 * is testable on its own. It refuses rather than writing a placeholder nobody will read.
 */

/**
 * The `[Unreleased]` body, trimmed. Empty string when the section is missing or empty.
 *
 * The regex is the same one the release script uses to move the body, so the guard and the
 * writer cannot disagree about what "the unreleased section" means.
 */
export function unreleasedBody(text) {
  if (typeof text !== "string") return "";
  const m = text.match(/(## \[Unreleased\]\n)([\s\S]*?)(?=\n## \[|$)/);
  return m ? m[2].trim() : "";
}

/**
 * Why this changelog cannot be released, or null when it can.
 *
 * Two refusals, both about a release nobody can read: an empty section (nothing to say)
 * and the release script's own placeholder (something to say, but not by a human).
 */
export function changelogProblem(text) {
  const body = unreleasedBody(text);
  if (!body) return "CHANGELOG.md [Unreleased] is empty — write what changed before releasing. A release with no entry is a release nobody can read, and the suite cannot catch it: the tests run before this file is written.";
  // The placeholder is a LINE, not a phrase: a changelog entry that explains the
  // placeholder bug necessarily contains the words "describe changes for", and a guard
  // that refuses its own bug report is a guard people delete.
  if (/^-\s*\(describe changes for/m.test(body)) return "CHANGELOG.md [Unreleased] still holds the release script placeholder — replace it with what actually changed.";
  return null;
}

// CLI: `node scripts/changelog-guard.mjs [file]` exits 1 with the reason.
if (import.meta.url === `file://${process.argv[1]}`) {
  const fs = await import("node:fs");
  const file = process.argv[2] || "CHANGELOG.md";
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    console.error(`release refused: cannot read ${file}: ${e && e.message}`);
    process.exit(1);
  }
  const problem = changelogProblem(text);
  if (problem) {
    console.error(`release refused: ${problem}`);
    process.exit(1);
  }
}
