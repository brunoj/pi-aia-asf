/**
 * Proportionality: a change no test can observe must not invalidate a green suite.
 *
 * The failure this exists for is counted from the traces. A Betamaxx session ran
 * the full suite 524 times; on 2026-12-01 it ran it eight times in five hours
 * (four platform runs at ~25 min, four root runs at ~6 min — about two hours of
 * testing). The run card from that afternoon names the cause:
 *
 *   this run has changed: .../auth.js, .../sysadmin-alerts.test.ts,
 *                         .../tenancy.js, .deploy-alerts.sh
 *
 * `.deploy-alerts.sh` is a deploy script. No test reads it. ASF counted it as a
 * source mutation anyway, the suite-freshness gate judged the green run stale,
 * and the only exit it offered was another full suite.
 *
 * The rule under test is proportional, not a list of file types: a mutation
 * invalidates the suite only when a test can observe it. Every "not observable"
 * answer is a claim about the tests, so the tests here check the claim is earned —
 * and that the fallback is always the conservative one.
 */
import fs from "node:fs";
import path from "node:path";

import {
  testObservable,
  testIndex,
  observabilityReport,
  __clearTestIndex,
} from "../lib/gates/test-observable.mjs";
import { checkTests } from "../lib/gates/dod-checks.mjs";
import { scratchDir } from "./scratch.mjs";

let pass = 0, fail = 0;
export const selfReports = true;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};
const section = (s) => console.log(`\n=== ${s} ===`);

/** A project shaped like the one in the trace: source, a test, and a deploy script. */
function project({ tests = true } = {}) {
  const root = scratchDir("asf-observable-");
  fs.mkdirSync(path.join(root, "platform", "modules", "auth"), { recursive: true });
  fs.mkdirSync(path.join(root, "platform", "modules", "tenancy"), { recursive: true });
  fs.mkdirSync(path.join(root, "platform", "test", "l0"), { recursive: true });
  fs.writeFileSync(path.join(root, "platform", "modules", "auth", "auth.js"), "export const a = 1;\n");
  fs.writeFileSync(path.join(root, "platform", "modules", "tenancy", "tenancy.js"), "export const t = 1;\n");
  fs.writeFileSync(path.join(root, ".deploy-alerts.sh"), "#!/bin/sh\nsystemctl restart bmx\n");
  fs.writeFileSync(path.join(root, "package.json"), '{"name":"betamaxx"}\n');
  if (tests) {
    fs.writeFileSync(
      path.join(root, "platform", "test", "l0", "sysadmin-alerts.test.ts"),
      'import { a } from "../../modules/auth/auth.js";\nimport { t } from "../../modules/tenancy/tenancy.js";\ntest("alerts", () => {});\n',
    );
  }
  __clearTestIndex();
  return root;
}

section("1. the trace case: a deploy script no test reads");

const root = project();
const deploy = testObservable(path.join(root, ".deploy-alerts.sh"), root);
chk("the deploy script is NOT observable", deploy.observable === false, deploy.why);
chk("and the reason says why, with the count it checked", /no test file references/.test(deploy.why) && /1 test file/.test(deploy.why), deploy.why);
chk("the report explains the consequence", /last green/.test(observabilityReport(path.join(root, ".deploy-alerts.sh"), deploy)));
chk("and offers the escape hatch", /run the suite anyway/.test(observabilityReport(path.join(root, ".deploy-alerts.sh"), deploy)));

section("2. source the tests import IS observable");

const auth = testObservable(path.join(root, "platform", "modules", "auth", "auth.js"), root);
chk("auth.js is observable", auth.observable === true, auth.why);
chk("the reason names the test that references it", /sysadmin-alerts\.test\.ts/.test(auth.why), auth.why);
chk("tenancy.js is observable too", testObservable(path.join(root, "platform", "modules", "tenancy", "tenancy.js"), root).observable === true);

section("3. everything that must fail closed does");

const testFile = testObservable(path.join(root, "platform", "test", "l0", "sysadmin-alerts.test.ts"), root);
chk("a test file is observable (it changes the suite)", testFile.observable === true, testFile.why);
chk("package.json is observable (every run reads it)", testObservable(path.join(root, "package.json"), root).observable === true);
chk("a file outside the project is observable", testObservable("/etc/passwd", root).observable === true);

