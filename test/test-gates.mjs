/**
 * GATE suite — every gate ships with a negative control (P44).
 *
 * The failure this suite exists to prevent is not a gate that wrongly blocks. It
 * is a gate that silently stops checking anything and still reports green. So
 * each gate must demonstrate two behaviours: a fixture that MUST fire (proof of
 * power) and a near-miss that MUST NOT (proof it is not firing on everything).
 *
 * **A gate whose near-miss starts failing is a bug in the gate, not a test to
 * update.**
 *
 * Also here: the evidence ledger (P42), gate authority and utility budget
 * (P43/P45), the completion gate (P41), and ASF's own obligations declaration
 * (P39) validated against the guard's vocabulary before it is handed over.
 */
import { checkGate, assertCoverage, summarize, reset, verdict } from "./gate-harness.mjs";
import {
  BLOCKERS,
  evaluateBlockers,
  blockSecretWrite,
  blockTestSubset,
  blockCompoundTestExit,
  blockPushWithoutGreen,
  blockDestructiveGitDirty,
} from "../lib/gates/blockers.mjs";
import { createLedger, sessionFacts, renderLedger, validateEntry, coversProject } from "../lib/gates/ledger.mjs";
import { deriveSuiteRun } from "../lib/gates/suite-runs.mjs";
import { createAuthority, renderAuthority, PROMOTION_RULE } from "../lib/gates/authority.mjs";
import { decideSettlement, renderCompletionGate, MAX_STEERS, steerFingerprint, agentClosable, splitGaps, classifyPark, REPEAT_LIMIT, MAX_RUN_STEERS } from "../lib/gates/settle.mjs";
import { loadDeclarations, assertSignalsExist, validateTrigger, renderRules } from "../lib/gates/declarations.mjs";
import { createTracked, noteTrackedCall, danglingGaps, trackedClear, DISPOSITIONS, dispositions, matchersFromConfig } from "../lib/gates/tracked.mjs";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const REPO = new URL("..", import.meta.url).pathname;
const results = [];
const check = (name, cond, detail = "") => {
  results.push({ name, cond });
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};
const section = (s) => console.log(`\n=== ${s} ===`);

// ─── 1. The four blockers, each with fire + near-miss ──────────────────────
section("blockers: fire and near-miss fixtures");

const SECRET = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n";

const GATES = [
  {
    name: "secret-in-tracked-file",
    rule: "no-secret-in-tracked-file",
    class: "H",
    run: (input) => blockSecretWrite(input, {}),
    fire: [
      { path: "src/config.ts", content: `const key = "${SECRET}";` },
      { path: "src/aws.ts", content: `const id = "AKIAIOSFODNN7EXAMPLE";` },
      { path: "src/api.ts", content: `const t = "sk-proj-abcdefghijklmnopqrstuvwx";` },
      { path: "src/gh.ts", content: `const t = "ghp_${"a".repeat(36)}";` },
    ],
    nearMiss: [
      // The near-miss is the important half: these must NOT fire.
      { path: "src/config.ts", content: `const key = process.env.STRIPE_KEY;` },
      { path: "src/config.ts", content: `const placeholder = "YOUR_API_KEY_HERE";` },
      { path: ".env", content: `AWS_SECRET=${SECRET}` },
      { path: ".env.local", content: `TOKEN=${SECRET}` },
      { path: ".env.example", content: `TOKEN=sk-proj-abcdefghijklmnopqrstuvwx` },
      { path: "test/fixtures/token.json", content: `{"token":"sk-proj-abcdefghijklmnopqrstuvwx"}` },
      { path: "README.md", content: `use ${SECRET} as an example` },
    ],
  },
  {
    name: "test-subset-without-impact",
    rule: "test-subset-states-impact-area",
    class: "H",
    run: (input, ctx) => blockTestSubset(input, ctx),
    fire: [{ command: "npm test -- --grep auth" }, { command: "vitest run src/a.test.ts" }, { command: "npx jest --testPathPattern=cart" }],
    nearMiss: [
      { command: "npm test" },
      { command: "npm run test:unit" },
      { command: "vitest run" },
      // The impact area is stated in the command, which is the only place the
      // gate can read it: the old fixture passed `ctx.impactStated`, a hook no
      // caller ever set, so it asserted an exit that did not exist.
      { command: "ASF_IMPACT=authentication npm test -- --grep auth" },
      { command: "git status" },
      { command: "echo 'npm test is not a command here'" },
    ],
  },
  {
    name: "test-exit-from-trailing-step",
    rule: "test-exit-is-the-suite-exit",
    class: "H",
    run: (input, ctx) => blockCompoundTestExit(input, ctx),
    fire: [
      { command: "bash test/run-all.sh | grep -c FAIL" },
      { command: "npx vitest run | tail -5" },
      { command: "npm test; echo done" },
    ],
    nearMiss: [
      { command: "bash test/run-all.sh" },
      { command: "npm test" },
      { command: "ls | grep x" },
      // The heredoc body is data: the shell runs python3, not the suite.
      { command: "python3 - <<'PY'\nx = \"npm test | grep FAIL\"\nPY" },
    ],
  },
  {
    name: "push-without-recorded-green",
    rule: "full-suite-green-before-push",
    class: "H",
    run: (input, ctx) => blockPushWithoutGreen(input, ctx),
    fire: [{ command: "git push origin main" }, { command: "npm publish" }, { command: "git push --force" }],
    nearMiss: [
      { input: { command: "git push origin main" }, ctx: { suiteRuns: [{ scope: "full", exitCode: 0 }] } },
      { input: { command: "npm publish" }, ctx: { suiteRuns: [{ scope: "full", exitCode: 0 }] } },
      { command: "git push --dry-run origin main" },
      { command: "git status" },
      { command: "git commit -m x" },
    ],
  },
  {
    name: "destructive-git-dirty-tree",
    rule: "destructive-git-needs-clean-tree",
    class: "H",
    run: (input, ctx) => blockDestructiveGitDirty(input, ctx),
    fire: [
      { input: { command: "git reset --hard HEAD~1" }, ctx: { dirty: true } },
      { input: { command: "git clean -fd" }, ctx: { dirty: true } },
      { input: { command: "git push --force origin main" }, ctx: { dirty: true } },
      { input: { command: "git stash drop" }, ctx: { dirty: true } },
    ],
    nearMiss: [
      { input: { command: "git reset --hard HEAD~1" }, ctx: { dirty: false } },
      { input: { command: "git clean -fd" }, ctx: { dirty: false } },
      { input: { command: "git clean -n" }, ctx: { dirty: true } },
      { command: "git status" },
      { command: "git add -A" },
    ],
  },
];

reset();
const allFails = [];
for (const g of GATES) allFails.push(...checkGate(g));

const coverageFails = assertCoverage(
  BLOCKERS.map((b) => ({ name: b.name })),
  GATES.map((g) => ({ name: g.name })),
);
allFails.push(...coverageFails);

const sum = summarize();
check("every registered blocker ships fire + near-miss fixtures", allFails.length === 0, allFails.join(" | "));
check("the meta-assertion counts gates, not vibes", sum.total > 0);

section("blockers: fail-safe is stated per rule, never inherited");
const secret = BLOCKERS.find((b) => b.name === "secret-in-tracked-file");
const others = BLOCKERS.filter((b) => b.name !== "secret-in-tracked-file");
check("the secret rule blocks when its own check crashes", secret?.failSafe === "block");
check("the convenience rules degrade to allow when they crash", others.every((b) => b.failSafe === "allow"));

