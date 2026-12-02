/**
 * Proportional subsets: a subset that covers the change is the right run.
 *
 * The failure this exists for, counted from the traces: `test-subset-without-impact`
 * fired 655 times in one Betamaxx session and was still firing daily at the end of it
 * (115 on 2026-11-25, 105 on 11-26, 93 on 11-27). The gate could not tell a legitimate
 * one-file run — the right thing after a one-file edit — from a shortcut, so every
 * subset was treated as one and the only exit it offered was the full suite.
 *
 * Two defects are covered here, and the second is the one that made the first
 * invisible: the gate carried its own narrower copy of the "is this a subset" rule,
 * which only recognised `.test`/`.spec` filenames. This repo's convention is
 * `test/test-*.mjs`, so its own one-file runs were recorded as subsets and steered
 * as FULL RUNS.
 */
import fs from "node:fs";
import path from "node:path";

import { selectedTests, coversChange } from "../lib/gates/subset-coverage.mjs";
import { isSubsetCommand, trailingStep, deriveSuiteRun, greenFullRun } from "../lib/gates/suite-runs.mjs";
import { mentionsDir, isTestFile, testIndex, __clearTestIndex } from "../lib/gates/test-observable.mjs";
import { blockTestSubset, blockCompoundTestExit } from "../lib/gates/blockers.mjs";
import { scratchDir } from "./scratch.mjs";

let pass = 0, fail = 0;
export const selfReports = true;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};
const section = (s) => console.log(`\n=== ${s} ===`);

/** A project shaped like the trace: two modules, one test that imports one of them. */
function project() {
  const root = scratchDir("asf-subset-");
  fs.mkdirSync(path.join(root, "modules", "auth"), { recursive: true });
  fs.mkdirSync(path.join(root, "modules", "tenancy"), { recursive: true });
  fs.mkdirSync(path.join(root, "test", "l0"), { recursive: true });
  fs.writeFileSync(path.join(root, "modules", "auth", "auth.js"), "export const a = 1;\n");
  fs.writeFileSync(path.join(root, "modules", "tenancy", "tenancy.js"), "export const t = 1;\n");
  fs.writeFileSync(
    path.join(root, "test", "l0", "auth.test.ts"),
    'import { a } from "../../modules/auth/auth.js";\ntest("auth", () => {});\n',
  );
  fs.writeFileSync(
    path.join(root, "test", "l0", "tenancy.test.ts"),
    'import { t } from "../../modules/tenancy/tenancy.js";\ntest("tenancy", () => {});\n',
  );
  __clearTestIndex();
  return root;
}

section("1. the scope rule is one rule, shared with the recorder");

chk("a one-file run is a subset", isSubsetCommand("npx vitest run test/l0/auth.test.ts"));
chk("a bare runner is a full run", !isSubsetCommand("npx vitest run"));
chk("a runner script is a full run", !isSubsetCommand("bash test/run-all.sh"));
chk("pytest with a path is a subset", isSubsetCommand("pytest tests/a.py"));
chk("a name filter is a subset", isSubsetCommand("npx vitest run -t 'auth'"));
chk("this repo's own convention is a subset", isSubsetCommand("node test/harness.mjs . test/test-gates.mjs"));
chk("NEGATIVE: a heredoc body is data, not a subset", !isSubsetCommand("python3 - <<'PY'\nx = \"npx vitest run test/a.test.ts\"\nPY"));

section("2. this repo's test convention is recognised");

chk("test/test-gates.mjs is a test file", isTestFile("test/test-gates.mjs"));
chk("src/a.test.ts is a test file", isTestFile("src/a.test.ts"));
chk("NEGATIVE: src/a.mjs is not", !isTestFile("src/a.mjs"));
chk("NEGATIVE: a doc named test.md is not", !isTestFile("docs/test.md"));

const root = project();
chk("the index finds both conventions", testIndex(root).length === 2, String(testIndex(root).length));

section("3. which tests does the command run?");

const one = selectedTests("npx vitest run test/l0/auth.test.ts", root);
chk("an explicit test file is selected", one.length === 1 && one[0].endsWith("auth.test.ts"), JSON.stringify(one));
const dir = selectedTests("npx vitest run test/l0", root);
chk("a directory expands to its tests", dir.length === 2, JSON.stringify(dir.map((f) => path.basename(f))));
chk("NEGATIVE: a bare runner selects nothing", selectedTests("npx vitest run", root).length === 0);
chk("NEGATIVE: a name filter alone selects nothing resolvable", selectedTests("npx vitest run -t auth", root).length === 0);

section("4. coverage: the trace case");

const authTest = selectedTests("npx vitest run test/l0/auth.test.ts", root);
const covered = coversChange(authTest, [path.join(root, "modules", "auth", "auth.js")], root);
chk("editing auth.js and running its test IS covered", covered.covered === true, covered.why);
chk("nothing is listed as uncovered", covered.uncovered.length === 0);

const notCovered = coversChange(authTest, [path.join(root, "modules", "tenancy", "tenancy.js")], root);
chk("editing tenancy.js and running auth's test is NOT covered", notCovered.covered === false, notCovered.why);
chk("and the uncovered file is named", notCovered.uncovered[0].endsWith("tenancy.js"), JSON.stringify(notCovered.uncovered));

const both = coversChange(dir, [path.join(root, "modules", "auth", "auth.js"), path.join(root, "modules", "tenancy", "tenancy.js")], root);
chk("running the whole test dir covers both", both.covered === true, both.why);

