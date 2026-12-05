/**
 * Plan assertions — the gate for the failure no static check can see.
 *
 * RISK → CASE (06g):
 *   R1  a plan is printed but never asserted, and the gate counts it → "a plan
 *       printed is not a plan asserted"; non-trigger: a real assertion counts.
 *   R2  an assertion sits near an `explain(` but says nothing about the plan →
 *       "an assertion without a plan field is not a plan assertion".
 *   R3  a collection is read and no test asserts its plan → a finding.
 *   R4  a collection is waived as cold → no finding (the escape must work, or
 *       every twelve-row settings table becomes a violation).
 *   R5  a test names the collection and asserts the plan → no finding.
 *   R6  a project with no test files reports that, not a pass → "no test file
 *       found" is an error, because nothing was looked at.
 *   R7  the test-file listing excludes test directories, so the metric would
 *       scan nothing → `includeTests` must actually include them.
 *
 * Deterministic: no clock, no network, no filesystem ordering. Fixtures are
 * strings; the one real directory is created and removed inside the test.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  planAssertionAt, planAssertions, mentions,
  scanPlanAssertions, planAssertionFindings, TEST_FILE_RE,
} from "../lib/code-health/plan-assertion.mjs";
import { listSourceFiles } from "../lib/code-health/files.mjs";

let pass = 0, fail = 0;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};

const REAL = `
  const ex = await coll.find({ status: "pending" }).explain("executionStats");
  const docs = ex.executionStats.totalDocsExamined;
  expect(docs).toBeLessThan(50);
`;
const PRINTED_ONLY = `
  const ex = await coll.find({ status: "pending" }).explain("executionStats");
  console.log(ex.executionStats.totalDocsExamined);
`;
const ASSERT_NO_PLAN = `
  const ex = await coll.find({ status: "pending" }).explain("executionStats");
  expect(ex).toBeTruthy();
`;
const SQL = `
  const plan = await db.query("EXPLAIN SELECT * FROM tickets WHERE project_id = $1");
  assert.match(plan.rows[0]["QUERY PLAN"], /Index Scan/);
`;

export async function run() {
  console.log("=== 1. what counts as a plan assertion ===");
  chk("a real assertion counts", planAssertions(REAL).length === 1);
  chk("and it reports the line", planAssertions(REAL)[0]?.line > 0);
  chk("a printed plan does not count (R1)", planAssertions(PRINTED_ONLY).length === 0);
  chk("an assertion with no plan field does not count (R2)", planAssertions(ASSERT_NO_PLAN).length === 0);
  chk("SQL EXPLAIN + assert + Index Scan counts", planAssertions(SQL).length === 1);
  chk("no plan call at all counts as nothing", planAssertions("expect(1).toBe(1)").length === 0);
  chk("the window is bounded", planAssertionAt(REAL, REAL.indexOf("explain")) === true);

  console.log("=== 2. which collections a test names ===");
  chk("a word match is not a substring match", mentions("agent_work_queue_v2", "agent_work_queue") === false);
  chk("and a real word matches", mentions('coll("agent_work_queue")', "agent_work_queue") === true);

  console.log("=== 3. the scan ===");
  const files = ["test/a.test.ts", "src/store.js", "test/b.spec.js"];
  const texts = {
    "test/a.test.ts": REAL + '\ncoll("agent_work_queue")',
    "test/b.spec.js": PRINTED_ONLY + '\ncoll("audit_log")',
    "src/store.js": REAL,
  };
  const readFile = async (p) => {
    const rel = p.replace("/x/", "");
    if (!(rel in texts)) throw new Error("ENOENT");
    return texts[rel];
  };
  const scan = await scanPlanAssertions({ root: "/x", files, readFile, collections: ["agent_work_queue", "audit_log", "settings"] });
  chk("only test files are scanned", scan.scanned === 2, `scanned=${scan.scanned}`);
  chk("the asserted collection is recorded", scan.asserted.has("agent_work_queue"));
  chk("the printed-only collection is not", !scan.asserted.has("audit_log"));
  chk("the source file is not counted as a test", !scan.files.some((f) => f.file === "src/store.js"));

  console.log("=== 4. findings ===");
  const coverage = {
    collections: [
      { name: "agent_work_queue", sites: [{ file: "src/store.js", line: 10 }] },
      { name: "audit_log", sites: [{ file: "src/store.js", line: 20 }] },
      { name: "settings", sites: [{ file: "src/store.js", line: 30 }] },
    ],
    waived: ["settings"],
  };
  const findings = planAssertionFindings(coverage, scan);
  chk("a collection with an assertion is not a finding (R5)", !findings.some((f) => f.message.includes("agent_work_queue")));
  chk("a collection with no assertion is a finding (R3)", findings.some((f) => f.message.includes("audit_log")));
  chk("a waived collection is not a finding (R4)", !findings.some((f) => f.message.includes('"settings"')));
  chk("exactly one finding", findings.length === 1, `findings=${findings.length}`);
  chk("the finding names the read site", findings[0].message.includes("src/store.js:20"));
  chk("the finding carries a rule, so the report never prints undefined", findings[0].rule === "no-plan-assertion");
  chk("the finding names the waiver", findings[0].message.includes("asf-perf-accept"));
  chk("the finding names the standard", findings[0].message.includes("06j M9"));

  console.log("=== 5. no tests is not a pass (R6) ===");
  const empty = await scanPlanAssertions({ root: "/x", files: ["src/store.js"], readFile, collections: ["agent_work_queue"] });
  chk("no test file means nothing asserted", empty.total === 0 && empty.asserted.size === 0);

  console.log("=== 6. the listing actually includes tests (R7) ===");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asf-plan-"));
  try {
    fs.mkdirSync(path.join(dir, "test"), { recursive: true });
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "test", "a.test.ts"), REAL);
    fs.writeFileSync(path.join(dir, "src", "store.js"), "export const x = 1;");
    const sourceOnly = listSourceFiles(dir, []);
    const withTests = listSourceFiles(dir, [], { includeTests: true });
    chk("the default corpus excludes tests", !sourceOnly.some((f) => f.includes("a.test.ts")));
    chk("includeTests includes them", withTests.some((f) => f.includes("a.test.ts")));
    chk("and still includes source", withTests.some((f) => f.includes("store.js")));
    chk("the default is unchanged for other metrics", sourceOnly.some((f) => f.includes("store.js")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log("=== 7. no test file is an error, not a pass (R6) ===");
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), "asf-plan-bare-"));
  try {
    fs.mkdirSync(path.join(bare, "src"), { recursive: true });
    fs.writeFileSync(path.join(bare, "src", "store.js"), "export const x = 1;");
    const { runPlanAssertion } = await import("../lib/code-health/run.mjs");
    const res = await runPlanAssertion({ key: "planAssertion", args: {} }, bare, {
      coverage: { storeFiles: 1, scanned: 1, waived: [], collections: [{ name: "x", sites: [{ file: "src/store.js", line: 1 }] }] },
    });
    chk("the metric reports an error", typeof res.error === "string" && /no test file/.test(res.error), res.error);
    chk("and does not claim zero findings is a pass", res.value === 1);
    const none = await runPlanAssertion({ key: "planAssertion", args: {} }, bare, {
      coverage: { storeFiles: 1, scanned: 1, waived: [], collections: [] },
    });
    chk("a project that reads nothing is skipped, not failed", typeof none.skipReason === "string" && none.error === undefined, none.skipReason);
  } finally {
    fs.rmSync(bare, { recursive: true, force: true });
  }

  console.log("=== 8. the file test matches what the scan expects ===");
  chk("a .test. file is a test", TEST_FILE_RE.test("test/a.test.ts"));
  chk("a .spec. file is a test", TEST_FILE_RE.test("src/b.spec.js"));
  chk("a test directory is a test", TEST_FILE_RE.test("tests/helpers/seed.ts"));
  chk("a source file is not", TEST_FILE_RE.test("src/store.js") === false);

  console.log(`\n${pass} passed, ${fail} failed`);
  return fail === 0;
}