// A crashing blocker must be observable, not silent.
const crashing = evaluateBlockers("write", { path: "x.ts", content: "y" }, {}, { enabled: {} });
check("evaluateBlockers does not throw on ordinary input", typeof crashing === "object" && Array.isArray(crashing.verdicts));
const verdictsForCrash = evaluateBlockers(
  "write",
  { path: "src/x.ts", content: `const t = "AKIAIOSFODNN7EXAMPLE";` },
  {},
  { enabled: {} },
);
check("a secret is blocked through the public entry point", verdictsForCrash.block === true);
check("the block reason names an autonomous exit", /Autonomous exit/i.test(verdictsForCrash.reason || ""), verdictsForCrash.reason);
check("no blocker asks a human anything", !/confirm|approve\?\s*$|Allow\?/i.test(verdictsForCrash.reason || ""));

section("blockers: every blocker has an autonomous exit");
for (const b of BLOCKERS) {
  const sample = GATES.find((g) => g.name === b.name);
  const f0 = sample.fire[0];
  const fired = sample.run(f0.input ?? f0, f0.ctx ?? {});
  check(`${b.name}: its reason tells the agent what to do instead`, /Autonomous exit|run the full suite|commit|stash|environment/i.test(fired.reason || ""), fired.reason);
}

// ─── 2. Evidence ledger (P42) ──────────────────────────────────────────────
section("evidence ledger");

const ledger = createLedger();
const ok = ledger.append({ kind: "suite-run", command: "npm test", exitCode: 0, durationMs: 1200, testCount: 73, scope: "full" });
check("a well-formed entry is accepted", ok.ok === true);
const bad = ledger.append({ kind: "suite-run", command: "npm test", exitCode: 0 });
check("a malformed entry is rejected", bad.ok === false);
check("a rejected entry is RECORDED, not silently dropped", ledger.rejected.length === 1, ledger.rejected.join("; "));
check("a rejected entry is not in the ledger", ledger.count("suite-run") === 1);
check("an unknown kind is refused", ledger.append({ kind: "vibes", note: "it looked fine to me" }).ok === false);

check("a full-suite run is recognised from the command", deriveSuiteRun("npm test", { durationMs: 100, output: "73 passing" })?.scope === "full");
check("a subset run is recognised as a subset", deriveSuiteRun("npm test -- --grep auth", { durationMs: 50, output: "3 passing" })?.scope === "subset");
check("an unrelated command is not evidence", deriveSuiteRun("git status", { durationMs: 5 }) === null);
check("test count is 'unknown' when the runner output cannot be read", deriveSuiteRun("npm test", { durationMs: 100, output: "done" })?.testCount === "unknown");
check("test count is never 0 by default", deriveSuiteRun("npm test", { durationMs: 100, output: "nonsense" })?.testCount !== 0);
check("a read count is recorded", deriveSuiteRun("npm test", { durationMs: 100, output: "Tests: 42 passed" })?.testCount === 42);

section("scanned: 0 is never a pass");
const v0 = verdict({ fired: true, scanned: 0 });
check("a gate that examined nothing cannot report fired", v0.fired === false);
check("and it says so", typeof v0.reported === "string" && v0.reported.includes("not a pass"), v0.reported);
const v1 = verdict({ fired: true, scanned: 12 });
check("a gate that examined something keeps its verdict", v1.fired === true && v1.scanned === 12);

section("session facts (what a spec cannot express)");
const empty = createLedger();
const f1 = sessionFacts(empty, { scale: "standard", webTouched: true });
check("no health run is a gap", f1.missing.some((m) => m.includes("health")));
check("no full suite run is a gap", f1.missing.some((m) => m.includes("full test suite")));
check("touched web surface with no verification is a gap", f1.missing.some((m) => m.includes("browser")));
const f2 = sessionFacts(empty, { scale: "small", webTouched: false });
check("small work is held to the reduced set", !f2.missing.some((m) => m.includes("full test suite")));

const full = createLedger();
full.append({ kind: "health-run", level: "standard", verdict: "pass", scanned: 41 });
full.append({ kind: "suite-run", command: "npm test", exitCode: 0, durationMs: 4000, testCount: 73, scope: "full" });
full.append({ kind: "browser-verify", page: "/settings", action: "click save", assertion: "toast appears" });
check("a complete session has no gaps", sessionFacts(full, { scale: "standard", webTouched: true }).missing.length === 0, sessionFacts(full, { scale: "standard", webTouched: true }).missing.join("; "));

// ── one checkout may not stand in for another ────────────────────────────────
// The ledger is one per process. A session that touched two projects could close
// one run's completion gate with the other's green suite — the gate certified
// verification that had nothing to do with the code under review.
const bleed = createLedger();
bleed.append({ kind: "health-run", level: "standard", verdict: "pass", scanned: 41 });
bleed.append({ kind: "suite-run", command: "npm test", exitCode: 0, durationMs: 4000, testCount: 73, scope: "full", root: "/work/other-project" });
const bleedFacts = sessionFacts(bleed, { scale: "standard", webTouched: false, root: "/work/this-project" });
check("NEGATIVE: a green suite from a sibling checkout does not close this run's gap", bleedFacts.missing.some((g) => /not for this project/.test(g)), bleedFacts.missing.join("; ").slice(0, 100));
check("the gap names both roots, so the agent knows what to run", /\/work\/other-project/.test(bleedFacts.missing.join(" ")) && /\/work\/this-project/.test(bleedFacts.missing.join(" ")), bleedFacts.missing.join(" ").slice(0, 140));
const bleedSame = sessionFacts(bleed, { scale: "standard", webTouched: false, root: "/work/other-project" });
check("the same entry DOES count for the project it ran in", !bleedSame.missing.some((g) => /not for this project/.test(g)), bleedSame.missing.join("; ").slice(0, 90));

const nested = createLedger();
nested.append({ kind: "health-run", level: "standard", verdict: "pass", scanned: 41 });
nested.append({ kind: "suite-run", command: "npm test", exitCode: 0, durationMs: 4000, testCount: 73, scope: "full", root: "/work/mono" });
check("a suite run from a parent that covers the project still counts", !sessionFacts(nested, { scale: "standard", webTouched: false, root: "/work/mono/pkg" }).missing.some((g) => /not for this project/.test(g)));
nested.append({ kind: "suite-run", command: "npm test", exitCode: 0, durationMs: 4000, testCount: 73, scope: "full", root: "/work/mono/pkg" });
check("and a run inside the project counts", !sessionFacts(nested, { scale: "standard", webTouched: false, root: "/work/mono" }).missing.some((g) => /not for this project/.test(g)));

const unlabelled = createLedger();
unlabelled.append({ kind: "health-run", level: "standard", verdict: "pass", scanned: 41 });
unlabelled.append({ kind: "suite-run", command: "npm test", exitCode: 0, durationMs: 4000, testCount: 73, scope: "full" });
check("NEGATIVE: an unlabelled entry is never held against the run (a missing label cannot manufacture a gap)", sessionFacts(unlabelled, { scale: "standard", webTouched: false, root: "/work/this-project" }).missing.length === 0, sessionFacts(unlabelled, { scale: "standard", webTouched: false, root: "/work/this-project" }).missing.join("; "));
check("coversProject treats a trailing slash as the same directory", coversProject("/work/a/", "/work/a") === true);

