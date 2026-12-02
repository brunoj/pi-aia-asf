/**
 * Change-based suite selection, and the refusals that make it safe.
 *
 * The gain is real: across the last ten commits the selector picks 2%–69% of the
 * suite (median ~25%), because most changes touch a handful of files. The risk is
 * also real: a suite that silently did not run looks exactly like a suite that
 * passed. So every uncertain case returns the whole suite, and the tests below
 * assert the refusals as hard as they assert the selection.
 *
 * The narrowing can never satisfy the publish floor: a targeted run is recorded as a
 * subset, and `greenFullRun` requires a full run. That is what makes it safe to be
 * aggressive here — the worst case is an iteration run that misses something, not a
 * publish on a green that never happened.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

import { changedFiles, selectSuites, selectionReport } from "../lib/gates/suite-select.mjs";
import { scratchDir } from "./scratch.mjs";

let pass = 0, fail = 0;
export const selfReports = true;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};
const section = (s) => console.log(`\n=== ${s} ===`);

/** A project with two modules and two suites, one per module. */
function project() {
  const root = scratchDir("asf-select-");
  fs.mkdirSync(path.join(root, "lib"), { recursive: true });
  fs.mkdirSync(path.join(root, "test"), { recursive: true });
  fs.writeFileSync(path.join(root, "lib", "auth.mjs"), "export const a = 1;\n");
  fs.writeFileSync(path.join(root, "lib", "tenancy.mjs"), "export const t = 1;\n");
  fs.writeFileSync(path.join(root, "test", "test-auth.mjs"), 'import "../lib/auth.mjs";\n');
  fs.writeFileSync(path.join(root, "test", "test-tenancy.mjs"), 'import "../lib/tenancy.mjs";\n');
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"], { cwd: root });
  return root;
}

const SUITES = ["test-auth.mjs", "test-tenancy.mjs"];

section("1. the selection is the suites that reference the change");

const root = project();
chk("NEGATIVE: a clean tree selects everything", selectSuites([], root, SUITES).full === true);
chk("and a refusal still lists every suite, so a caller that ignores `full` runs them all", selectSuites([], root, SUITES).selected.length === SUITES.length);

fs.writeFileSync(path.join(root, "lib", "auth.mjs"), "export const a = 2;\n");
const authChanged = changedFiles(root);
chk("the changed file is found", authChanged.length === 1 && authChanged[0].endsWith("auth.mjs"), JSON.stringify(authChanged.map((f) => path.basename(f))));

const sel = selectSuites(authChanged, root, SUITES);
chk("only the suite that references it is selected", sel.selected.length === 1 && sel.selected[0] === "test-auth.mjs", JSON.stringify(sel.selected));
chk("and it is not a full run", sel.full === false, sel.why);
chk("the report names the count", /1 of 2 suite\(s\) affected/.test(selectionReport(sel, SUITES)), selectionReport(sel, SUITES));
chk("the report says a targeted run cannot satisfy the publish floor", /cannot satisfy the publish floor/.test(selectionReport(sel, SUITES)));

section("2. the refusals — every uncertain case runs everything");

// A changed file no suite references: narrowing would skip the only test that could
// catch it, and we cannot know there is one.
fs.writeFileSync(path.join(root, "lib", "orphan.mjs"), "export const o = 1;\n");
const withOrphan = selectSuites(changedFiles(root), root, SUITES);
chk("a file no suite references forces the full suite", withOrphan.full === true, withOrphan.why);
chk("and the orphan is named", withOrphan.orphans.some((f) => f.endsWith("orphan.mjs")), JSON.stringify(withOrphan.orphans));
chk("the report says FULL", /^FULL SUITE/.test(selectionReport(withOrphan, SUITES)), selectionReport(withOrphan, SUITES));
fs.unlinkSync(path.join(root, "lib", "orphan.mjs"));

// A file outside the project cannot be reasoned about at all.
const outside = selectSuites([path.join(root, "..", "elsewhere.mjs")], root, SUITES);
chk("a file outside the project forces the full suite", outside.full === true, outside.why);

// A directory mention is not a file mention, and vice versa.
chk("a suite that reads the directory is selected for a file in it", (() => {
  fs.writeFileSync(path.join(root, "test", "test-readdir.mjs"), 'fs.readdirSync("lib");\n');
  const r = selectSuites([path.join(root, "lib", "auth.mjs")], root, [...SUITES, "test-readdir.mjs"]);
  return r.selected.includes("test-readdir.mjs");
})());

section("3. a changed test file selects the suites that read it");

const testChanged = selectSuites([path.join(root, "test", "test-auth.mjs")], root, SUITES);
chk("the suite under test is selected", testChanged.selected.includes("test-auth.mjs"), JSON.stringify(testChanged.selected));

section("4. untracked files count as changes");

fs.writeFileSync(path.join(root, "lib", "new.mjs"), "export const n = 1;\n");
const untracked = changedFiles(root);
chk("an untracked file is a change", untracked.some((f) => f.endsWith("new.mjs")), JSON.stringify(untracked.map((f) => path.basename(f))));
chk("and it forces the full suite (no suite references it)", selectSuites(untracked, root, SUITES).full === true);

section("5. the CLI answers in a form a shell can act on");

// spawnSync, not execFileSync: the answer depends on the repo's working tree, and a
// clean tree legitimately answers FULL. A test that only passes on a dirty tree is a
// test that fails in CI.
const cli = spawnSync("node", [path.join(path.dirname(new URL(import.meta.url).pathname), "select.mjs"), "--json"], {
  cwd: "/home/brunoj/pi-aia-asf",
  encoding: "utf8",
});
chk("the CLI exits 0 whatever the answer", cli.status === 0, `status ${cli.status}`);
const parsed = JSON.parse(cli.stdout);
chk("--json is machine-readable", typeof parsed.full === "boolean" && Array.isArray(parsed.selected));
chk("the CLI selects from the real suite list", parsed.full === true || parsed.selected.length > 0, `${parsed.selected.length} selected`);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