chk("NEGATIVE: an empty selection covers nothing", coversChange([], [path.join(root, "modules", "auth", "auth.js")], root).covered === false);
chk("NEGATIVE: a changed TEST file is covered by running it", coversChange(authTest, [path.join(root, "test", "l0", "auth.test.ts")], root).covered === true);

const ghost = path.join(root, "test", "l0", "ghost.test.ts");
chk("NEGATIVE: an unreadable selected test vouches for nothing", coversChange([ghost], [path.join(root, "modules", "auth", "auth.js")], root).covered === false);

section("5. a directory mention is not a file mention");

chk("a file inside the dir is NOT a directory mention", !mentionsDir('import "../lib/gates/x.mjs"', "lib/gates"));
chk("readdir of the dir IS a directory mention", mentionsDir('fs.readdirSync("lib/gates")', "lib/gates"));
chk("a bare dir token IS a mention", mentionsDir('load("modules")', "modules"));
chk("NEGATIVE: a longer name is not the dir", !mentionsDir("modulesExtra", "modules"));

section("6. the gate: proportional, and fail-closed where it cannot tell");

const gate = (command, touched) => blockTestSubset({ command }, { command, touched, root });

const gCovered = gate("npx vitest run test/l0/auth.test.ts", [path.join(root, "modules", "auth", "auth.js")]);
chk("a covering subset does NOT steer", gCovered.fired === false, gCovered.detail || "");
chk("and it says why", /covers every changed file/.test(gCovered.detail || ""), gCovered.detail || "");

const gUncovered = gate("npx vitest run test/l0/auth.test.ts", [path.join(root, "modules", "tenancy", "tenancy.js")]);
chk("an uncovering subset DOES steer", gUncovered.fired === true);
chk("the steer names the uncovered file", /does NOT cover: tenancy\.js/.test(gUncovered.reason || ""), (gUncovered.reason || "").slice(0, 140));
chk("and still names the exit", /ASF_IMPACT/.test(gUncovered.reason || ""));

chk("NEGATIVE: with no recorded changes it steers (cannot prove coverage)", gate("npx vitest run test/l0/auth.test.ts", []).fired === true);
chk("NEGATIVE: a full run never steers", gate("npx vitest run", [path.join(root, "modules", "auth", "auth.js")]).fired === false);
chk("NEGATIVE: a declared impact area never steers", gate("ASF_IMPACT=auth npx vitest run test/l0/auth.test.ts", [path.join(root, "modules", "tenancy", "tenancy.js")]).fired === false);
chk("NEGATIVE: an unresolvable subset steers", gate("npx vitest run -t auth", [path.join(root, "modules", "auth", "auth.js")]).fired === true);

section("7. the steer is per-command, so two subsets are two steers");

const a = gate("npx vitest run test/l0/auth.test.ts", [path.join(root, "modules", "tenancy", "tenancy.js")]);
const b = gate("npx vitest run test/l0/tenancy.test.ts", [path.join(root, "modules", "auth", "auth.js")]);
chk("two different subsets produce two different reasons", a.reason !== b.reason);
chk("each names its own command", a.reason.includes("auth.test.ts") && b.reason.includes("tenancy.test.ts"));

section("8. the exit code belongs to a later step");

chk("a suite on its own owns its status", trailingStep("bash test/run-all.sh") === null);
chk("a pipe hands the status to the tail", trailingStep("bash test/run-all.sh | grep -c FAIL")?.tail === "grep -c FAIL");
chk("a semicolon chain hands it to the last step", trailingStep("bash test/run-all.sh; echo done")?.operator === ";");
chk("an && chain hands it to the last step", trailingStep("bash test/run-all.sh && echo ok")?.operator === "&&");
chk("NEGATIVE: a heredoc body is data", trailingStep("python3 - <<'PY'\nx = \"bash test/run-all.sh | grep -c FAIL\"\nPY") === null);

const piped = deriveSuiteRun("bash test/run-all.sh | grep -c FAIL", { exitCode: 0 });
chk("the run records where its exit came from", piped.exitFromTrailing?.tail === "grep -c FAIL", JSON.stringify(piped.exitFromTrailing));
const clean = deriveSuiteRun("bash test/run-all.sh", { exitCode: 0 });
chk("a clean run records no trailing step", clean.exitFromTrailing === null);

// The dangerous direction: grep exits 0 exactly when the suite printed FAIL.
chk("a piped exit 0 is NOT a green", greenFullRun([{ ...piped, at: 30 }], 20).ok === false);
chk("and the reason names the tail", /grep -c FAIL/.test(greenFullRun([{ ...piped, at: 30 }], 20).why), greenFullRun([{ ...piped, at: 30 }], 20).why);
chk("NEGATIVE: a clean exit 0 IS a green", greenFullRun([{ ...clean, at: 30 }], 20).ok === true);

const gPiped = blockCompoundTestExit({ command: "bash test/run-all.sh | grep -c FAIL" }, {});
chk("the gate steers on a piped suite", gPiped.fired === true);
chk("the steer explains the inversion", /exits 0 exactly when the suite printed FAIL/.test(gPiped.reason || ""), (gPiped.reason || "").slice(0, 120));
chk("the steer names a working exit", /status=\$\?/.test(gPiped.reason || ""));
chk("NEGATIVE: a clean suite run does not steer", blockCompoundTestExit({ command: "bash test/run-all.sh" }, {}).fired === false);
chk("NEGATIVE: a non-test command does not steer", blockCompoundTestExit({ command: "ls | grep x" }, {}).fired === false);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