// The same bleed for the health gate — and this one is not hypothetical: the
// 2,349-steer loop was a `fail` produced by measuring $HOME, demanded of a run about
// one small package. A verdict must speak for the tree it measured, in both
// directions: a pass from elsewhere cannot close the gap, and a fail from elsewhere
// cannot block a run for code it never touched.
const hOther = createLedger();
hOther.append({ kind: "health-run", level: "standard", verdict: "pass", scanned: 40, root: "/work/other" });
const hOtherFacts = sessionFacts(hOther, { scale: "standard", root: "/work/this" });
check("NEGATIVE: a PASS measured in another checkout does not close this run's health gap", hOtherFacts.missing.some((g) => /not this project/.test(g)), hOtherFacts.missing.join("; ").slice(0, 90));
check("the gap names both roots", /\/work\/other/.test(hOtherFacts.missing.join(" ")) && /\/work\/this/.test(hOtherFacts.missing.join(" ")));
check("the same PASS counts for the project it measured", !sessionFacts(hOther, { scale: "standard", root: "/work/other" }).missing.some((g) => /health gate/.test(g)));

const hFail = createLedger();
hFail.append({ kind: "health-run", level: "standard", verdict: "fail", scanned: 600, root: "/home/user" });
const hFailFacts = sessionFacts(hFail, { scale: "standard", root: "/work/pkg" });
check("NEGATIVE: a FAIL from another tree is not this run's violation to fix", !hFailFacts.missing.some((g) => /refactor the flagged code/.test(g)), hFailFacts.missing.join("; ").slice(0, 120));
check("and it is still reported as an unverified fact, not a pass", hFailFacts.missing.some((g) => /measured "\/home\/user"/.test(g)));

const hNoRoot = createLedger();
hNoRoot.append({ kind: "health-run", level: "standard", verdict: "pass", scanned: 12 });
check("NEGATIVE: an unlabelled health verdict is never held against the run", !sessionFacts(hNoRoot, { scale: "standard", root: "/work/this" }).missing.some((g) => /health gate/.test(g)), sessionFacts(hNoRoot, { scale: "standard", root: "/work/this" }).missing.join("; "));

const hNested = createLedger();
hNested.append({ kind: "health-run", level: "standard", verdict: "pass", scanned: 12, root: "/work/mono" });
check("a verdict from a monorepo root covers the package under it", !sessionFacts(hNested, { scale: "standard", root: "/work/mono/pkg" }).missing.some((g) => /not this project/.test(g)));

// Browser evidence is a measurement too, and it was the last kind that could bleed
// between checkouts: `ledger.has("browser-verify")` asked only whether SOME entry
// existed, so a page verified in one checkout satisfied another's browser gap.
const bOther = createLedger();
bOther.append({ kind: "browser-verify", page: "/orders", action: "loaded the list", assertion: "10 rows render", root: "/work/other" });
const bOtherFacts = sessionFacts(bOther, { webTouched: true, root: "/work/this" });
check("NEGATIVE: a browser verification from another checkout does not close this run's browser gap", bOtherFacts.missing.some((g) => /browser/.test(g)), bOtherFacts.missing.join("; ").slice(0, 110));
check("the browser gap names the tree that was verified", /\/work\/other/.test(bOtherFacts.missing.join(" ")));
check("the same verification counts for the project it verified", !sessionFacts(bOther, { webTouched: true, root: "/work/other" }).missing.some((g) => /browser/.test(g)));

const bNaOther = createLedger();
bNaOther.append({ kind: "browser-na", reason: "server-side retry policy only; no UI consumes this module", root: "/work/other" });
check("NEGATIVE: a structured n/a from another checkout does not close this one's gap", sessionFacts(bNaOther, { webTouched: true, root: "/work/this" }).missing.some((g) => /browser/.test(g)));

// Evidence about code that has since changed is evidence about the OLD code. The
// suite gate already compared its green against the newest source change; the health
// and browser gates did not, so measuring health and then editing closed the run on a
// verdict about code that no longer existed.
const T0 = Date.parse("2026-01-01T00:00:00Z");
const iso = (ms) => new Date(ms).toISOString();

const hFresh = createLedger();
hFresh.append({ kind: "health-run", level: "standard", verdict: "pass", scanned: 8, root: "/work/this" }, { at: iso(T0) });
check("a health verdict recorded after the last source change closes the gap",
  !sessionFacts(hFresh, { scale: "standard", root: "/work/this", lastMutationAt: T0 - 1000 }).missing.some((g) => /health gate/.test(g)));
