/**
 * The forbidden list (anti-patterns) — rebuilt after the original uncommitted suite
 * was lost.
 *
 * The list split in two on purpose: a short floor that is always read, and the complete
 * list that is read when it bites. Both halves have to be guarded — the floor against
 * growing back into a wall, the full list against losing an entry nobody re-reads.
 */
import fs from "node:fs";
import path from "node:path";

const chk = (name, cond, detail) => {
  console.log(`  ${cond ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
  if (!cond) process.exitCode = 1;
};

export async function run({ extDir }) {
  const base = path.join(extDir, "skills", "aia-asf");
  const skill = fs.readFileSync(path.join(base, "SKILL.md"), "utf8");
  const anti = fs.readFileSync(path.join(base, "references", "06m-antipatterns.md"), "utf8");
  const refsDir = path.join(base, "references");
  const tree = fs.readdirSync(refsDir).map((f) => fs.readFileSync(path.join(refsDir, f), "utf8")).join("\n") + skill;

  console.log("=== 1. the floor exists, is short, and points somewhere ===");
  chk("the floor has its own heading", skill.includes("## Anti-patterns — the floor"));
  chk("it says the list is not complete here", skill.includes("a pattern is never dropped here, only detailed there"));
  chk("it routes to the complete list", skill.includes("references/06m-antipatterns.md"));
  const floor = skill.split("## Anti-patterns — the floor")[1].split("\n## ")[0];
  const bullets = floor.split("\n").filter((l) => l.startsWith("- "));
  chk("the floor stays short (<= 14 bullets)", bullets.length <= 14, `${bullets.length} bullets`);

  console.log("=== 2. the complete list is complete ===");
  chk("it is one list under a single heading", /## Anti-patterns/.test(anti));
  const entries = anti.split("\n").filter((l) => l.startsWith("- \u274c"));
  chk("the complete list carries the whole set (>= 40)", entries.length >= 40, `${entries.length} entries vs ${bullets.length} in the floor`);
  chk("the floor never invents a rule of its own", bullets.filter((b) => { const k = b.replace(/\s*\([^)]*\)\s*$/, "").slice(0, 28); return !anti.toLowerCase().includes(k.toLowerCase()); }).length <= 3, "at most 3 floor bullets are paraphrases");

  console.log("=== 3. every numbered pattern is still enforced somewhere ===");
  const markers = [...new Set([...anti.matchAll(/\bP\d{2}\b/g)].map((m) => m[0]))];
  chk("the list cites the rules it forbids breaking", markers.length >= 5, `${markers.length} markers`);
  const orphan = markers.filter((m) => !new RegExp(m + "\\b").test(tree));
  chk("no pattern is mentioned only in the list", orphan.length === 0, orphan.join(", ") || "all grounded");

  console.log("=== 4. the entries that exist because something went wrong ===");
  for (const e of [
    "Running parallel subagents that touch the same file",
    "Trusting a subagent's exit code or self-report",
    "Re-deriving context another live session already has",
    "empty handler or `coming soon` on a user-reachable path",
    "Fake, seed, demo or lorem-ipsum data on a path the user reads as their own",
    "An invented API signature, config key, endpoint, version or limit stated as fact",
    "Quietly deferring part of the ask",
    "Presenting a stub as complete because the tests written against it pass",
    "Vague commits or CHANGELOG placeholders",
    "Publishing anything beyond the configured release policy",
    "Publishing without testing the shipped artifact on publish",
    "Verifying against a cached/stale install",
    "Letting a document grow until edits start breaking",
    "Self-modifying the ASF's own rules",
  ]) {
    chk(`listed: ${e.slice(0, 42)}…`, anti.includes(e));
  }
  chk("the floor carries the delegation entry", skill.includes("parallel subagents that touch the same file"));
  chk("the floor carries the fabricated-review entry", skill.includes("fabricated compliance"));
  chk("the floor carries the completeness entry", skill.includes("Declaring done while specs are still"));

  // "Vague commits or CHANGELOG placeholders" is a listed anti-pattern, and for two
  // releases it was listed while the shipped CHANGELOG's own entry was the release
  // script's untouched placeholder. A rule nobody checks is a sign, not a guard.
  console.log("=== 5. the version we ship has something to say about itself ===");
  const version = JSON.parse(fs.readFileSync(path.join(extDir, "package.json"), "utf8")).version;
  const log = fs.readFileSync(path.join(extDir, "CHANGELOG.md"), "utf8");
  const section = log.split("\n").slice(log.split("\n").findIndex((l) => l.startsWith(`## [${version}]`)) + 1)
    .join("\n").split(/^## \[/m)[0];
  chk(`CHANGELOG has a section for the shipped ${version}`, log.includes(`## [${version}]`));
  chk("it is not the release script's placeholder", !/^-\s*\(describe changes for/m.test(section));
  const body = section.split("\n").filter((l) => l.trim() && !l.startsWith("###") && !l.startsWith("#")).join(" ");
  chk("it says what actually changed", body.length > 120, `${body.length} chars of prose`);
  chk("no version is listed twice", log.split("\n").filter((l) => /^## \[\d/.test(l)).length ===
    new Set(log.split("\n").filter((l) => /^## \[\d/.test(l)).map((l) => l.split("]")[0])).size);

  // The check above runs AFTER a release, so it can only catch a placeholder on the NEXT
  // run — 0.28.1 shipped with "- (describe changes for 0.28.1)" and this suite was green
  // during that release, because the tests run before the changelog is written. The
  // release script now refuses BEFORE it bumps anything, and that refusal is testable.
  console.log("=== 6. the release refuses a changelog nobody can read ===");
  const { unreleasedBody, changelogProblem } = await import("../scripts/changelog-guard.mjs");
  const withBody = "## [Unreleased]\n\n### A thing\n\nIt changed.\n\n## [0.1.0] - 2026-01-01\n\nold\n";
  chk("TRIGGER: a real entry is read", unreleasedBody(withBody).includes("It changed"), JSON.stringify(unreleasedBody(withBody)));
  chk("TRIGGER: a real entry is releasable", changelogProblem(withBody) === null, String(changelogProblem(withBody)));

  const empty = "## [Unreleased]\n\n## [0.1.0] - 2026-01-01\n\nold\n";
  chk("NON-TRIGGER: an empty section is refused", /is empty/.test(String(changelogProblem(empty))), String(changelogProblem(empty)));
  chk("and the refusal says why the suite cannot catch it", /tests run before/.test(String(changelogProblem(empty))));

  const placeholder = "## [Unreleased]\n\n### Added\n\n- (describe changes for 0.2.0)\n\n## [0.1.0] - 2026-01-01\n\nold\n";
  chk("NON-TRIGGER: the release script's own placeholder is refused", /placeholder/.test(String(changelogProblem(placeholder))), String(changelogProblem(placeholder)));
  // A guard that refuses its own bug report is a guard people delete: an entry that
  // EXPLAINS the placeholder necessarily contains the words "describe changes for".
  const mentions = "## [Unreleased]\n\n### The release shipped a placeholder\n\nIt wrote `- (describe changes for X)` when the section was empty.\n\n## [0.1.0] - 2026-01-01\n\nold\n";
  chk("NON-TRIGGER: prose that MENTIONS the placeholder is releasable", changelogProblem(mentions) === null, String(changelogProblem(mentions)));
  chk("NON-TRIGGER: a missing section is refused, not crashed", /is empty/.test(String(changelogProblem("# Changelog\n"))));
  chk("NON-TRIGGER: non-text is refused, not crashed", /is empty/.test(String(changelogProblem(null))));
}