const noTests = project({ tests: false });
chk("NEGATIVE: with no test files, NOTHING is ruled out", testObservable(path.join(noTests, ".deploy-alerts.sh"), noTests).observable === true);
chk("and the reason says the project has no tests", /no test files/.test(testObservable(path.join(noTests, ".deploy-alerts.sh"), noTests).why));

section("4. a directory a test reads makes its files observable");

const dirRoot = scratchDir("asf-observable-dir-");
fs.mkdirSync(path.join(dirRoot, "modules"), { recursive: true });
fs.mkdirSync(path.join(dirRoot, "test"), { recursive: true });
fs.writeFileSync(path.join(dirRoot, "modules", "dynamic.js"), "export const d = 1;\n");
// The test never names dynamic.js — it lists the directory and loads what it finds.
fs.writeFileSync(path.join(dirRoot, "test", "loader.test.ts"), 'for (const f of fs.readdirSync("modules")) load(f);\n');
__clearTestIndex();
const dynamic = testObservable(path.join(dirRoot, "modules", "dynamic.js"), dirRoot);
chk("a file loaded by directory listing IS observable", dynamic.observable === true, dynamic.why);

section("5. the gate: a non-observable change does not invalidate a green");

const ledger = (at) => ({ entries: [{ kind: "suite-run", scope: "full", exitCode: 0, command: "npm test", at, root }] });
const greenAt = 1_000_000;
const laterMutation = 2_000_000;

const stale = checkTests({ ledger: ledger(greenAt), root, lastMutationAt: laterMutation });
chk("with only the full clock, the green is stale", stale.state !== "verified", stale.state);

// The observable clock is what a run sets when it opens. A green run started after
// it covers the change even though the full clock has moved past it.
const proportional = checkTests({ ledger: ledger(greenAt), root, lastMutationAt: laterMutation, lastObservableMutationAt: greenAt - 1 });
chk("a green after the last OBSERVABLE mutation covers the change", proportional.state === "verified", proportional.state);

const afterObservable = checkTests({ ledger: ledger(greenAt), root, lastMutationAt: laterMutation, lastObservableMutationAt: laterMutation });
chk("an observable mutation DOES make it stale", afterObservable.state !== "verified", afterObservable.state);

const freshGreen = checkTests({ ledger: ledger(laterMutation + 1), root, lastMutationAt: laterMutation, lastObservableMutationAt: laterMutation });
chk("a green after the observable mutation is accepted", freshGreen.state === "verified", freshGreen.state);

section("6. the fallback is conservative, never a false green");

chk("NEGATIVE: a missing observable clock falls back to the FULL clock (conservative)", checkTests({ ledger: ledger(greenAt), root, lastMutationAt: laterMutation, lastObservableMutationAt: 0 }).state !== "verified");
chk("NEGATIVE: and that fallback can never turn a stale green into a pass", checkTests({ ledger: ledger(greenAt), root, lastMutationAt: laterMutation, lastObservableMutationAt: 0 }).state === "unobserved");
chk("NEGATIVE: and a red suite is still red regardless of the clock", checkTests({ ledger: { entries: [{ kind: "suite-run", scope: "full", exitCode: 1, command: "npm test", at: laterMutation, root }] }, root, lastMutationAt: laterMutation, lastObservableMutationAt: 0 }).state !== "verified");
chk("NEGATIVE: a subset run never counts as the full suite", checkTests({ ledger: { entries: [{ kind: "suite-run", scope: "subset", exitCode: 0, command: "vitest run x.test.ts", at: laterMutation, root }] }, root, lastMutationAt: 0, lastObservableMutationAt: 0 }).state !== "verified");

section("7. the index is per project and does not leak");

const a = project();
const b = scratchDir("asf-observable-b-");
fs.mkdirSync(path.join(b, "test"), { recursive: true });
fs.writeFileSync(path.join(b, "test", "x.test.ts"), "test('x', () => {});\n");
__clearTestIndex();
chk("project A's index has its test", testIndex(a).length === 1, String(testIndex(a).length));
chk("project B's index has its own", testIndex(b).length === 1, String(testIndex(b).length));
chk("and they are different files", testIndex(a)[0].rel !== testIndex(b)[0].rel);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