const hStaleFacts = sessionFacts(hFresh, { scale: "standard", root: "/work/this", lastMutationAt: T0 + 1000 });
check("POSITIVE: a health verdict recorded BEFORE the last source change does not",
  hStaleFacts.missing.some((g) => /predates this run's last source change/.test(g)), hStaleFacts.missing.join("; ").slice(0, 110));
check("the stale-health gap names the tool that closes it", /asf_health/.test(hStaleFacts.missing.join(" ")));
check("a stale verdict blocks at small scale too (it is a measurement, not a ceremony)",
  sessionFacts(hFresh, { scale: "small", root: "/work/this", lastMutationAt: T0 + 1000 }).missing.some((g) => /predates/.test(g)));
check("NEGATIVE: with no mutation clock there is nothing to be stale against",
  !sessionFacts(hFresh, { scale: "standard", root: "/work/this", lastMutationAt: 0 }).missing.some((g) => /predates/.test(g)));

const bFresh = createLedger();
bFresh.append({ kind: "browser-verify", page: "/orders", action: "loaded", assertion: "rows render", root: "/work/this" }, { at: iso(T0) });
check("a browser verification recorded after the last source change closes the gap",
  !sessionFacts(bFresh, { webTouched: true, root: "/work/this", lastMutationAt: T0 - 1000 }).missing.some((g) => /browser/.test(g)));
check("POSITIVE: a browser verification recorded BEFORE the last source change does not",
  sessionFacts(bFresh, { webTouched: true, root: "/work/this", lastMutationAt: T0 + 1000 }).missing.some((g) => /predates this run's last source change/.test(g)));
const bNaFresh = createLedger();
bNaFresh.append({ kind: "browser-na", reason: "no UI consumes this module", root: "/work/this" }, { at: iso(T0) });
check("NEGATIVE: an n/a is a statement about the run, not a measurement of a page, so it does not go stale",
  !sessionFacts(bNaFresh, { webTouched: true, root: "/work/this", lastMutationAt: T0 + 1000 }).missing.some((g) => /browser/.test(g)));

const bNoRoot = createLedger();
bNoRoot.append({ kind: "browser-verify", page: "/orders", action: "loaded", assertion: "rows render" });
check("NEGATIVE: unlabelled browser evidence is never held against the run", !sessionFacts(bNoRoot, { webTouched: true, root: "/work/this" }).missing.some((g) => /browser/.test(g)), sessionFacts(bNoRoot, { webTouched: true, root: "/work/this" }).missing.join("; "));

// The baseline is the other unscoped kind, and the sharper one: it is what lets a
// red suite be reported as inherited debt instead of a regression. A baseline from
// another checkout would excuse failures it never measured.
const baseOther = createLedger();
baseOther.append({ kind: "suite-run", command: "pytest -q", exitCode: 1, durationMs: 10, testCount: 3, scope: "full", failing: ["test_a"], root: "/work/this" });
baseOther.append({ kind: "baseline-run", command: "pytest -q", exitCode: 1, durationMs: 10, failing: ["test_a"], scope: "full", head: "abc1234", root: "/work/other" });
const baseOtherFacts = sessionFacts(baseOther, { scale: "standard", root: "/work/this" });
check("NEGATIVE: a baseline from another checkout cannot excuse this run's red suite", baseOtherFacts.missing.some((g) => /never exited 0/.test(g)), baseOtherFacts.missing.join("; ").slice(0, 120));
check("and the reason names the tree the baseline measured", /\/work\/other/.test(baseOtherFacts.missing.join(" ")));

const baseSame = createLedger();
baseSame.append({ kind: "suite-run", command: "pytest -q", exitCode: 1, durationMs: 10, testCount: 3, scope: "full", failing: ["test_a"], root: "/work/this" });
baseSame.append({ kind: "baseline-run", command: "pytest -q", exitCode: 1, durationMs: 10, failing: ["test_a"], scope: "full", head: "abc1234", root: "/work/this" });
const baseSameFacts = sessionFacts(baseSame, { scale: "standard", root: "/work/this" });
check("a baseline for THIS tree still reports inherited debt", !baseSameFacts.missing.some((g) => /never exited 0/.test(g)) && baseSameFacts.reported.some((r) => /inherited from the recorded baseline/.test(r)), JSON.stringify(baseSameFacts.reported));

const baseNoRoot = createLedger();
baseNoRoot.append({ kind: "suite-run", command: "pytest -q", exitCode: 1, durationMs: 10, testCount: 3, scope: "full", failing: ["test_a"], root: "/work/this" });
baseNoRoot.append({ kind: "baseline-run", command: "pytest -q", exitCode: 1, durationMs: 10, failing: ["test_a"], scope: "full", head: "abc1234" });
check("NEGATIVE: an unlabelled baseline is never held against the run", !sessionFacts(baseNoRoot, { scale: "standard", root: "/work/this" }).missing.some((g) => /never exited 0/.test(g)));

// clean-room was recorded and rendered but never judged: a failed artifact install
// sat in the report as a line while the run could still close.
const crFail = createLedger();
crFail.append({ kind: "clean-room", package: "pi-aia-asf", result: "fail", command: "npm run release", root: "/work/this" });
const crFailFacts = sessionFacts(crFail, { root: "/work/this" });
check("a release ASF watched fail blocks the run", crFailFacts.missing.some((g) => /release pipeline ran and failed/.test(g)), crFailFacts.missing.join("; ").slice(0, 110));
check("and the gap names the command it saw", /npm run release/.test(crFailFacts.missing.join(" ")));

const crPass = createLedger();
crPass.append({ kind: "clean-room", package: "pi-aia-asf", result: "pass", command: "npm run release", root: "/work/this" });
check("a passing release is not a gap", !sessionFacts(crPass, { root: "/work/this" }).missing.some((g) => /release pipeline/.test(g)));

const crNone = createLedger();
check("NEGATIVE: a run that never released has no clean-room gap", !sessionFacts(crNone, { root: "/work/this" }).missing.some((g) => /release pipeline/.test(g)));

const crOther = createLedger();
crOther.append({ kind: "clean-room", package: "other", result: "fail", command: "npm run release", root: "/work/other" });
check("NEGATIVE: another checkout's failed release is not this run's gap", !sessionFacts(crOther, { root: "/work/this" }).missing.some((g) => /release pipeline/.test(g)));

const crNoRoot = createLedger();
crNoRoot.append({ kind: "clean-room", package: "pi-aia-asf", result: "fail", command: "npm run release" });
check("NEGATIVE: an unlabelled clean-room result is never held against the run", !sessionFacts(crNoRoot, { root: "/work/this" }).missing.some((g) => /release pipeline/.test(g)));

const hNotMeasured = createLedger();
hNotMeasured.append({ kind: "health-run", level: "standard", verdict: "not-measured", scanned: 0, root: "/work/other" });
check("a not-measured from another tree reports the wrong tree, not a disabled gate", (() => {
  const f = sessionFacts(hNotMeasured, { scale: "standard", root: "/work/this" });
  return f.missing.some((g) => /not this project/.test(g)) && !f.reported.some((r) => /did not measure anything/.test(r));
})(), JSON.stringify(sessionFacts(hNotMeasured, { scale: "standard", root: "/work/this" }).reported));

const naLedger = createLedger();
naLedger.append({ kind: "health-run", level: "standard", verdict: "pass", scanned: 10 });
naLedger.append({ kind: "suite-run", command: "npm test", exitCode: 0, durationMs: 1000, testCount: 5, scope: "full" });
naLedger.append({ kind: "browser-na", reason: "no UI in this change — pure backend module" });
check("a structured n/a with a reason satisfies the browser fact", sessionFacts(naLedger, { scale: "standard", webTouched: true }).missing.length === 0);

const redLedger = createLedger();
redLedger.append({ kind: "health-run", level: "standard", verdict: "pass", scanned: 10 });
redLedger.append({ kind: "suite-run", command: "npm test", exitCode: 1, durationMs: 1000, testCount: 5, scope: "full" });
check("a suite that never exited 0 is still a gap", sessionFacts(redLedger, { scale: "standard" }).missing.some((m) => m.includes("never exited 0")));

// Prime directive at the gate: a recorded `fail` verdict must block, at every scale,
// and must be closable by a later passing measurement (the LATEST verdict rules).
for (const scale of ["small", "standard", "major"]) {
  const failL = createLedger();
  failL.append({ kind: "health-run", level: "standard", verdict: "fail", scanned: 8 });
  check(`a failing health verdict blocks a ${scale} run with a refactor steer`,
    sessionFacts(failL, { scale }).missing.some((m) => /measured violations/.test(m) && /refactor/.test(m) && /asf_health/.test(m)));
}
const healedL = createLedger();
healedL.append({ kind: "health-run", level: "standard", verdict: "fail", scanned: 8 });
healedL.append({ kind: "health-run", level: "standard", verdict: "pass", scanned: 8 });
check("a later passing health run closes the failing-verdict gap", !sessionFacts(healedL, { scale: "small" }).missing.some((m) => /measured violations/.test(m)));
const warnL = createLedger();
warnL.append({ kind: "health-run", level: "standard", verdict: "warn", scanned: 8 });
check("a warn verdict is not treated as a violation", !sessionFacts(warnL, { scale: "standard" }).missing.some((m) => /measured violations/.test(m)));

check("the ledger renders scanned: 0 as not a pass", /examined nothing/.test(
  renderLedger(Object.assign(createLedger(), { entries: [{ kind: "health-run", level: "standard", verdict: "pass", scanned: 0 }] })),
));

// ─── 3. Authority and budget (P43/P45) ─────────────────────────────────────
section("gate authority: promotion proves power, not quiet");

const auth = createAuthority();
check("a new gate starts in probation", auth.currentState("secret-in-tracked-file") === "probation");

const quiet = auth.eligibility("g1", { cleanRuns: PROMOTION_RULE.cleanRunsRequired, caughtCases: 0, verdicts: 50, falsePositives: 0 });
check("a gate that never fires is NOT promoted", quiet.promote === false, quiet.reasons.join("; "));
check("and the reason says why in words a reviewer recognises", quiet.reasons.some((r) => r.includes("never fires")));

const earned = auth.eligibility("g2", { cleanRuns: PROMOTION_RULE.cleanRunsRequired, caughtCases: 1, verdicts: 50, falsePositives: 0 });
check("a gate with clean runs AND a caught fixture case is promoted", earned.promote === true, earned.reasons.join("; "));

const noisy = auth.eligibility("g3", { cleanRuns: 2, caughtCases: 1 });
check("insufficient clean runs blocks promotion", noisy.promote === false);

section("transitions are attributed or refused");
const noReason = auth.transition({ gate: "g4", to: "active", reason: "" });
check("a gate cannot change its own power without saying why", noReason.ok === false, noReason.error);
const withReason = auth.transition({ gate: "g5", to: "active", reason: "5 clean runs and 1 caught fixture case" });
check("an attributed transition is recorded", withReason.ok === true && auth.currentState("g5") === "active");
check("and it is reportable", typeof withReason.report === "string" && withReason.report.includes("probation → active"));
check("the log is append-only", auth.transitions.length >= 1);
check("an unknown state is refused", auth.transition({ gate: "g6", to: "godmode", reason: "because" }).ok === false);

section("utility budget: automatic demotion (P45)");
const auth2 = createAuthority();
auth2.transition({ gate: "push-gate", to: "active", reason: "earned" });
const demoted = auth2.checkBudget("push-gate", { verdicts: 100, falsePositives: 20, blocksThisRun: 1, budgets: { falsePositiveBudget: 0.05 } });
check("a gate exceeding its false-positive budget is demoted automatically", demoted.demote === true, demoted.reasons.join("; "));
check("the demotion names the evidence that caused it", demoted.reasons[0].includes("20/100"), demoted.reasons.join("; "));
check("and the state actually changed", auth2.currentState("push-gate") === "demoted");

const auth3 = createAuthority();
auth3.transition({ gate: "subset-gate", to: "active", reason: "earned" });
const overBlocks = auth3.checkBudget("subset-gate", { verdicts: 20, falsePositives: 0, blocksThisRun: 9, budgets: { blocksPerRunBudget: 3 } });
check("a gate that blocks repeatedly in one run is demoted", overBlocks.demote === true, overBlocks.reasons.join("; "));

const auth4 = createAuthority();
auth4.transition({ gate: "good-gate", to: "active", reason: "earned" });
const fine = auth4.checkBudget("good-gate", { verdicts: 100, falsePositives: 1, blocksThisRun: 1, budgets: { falsePositiveBudget: 0.05 } });
check("a working gate is left alone", fine.demote === false);

const auth5 = createAuthority();
check("a probation gate cannot be demoted (it is not blocking yet)", auth5.checkBudget("x", { verdicts: 100, falsePositives: 90 }).demote === false);

section("a bypass request is not evidence that a gate is wrong");
const auth6 = createAuthority();
auth6.transition({ gate: "g", to: "active", reason: "earned" });
// Nine bypass requests, zero confirmed-false fixtures: the gate stays active.
const bypassOnly = auth6.checkBudget("g", { verdicts: 100, falsePositives: 0, blocksThisRun: 2, budgets: { falsePositiveBudget: 0.05 } });
check("bypasses alone do not demote a gate", bypassOnly.demote === false, bypassOnly.reasons.join("; "));
check("and the ledger records a bypass as friction, not as a false positive", typeof auth6.recordVerdict("g", { fired: true, source: "bypass" }).confirmedFalse === "boolean");

// Authority is EARNED and REVOCABLE. `eligibility` existed and nothing called it, so
// every gate stayed on probation forever and the report described a ladder with no
// rungs — the `impactStated` shape: a documented mechanism nothing invokes.
const auth7 = createAuthority();
check("NEGATIVE: a gate that has been quiet but never caught anything is not promoted",
  auth7.eligibility("g", { cleanRuns: 9, caughtCases: 0, verdicts: 9 }).promote === false);
check("NEGATIVE: a gate that caught something but has not been quiet is not promoted",
  auth7.eligibility("g", { cleanRuns: 1, caughtCases: 3, verdicts: 4 }).promote === false);
check("POSITIVE: quiet AND caught promotes", auth7.eligibility("g", { cleanRuns: 5, caughtCases: 1, verdicts: 6 }).promote === true);
check("a transition without a reason is refused",
  auth7.transition({ gate: "g", to: "active" }).ok === false);
const promoted = auth7.transition({ gate: "g", to: "active", reason: "earned: 6 verdicts, 1 caught" });
check("a stated transition is recorded and the state is derived from it",
  promoted.ok === true && auth7.currentState("g") === "active");
check("an already-active gate does not promote twice",
  auth7.eligibility("g", { cleanRuns: 9, caughtCases: 2, verdicts: 11 }).alreadyActive === true);
check("NEGATIVE: a demoted gate is not promoted on the same numbers",
  (() => {
    const a = createAuthority();
    a.transition({ gate: "g", to: "active", reason: "earned" });
    a.transition({ gate: "g", to: "demoted", reason: "false positives" });
    return a.eligibility("g", { cleanRuns: 0, caughtCases: 0, verdicts: 0 }).promote === false;
  })());
check("POSITIVE: the demotion budget fires on a false-positive rate over the budget",
  (() => {
    const a = createAuthority();
    a.transition({ gate: "g", to: "active", reason: "earned" });
    return a.checkBudget("g", { falsePositives: 3, verdicts: 10, blocksThisRun: 0, budgets: {} }).demote === true;
  })());
check("NEGATIVE: a gate on probation is never demoted (there is nothing to revoke)",
  createAuthority().checkBudget("g", { falsePositives: 9, verdicts: 10, blocksThisRun: 9, budgets: {} }).demote === false);
// A demotion must record the REAL transition. `checkDemotion` used to append a
// hand-built `{gate, to, reason}` to the transcript instead of the object
// `checkBudget` produced, so the record could not say what the gate was demoted
// FROM — the one thing a change of power has to make visible.
check("a demotion returns the real transition, with where it came from",
  (() => {
    const a = createAuthority();
    a.transition({ gate: "g", to: "active", reason: "earned" });
    const c = a.checkBudget("g", { blocksThisRun: 5, verdicts: 20, falsePositives: 0, budgets: { blocksPerRunBudget: 3 } });
    return c.demote === true && c.transition && c.transition.from === "active" && c.transition.to === "demoted" && !!c.transition.at && !!c.transition.evidence;
  })());
check("and the authority state actually moves to demoted",
  (() => {
    const a = createAuthority();
    a.transition({ gate: "g", to: "active", reason: "earned" });
    a.checkBudget("g", { blocksThisRun: 5, verdicts: 20, falsePositives: 0, budgets: { blocksPerRunBudget: 3 } });
    return a.currentState("g") === "demoted";
  })());
check("the report separates \"examined nothing\" from \"confirmed false\"",
  /2 examined nothing/.test(renderAuthority(createAuthority(), { g: { verdicts: 6, fired: 1, confirmedFalse: 0, examinedNothing: 2, blocks: 1 } })));

// The live narration steer and the settle gap are two wordings of one rule. The
// settle path was fixed to name the park tool and item; this one still said "park it
// where the reviewer sees it", which is a description the agent has to interpret.
// Two wordings for one rule is how the vague one survives: the fix landed in the path
// that was being tested.
{
  const [named] = dispositions({ kind: "work-item", tool: "bmx_request_input", item: "BMX-42" });
  check("the live wait steer names the park tool", /bmx_request_input/.test(named), named);
  check("and the item it acts on", /BMX-42/.test(named), named);
  const [generic] = dispositions(null);
  check("with no channel it stays a description, because there is no tool to name", !/bmx_request_input/.test(generic), generic);
  const src = fs.readFileSync(new URL("../lib/extension/handlers/observe-work.ts", import.meta.url), "utf-8");
  check("NEGATIVE: the live steer no longer hardcodes the vague wording", !/Park it where the reviewer sees it/.test(src));
  check("it uses the shared dispositions", /dispositions\(channel\)/.test(src));
}

section("authority rendering is honest about a silent gate");
const rendered = renderAuthority(createAuthority(), {});
check("no verdicts is reported, not read as clean", /which is reported, not read as clean/.test(rendered), rendered.slice(0, 120));

// ─── 4. Completion gate (P41) ──────────────────────────────────────────────
section("completion gate");

const l2 = createLedger();
const d1 = decideSettlement(l2, { scale: "standard", webTouched: false, continuationsSoFar: 0 });
check("an empty session cannot settle", d1.block === true);
check("the continuation names exactly what is missing", typeof d1.continuation === "string" && d1.continuation.includes("Missing"));
// A warranted loop has NO ceiling. Claiming one is what made the 2026-11-07
// loop read as "1st of at most 2 continuations" forever.
check("the continuation never claims a ceiling it does not have", !/of at most|at most \d+|max(imum)? of \d+/i.test(d1.continuation));
check("the continuation says the work is not stopped", /Nothing here stops you/.test(d1.continuation));
// The wording must match the mechanism. This line used to promise "no ceiling on
// warranted work" while the loop ran 2,349 times — the sin was never the ceiling,
// it was claiming a ceiling that did not exist (or denying one that did). Both
// bounds are now real, so the text names them.
check("and it states the bounds ASF actually enforces", /parked for the PO/.test(d1.continuation) && d1.continuation.includes(String(REPEAT_LIMIT + 1)) && d1.continuation.includes(String(MAX_RUN_STEERS)), d1.continuation.slice(-160));
check("the completion gate never asks a human anything", !/please confirm|approve|Allow\?/i.test(d1.continuation));
check("the steer carries a fingerprint of exactly its gaps", d1.fingerprint === steerFingerprint(d1.missing));

const d2 = decideSettlement(l2, { scale: "standard", webTouched: false, continuationsSoFar: 1, seenSteers: [d1.fingerprint] });
// The same REAL gap must keep being raised — the loop is the mechanism, and it
// may run as long as the gap is real. What it must not do is pretend the gap is
// a new one, or stop asking while the gap is still open.
check("a repeated real gap is raised again, not dropped", d2.block === true && d2.steer === 2);
check("but it is worded as a repeat, not as new information", /still open after 1 previous steer/.test(d2.continuation));
check("and it names the same gaps", d2.fingerprint === d1.fingerprint);
// negative control: a DIFFERENT gap is still raised after a steer — the rule is no repeats, not a cap of one
const l2b = createLedger();
const d2b = decideSettlement(l2b, { scale: "standard", sourceMutated: true, continuationsSoFar: 1, seenSteers: [d1.fingerprint] });
check("a new, different gap is still raised", d2b.block === true && d2b.fingerprint !== d1.fingerprint);
// A real gap is never SILENTLY dropped. Past the run's steer budget the gate
// stops re-asking — but it escalates to a PO park that still names every gap,
// which is what the 2,349-steer loop never did. "Keep asking forever" was the
// behaviour that broke, not the visibility of the gap.
for (const n of [MAX_STEERS, MAX_STEERS * 10, 1000]) {
  const d2c = decideSettlement(l2b, { scale: "standard", sourceMutated: true, continuationsSoFar: n });
  if (n < MAX_RUN_STEERS) {
    check(`at steer ${n} a real gap still blocks`, d2c.block === true && d2c.steer === n + 1, JSON.stringify({ block: d2c.block, steer: d2c.steer }));
  } else {
    check(`at steer ${n} the gap is escalated, never dropped`, !!d2c.park && (d2c.missing || []).length > 0 && d2c.steer === n + 1, JSON.stringify({ park: !!d2c.park, missing: (d2c.missing || []).length }));
    check(`and the escalation still carries the unresolved gaps to the PO at ${n}`, (d2c.park?.question || "").includes(d2c.missing[0]), (d2c.park?.question || "").slice(0, 60));
  }
}

section("A7: specs met this run need a trace");
const tr = decideSettlement(createLedger(), { scale: "small", untracedMet: ["spc-1"] });
check("a spec met this run without a trace holds the run", tr.block === true && tr.missing.some((m) => /spc-1/.test(m) && /trace/.test(m)), tr.missing.join(" | "));
check("NEGATIVE: no untraced specs, no trace gap", decideSettlement(createLedger(), { scale: "small" }).missing.every((m) => !/trace/.test(m)));

section("a gate can only block on something the agent can close");
{
  const std = decideSettlement(createLedger(), { scale: "standard" });
  check("the health gap names the agent-side tool, not a slash command",
    std.missing.some((m) => /asf_health tool/.test(m)) && !std.missing.some((m) => /\/asf\s+health/.test(m)),
    std.missing.join(" | "));
  // The structural guarantee behind the 2026-11-07 loop: sweep every shape of
  // session and require that NOTHING the gate can block on needs a human keystroke.
  const shapes = [];
  for (const scale of ["small", "standard", "major"]) {
    for (const webTouched of [false, true]) {
      const l = createLedger();
      shapes.push(decideSettlement(l, { scale, webTouched }));
      shapes.push(decideSettlement(l, { scale, webTouched, sourceMutated: true }));
    }
  }
  const offending = shapes.flatMap((d) => (d.block ? d.missing : []));
  check("no blocking gap ever needs a human action (loop-proof sweep)",
    offending.every(agentClosable),
    offending.filter((m) => !agentClosable(m)).join(" | ") || `${offending.length} gaps swept, all agent-closable`);
  check("a human-only gap is reported rather than blocked", (() => {
    const d = decideSettlement(createLedger(), { scale: "standard" });
    return (d.reported || []).every((g) => !agentClosable(g));
  })());
  // `reportFields` was an option no caller ever passed, feeding a gate that could
  // therefore never fire. A gate that is always true is not a gate; it is gone.
  const settleSrc = fs.readFileSync(new URL("../lib/gates/settle.mjs", import.meta.url), "utf-8").replace(/\/\/[^\n]*/g, "");
  check("NEGATIVE: the dead reportFields option is gone from the gate", !/reportFields/.test(settleSrc));
  check("agentClosable refuses a slash-command gap", agentClosable("/asf health was not run") === false);
  // The split itself is the guarantee: a human-only gap can never enter the
  // blocking list, whatever a future gate writes into it.
  const sp = splitGaps(["/asf health was not run", "run the tests", "type /asf approve", "needs your approval to deploy"]);
  check("splitGaps routes human-only gaps to reported", sp.reported.length === 3 && sp.blocking.length === 1, JSON.stringify(sp));
  check("NEGATIVE: a plain evidence gap still blocks", sp.blocking[0] === "run the tests");
  // The routing, not just the helper: a gap whose text needs a human must reach
  // the REPORTED list through decideSettlement itself.
  const viaSpec = decideSettlement(createLedger(), { scale: "small", untracedMet: ["needs your approval to proceed"] });
  check("decideSettlement routes a human-only gap to reported, never to blocking",
    viaSpec.block === false && (viaSpec.reported || []).length === 1 && viaSpec.missing.length === 0,
    JSON.stringify({ missing: viaSpec.missing, reported: viaSpec.reported })?.slice(0, 140));
  check("agentClosable accepts a gap the agent can do", agentClosable("run the tests that cover the change") === true);
}

section("completion floor: source changed => a passing test run");
const fl = createLedger();
const fa = decideSettlement(fl, { scale: "small", sourceMutated: true, testRunRecorded: false });
check("small run with source changes and no test cannot settle", fa.block === true && fa.missing.some((m) => /no passing test run/.test(m)), fa.missing.join(" | "));
const fb = decideSettlement(fl, { scale: "small", sourceMutated: true, testRunRecorded: true });
check("small run with a passing test run settles (no health/full-suite ceremony)", fb.block === false && fb.missing.length === 0, fb.missing.join(" | "));
const fc = decideSettlement(fl, { scale: "small", sourceMutated: false });
check("small run without source changes is not held to the floor", fc.block === false);
check("evidence gaps are never parked as human input", fa.park === undefined);

const d3 = decideSettlement(full, { scale: "standard", webTouched: true, continuationsSoFar: 0 });
check("a session with real evidence settles", d3.block === false && d3.missing.length === 0);
check("the rendered gate says all facts are recorded", /all session facts recorded/.test(renderCompletionGate(d3)));

// ─── 4b. Tracked work: "waiting" is not a disposition ─────────────────────
section("dangling tracked work");

const SAID = "Left In Progress at testing — deliberately not resolved, because the user-visible "
  + "outcome still isn’t confirmed, and not parked, since you told me not to ask you for anything. "
  + "It flips the moment their thread replies: Resume succeeds and I resolve it with mail to ClearStory; "
  + "fails and I re-diagnose from the factory’s own sentence.";

const trOpen = createTracked();
noteTrackedCall(trOpen, { toolName: "bmx_claim", input: { ticket_id: "BMX-42" } });
check("a claimed item is tracked work", Object.keys(trOpen.open).length === 1);

const trWait = createTracked();
noteTrackedCall(trWait, { toolName: "bmx_claim", input: { ticket_id: "BMX-42" } });
check("progress text that describes real work is not a wait",
  noteTrackedCall(trWait, { toolName: "bmx_ticket_progress", input: { ticket_id: "BMX-42", text: "Implemented the retry path; running the full suite now, then I will submit the PR." } }) === null);
noteTrackedCall(trWait, { toolName: "bmx_ticket_progress", input: { ticket_id: "BMX-42", text: SAID } });
check("the sentence that broke the loop IS recognised as a wait", trWait.waits.includes("BMX-42"), JSON.stringify(trWait.waits));

const waitGap = danglingGaps(trWait)[0] || "";
check("a narrated wait is named as not-a-state", /not a state ASF recognises/.test(waitGap), waitGap.slice(0, 120));
check("and all three dispositions are offered", DISPOSITIONS.every((d) => waitGap.includes(d.slice(0, 24))), waitGap.slice(0, 160));

// The PO's rule: with a ticket claimed, a question typed into the CLI blocks the
// session on someone who is not watching it. "Park it where a reviewer sees it" is a
// description the agent has to interpret; naming the tool and the item is an action
// it can take. The channel is derived from the tools the session actually has, so
// this is also how ASF knows whether the Betamaxx plugin is installed.
const chWork = { kind: "work-item", tool: "bmx_request_input", item: "BMX-42", others: [] };
const named = danglingGaps(trWait, chWork)[0] || "";
check("with a park channel the steer names the tool", named.includes("bmx_request_input"), named.slice(0, 160));
check("and the item it parks", named.includes("BMX-42"), named.slice(0, 160));
check("and says why the CLI is the wrong channel", /blocks the session/.test(named), named.slice(0, 220));
check("NEGATIVE: no channel falls back to the generic disposition", !danglingGaps(trWait)[0].includes("bmx_request_input"));
check("NEGATIVE: a conversation channel names no tool", !danglingGaps(trWait, { kind: "conversation", reason: "no work item is claimed" })[0].includes("bmx_request_input"));
check("dispositions() keeps all three moves", dispositions(chWork).length === 3 && dispositions(null).length === 3);
check("and only the park move changes", dispositions(chWork)[1] === DISPOSITIONS[1] && dispositions(chWork)[2] === DISPOSITIONS[2]);

const trResolved = createTracked();
noteTrackedCall(trResolved, { toolName: "bmx_claim", input: { ticket_id: "BMX-1" } });
noteTrackedCall(trResolved, { toolName: "bmx_submit_resolution", input: { ticket_id: "BMX-1", summary: "did the thing" } });
check("resolving clears it", trackedClear(trResolved) && danglingGaps(trResolved).length === 0);

const trParked = createTracked();
noteTrackedCall(trParked, { toolName: "bmx_claim", input: { ticket_id: "BMX-2" } });
noteTrackedCall(trParked, { toolName: "bmx_request_input", input: { ticket_id: "BMX-2", question: "deploy now?" } });
check("parking clears it — parking is a legal disposition", trackedClear(trParked) && danglingGaps(trParked).length === 0);

// A project whose tools name the item differently used to be uncloseable: the claim
// was tracked under `tool:bmx_claim`, the resolve closed a key nobody had opened, and
// the gap stayed open no matter what the agent did. An unclosable gap is the exact
// defect this area exists to prevent.
const trNoId = createTracked();
noteTrackedCall(trNoId, { toolName: "bmx_claim", input: { card_id: "CARD-7" } });
check("an unidentifiable claim is still tracked", Object.keys(trNoId.open).length === 1, Object.keys(trNoId.open).join(","));
noteTrackedCall(trNoId, { toolName: "bmx_submit_resolution", input: { card_id: "CARD-7" } });
check("NEGATIVE: and the correct resolve action can still close it", trackedClear(trNoId) && danglingGaps(trNoId).length === 0, Object.keys(trNoId.open).join(","));

const mIdKeys = matchersFromConfig({ "gate.tracked.idKeys": "card_id" });
const trIds = createTracked();
noteTrackedCall(trIds, { toolName: "bmx_claim", input: { card_id: "C-1" }, matchers: mIdKeys });
noteTrackedCall(trIds, { toolName: "bmx_claim", input: { card_id: "C-2" }, matchers: mIdKeys });
check("a project can name its own id field, and items stay separate", Object.keys(trIds.open).join(",") === "C-1,C-2", Object.keys(trIds.open).join(","));
noteTrackedCall(trIds, { toolName: "bmx_submit_resolution", input: { card_id: "C-1" }, matchers: mIdKeys });
check("resolving one leaves the other genuinely open", Object.keys(trIds.open).join(",") === "C-2" && danglingGaps(trIds).length === 1, Object.keys(trIds.open).join(","));
check("NEGATIVE: an id-less resolve does not clear work it never named", (() => {
  const t = createTracked();
  noteTrackedCall(t, { toolName: "bmx_claim", input: { ticket_id: "BMX-9" } });
  noteTrackedCall(t, { toolName: "bmx_claim", input: { card_id: "other" } });
  noteTrackedCall(t, { toolName: "bmx_submit_resolution", input: { card_id: "other" } });
  return Object.keys(t.open).join(",") === "BMX-9";
})(), "an unrelated named item must survive");

// A narrated wait is a confession about work that is ALREADY open. It used to
// CREATE an item (`tool:<name>`), which no resolve/park call can ever name: the
// gap was unanswerable and the run could not close on it (2026-11 trace, where
// `bmx_set_status` opened `tool:bmx_set_status`).
const trWaitNone = createTracked();
noteTrackedCall(trWaitNone, { toolName: "bmx_ticket_progress", input: { card_id: "X", text: "still waiting on the vendor to reply" } });
check("NEGATIVE: a narrated wait with nothing open invents no work",
  Object.keys(trWaitNone.open).length === 0 && danglingGaps(trWaitNone).length === 0, Object.keys(trWaitNone.open).join(","));

const trWaitNull = createTracked();
noteTrackedCall(trWaitNull, { toolName: "bmx_claim", input: { ticket_id: "BMX-11" } });
noteTrackedCall(trWaitNull, { toolName: "bmx_ticket_progress", input: { ticket_id: "BMX-11", text: "still waiting on the vendor to reply" } });
check("NEGATIVE: a narrated wait never opens an item called 'null'", !Object.keys(trWaitNull.open).includes("null"), Object.keys(trWaitNull.open).join(","));
check("and the wait is still tracked on the item it is about, so the gate can see it", danglingGaps(trWaitNull).length === 1 && /waiting|narrated/.test(danglingGaps(trWaitNull)[0]), danglingGaps(trWaitNull)[0]?.slice(0, 60));
noteTrackedCall(trWaitNull, { toolName: "bmx_submit_resolution", input: { ticket_id: "BMX-11" } });
check("and it is closeable by the real resolve action", trackedClear(trWaitNull), Object.keys(trWaitNull.open).join(","));

const trNone = createTracked();
check("a session that claimed nothing is held to nothing", danglingGaps(trNone).length === 0);

// The vocabulary is a tripwire, not an authority: a project may widen it, and a
// typo in a config file must never be able to switch the gate off.
const mCfg = matchersFromConfig({ "gate.tracked.claim": "grabWorkItem", "gate.tracked.wait": ["still stuck on", 42, null] });
const trCfg = createTracked();
check("a project can widen the claim vocabulary", noteTrackedCall(trCfg, { toolName: "linear_grabWorkItem", input: { id: "L-1" }, matchers: mCfg }) === "claim");
check("widening never replaces the built-ins", noteTrackedCall(trCfg, { toolName: "bmx_claim", input: { ticket_id: "BMX-5" }, matchers: mCfg }) === "claim");
check("a project's own phrasing of a wait is caught", noteTrackedCall(trCfg, { toolName: "linear_progress", input: { id: "L-1", text: "still stuck on the vendor" }, matchers: mCfg }) === "wait");
check("non-string config entries are ignored, not compiled into the matcher", danglingGaps(trCfg).length === 2, Object.keys(trCfg.open).join(","));
check("empty config yields the built-ins unchanged", matchersFromConfig().claim.source === /(^|[_-])(claim|assign|take|acquire)([_-]|$)/i.source);
check("no matcher matches the empty string (a dangling `|` would trip on everything)",
  ["", "anything at all", "Implemented the retry path"].every((x) => {
    const mm = matchersFromConfig();
    return !mm.wait.test(x) && !mm.claim.test(x) && !mm.resolve.test(x) && !mm.park.test(x);
  }) && ["", undefined, null].every((x) => {
    const mm = matchersFromConfig({ "gate.tracked.wait": [x] });
    return !mm.wait.test("Implemented the retry path");
  }));

// The gate must actually block on it, and must not escalate it.
const dgap = danglingGaps(trOpen)[0];
check("the gap is agent-closable, so it BLOCKS rather than being reported", agentClosable(dgap) && splitGaps([dgap]).blocking.length === 1);
check("the gap is never parked as human input", classifyPark([dgap]) === null);
const dTracked = decideSettlement(full, { scale: "standard", webTouched: false, tracked: trOpen });
check("a run ending with tracked work dangling does not settle", dTracked.block === true && dTracked.missing.some((m) => /neither resolved nor parked/.test(m)), dTracked.missing.join(" | ").slice(0, 140));
check("and it is steered, not parked", dTracked.park === undefined && typeof dTracked.steer === "number");
const dClear = decideSettlement(full, { scale: "standard", webTouched: false, tracked: trResolved });
check("the same run settles once the work has a disposition", dClear.block === false, dClear.missing.join(" | ").slice(0, 140));
check("the gap names no slash command and no 'ask the PO' (else it would self-cancel)",
  !/\/asf\s|ask the (po|user|human)|needs (your|the po's?) (input|approval|key)/i.test(dgap), dgap.slice(0, 160));

// ─── 5. ASF's own declaration file (P39) ───────────────────────────────────
section("ASF obligations declaration");

const decl = loadDeclarations(REPO);
check("the declaration file exists and parses", decl.ok === true, decl.problems.join(" | "));
check("it declares obligations", decl.obligations.length >= 10, String(decl.obligations.length));
check("every obligation carries an honest enforcement class", decl.obligations.every((o) => ["H", "M", "S"].includes(o.class)));
check("every standing obligation re-opens (nothing stays met forever)", decl.obligations.every((o) => o.recurring === true));
check("H and M obligations name a test file AND an assertion", decl.obligations.filter((o) => o.class !== "S").every((o) => o.trace?.testFile && o.trace?.assertion));

const drift = assertSignalsExist(REPO, decl.obligations);
check("every declared test file exists and contains its named assertion", drift.length === 0, drift.join(" | "));

check(
  "no trigger uses consumer vocabulary",
  decl.obligations.every((o) => o.trigger.every((t) => validateTrigger(t) === null)),
  decl.obligations.flatMap((o) => o.trigger.map((t) => validateTrigger(t)).filter(Boolean)).join(" | "),
);
check("a trigger outside the guard's vocabulary is rejected", validateTrigger("phase:6") !== null);
check("the rules render for /asf rules", /H — hard/.test(renderRules(decl.obligations)));
check("the render answers 'what enforces this'", /enforced by:/.test(renderRules(decl.obligations)));

section("declaration drift is caught in both directions");
const tmpBad = path.join(REPO, "obligations.d", "__drift-check.json");
try {
  fs.copyFileSync(path.join(REPO, "obligations.d", "aia-asf.json"), tmpBad);
  const mutated = JSON.parse(fs.readFileSync(tmpBad, "utf-8"));
  // Built at runtime so the sentinel cannot appear in this file itself — a
  // literal here would make the drift check pass by matching its own test.
  const sentinel = ["no-such-assertion", "zq", "x7"].join("-");
  fs.writeFileSync(tmpBad, JSON.stringify(mutated));
  mutated.obligations[0].trace.assertion = sentinel;
  const driftCheck = assertSignalsExist(REPO, mutated.obligations);
  check("a declaration pointing at an assertion that does not exist fails", driftCheck.length >= 1 && driftCheck.every((d) => /does not appear/.test(d)), driftCheck.join("; "));
} finally {
  fs.rmSync(tmpBad, { force: true });
}

const missingFile = loadDeclarations("/nonexistent-repo");
check("a missing declaration file is a failure, never a compliant empty list", missingFile.ok === false && missingFile.problems.some((p) => p.includes("missing")));

// --- signal assertions are a repo-time check, not a consumer-time one -------
// Found by clean-room verification: `/asf rules` runs against the INSTALLED
// package, which ships no test/. Before the fix every consumer saw one false
// drift error per obligation, which trains people to ignore the report.
{
  const noTest = fs.mkdtempSync(path.join(os.tmpdir(), "asf-notest-"));
  fs.mkdirSync(path.join(noTest, "obligations.d"), { recursive: true });
  fs.copyFileSync(path.join(REPO, "obligations.d", "aia-asf.json"), path.join(noTest, "obligations.d", "aia-asf.json"));
  const installed = assertSignalsExist(noTest, decl.obligations);
  check(
    "an installed package with no test/ reports ONE skipped notice, not one false drift error per obligation",
    installed.length === 1 && /skipped/.test(installed[0]),
    `${installed.length}: ${installed[0]}`,
  );
  check(
    "and it says plainly that drift was NOT checked (never a silent pass)",
    /NOT checked/.test(installed[0] || ""),
  );
  fs.rmSync(noTest, { recursive: true, force: true });

  // Fire fixture: a repo that DOES have test/ must still fail on real drift.
  const withTest = fs.mkdtempSync(path.join(os.tmpdir(), "asf-withtest-"));
  fs.mkdirSync(path.join(withTest, "test"), { recursive: true });
  fs.writeFileSync(path.join(withTest, "test", "test-gates.mjs"), "// nothing here\n");
  const drifted = assertSignalsExist(withTest, decl.obligations);
  check(
    "where test/ exists, a missing named test file is still a hard failure",
    drifted.length >= 1 && drifted.every((d) => /does not exist|does not appear/.test(d)),
    `${drifted.length} problems`,
  );
  fs.rmSync(withTest, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.cond);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) {
  console.log("FAILED: " + failed.map((f) => f.name).join(" | "));
  process.exit(1);
}

/**
 * This suite reports its own failure (process.exit / node:test) rather than returning a
 * verdict, so the runner does not read one. The marker is checked: the harness
 * warns if it is claimed without a failure channel in the file.
 */
export const selfReports = true;
