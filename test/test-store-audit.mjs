/**
 * The store gate's own audit: every metric is wired, live, labelled and registered.
 *
 * RISK → CASE (06g):
 *   R1  a metric is planned but has no runner → it reports nothing, and the report
 *       says "pass 0". Six store metrics did exactly that for a whole session
 *       because the dispatcher passed three arguments to a two-argument runner.
 *   R2  a metric runs but reads nothing → the corpus is empty and every scanner
 *       returns zero. A zero from an empty corpus is indistinguishable from a clean
 *       project, so the fixture must trip every metric.
 *   R3  a rule is emitted that no standard states → the finding cannot be acted on.
 *   R4  a rule is registered but never emitted → the registry has drifted from the
 *       code, and the audit is checking a fiction.
 *   R5  a rule is emitted but no test names it → it can silently stop firing.
 *   R6  a metric renders "?" because nobody wrote a label.
 *   R7  the gate fires on a project that has a store and no defect → the non-trigger
 *       for the whole audit: a clean store project must be silent, or the gate is a
 *       rule that fires on everything and gets waived wholesale.
 *
 * Deterministic: the fixture is written to a scratch dir and removed; no clock,
 * network or ordering.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scratchDir, scratchRemove } from "../lib/scratch.mjs";
import { runHealth } from "../lib/code-health/index.mjs";
import { planMetrics } from "../lib/code-health/detect.mjs";
import { DEFAULT_CONFIG } from "../lib/code-health/config.mjs";
import { RULES, RULE_NAMES, STORE_LEVELS } from "../lib/code-health/rules.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIB = path.join(ROOT, "lib", "code-health");

let pass = 0, fail = 0;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};

/** Every store metric the gate can plan, and the tool it is wired to. */
const STORE_METRICS = [
  "indexCoverage", "planAssertion", "storeFamily", "accessPathShape", "queryDiscipline",
  "entityOwnership", "structureFit", "migrationSafety",
];

/**
 * A project that trips every store metric at once.
 *
 * Each file is here for one metric, and the comment says which — a fixture that
 * trips two metrics for one reason cannot tell you which one stopped working.
 */
const DIRTY = {
  "package.json": `{"name":"audit","dependencies":{"mongodb":"6.0.0","pg":"8.0.0"}}`,
  // indexCoverage: "events" is read and never indexed.
  // accessPathShape: an unbounded read, and a scope field that does not lead the index.
  // queryDiscipline: an N+1 loop, a repeated statement, a SELECT * over many rows.
  // entityOwnership + structureFit: "tickets" is read from three modules with no decision.
  "src/store.js": `const db = require("mongodb");
const scope = (filter) => ({ ...filter, project_id });
async function listTickets() { return db.collection("tickets").find({ status: "open" }).toArray(); }
async function allEvents() { return db.collection("events").find({}).toArray(); }
async function perRow(rows) { for (const r of rows) { await db.collection("events").find({ id: r.id }).toArray(); } }
async function reportList() { return db.query("SELECT * FROM reports ORDER BY created_at DESC"); }
async function twice() { await db.query("SELECT id FROM notes WHERE a = 1"); await db.query("SELECT id FROM notes WHERE a = 1"); }
db.collection("tickets").createIndex({ status: 1, created_at: 1 });
`,
  "src/other.js": `const db = require("mongodb");
db.collection("tickets").find({ a: 1 });
db.collection("events").find({ b: 1 });
`,
  "src/third.js": `const db = require("mongodb");
db.collection("tickets").find({ c: 1 });
`,
  // storeFamily: a store call with no recognisable grammar is undeclared.
  "src/ambiguous.js": `const rows = await pool.execute(sql);\n`,
  // storeFamily (A7): vector data is written and nothing deletes it.
  "src/vectors.js": `const ddl = "CREATE INDEX ON docs USING hnsw (embedding vector_cosine_ops)";
await db.query("INSERT INTO docs (id, embedding) VALUES ($1, $2)");
`,
  // migrationSafety: a migration that cannot be re-run.
  "migrations/001.sql": `CREATE TABLE audit_log (id int);\n`,
  // planAssertion: one collection has a plan assertion, the rest do not.
  "test/plan.test.js": `test("the ticket list uses an index", () => {
  const plan = db.collection("tickets").find({ status: "open" }).explain("executionStats");
  expect(plan.totalDocsExamined).toBeLessThan(10);
});
`,
};

/**
 * A project with a store and no defect: the audit's non-trigger.
 *
 * Every collection is indexed, every collection has a plan assertion, the read is
 * bounded, the index leads with the scope field, the entity has one owner and a
 * recorded structure decision, and there is no migration to be unsafe.
 */
const CLEAN = {
  "package.json": `{"name":"clean","dependencies":{"mongodb":"6.0.0"}}`,
  "src/store.js": `const db = require("mongodb");
// asf-structure: tickets = normalised; pattern: read by project_id, order by created_at
async function listTickets(projectId) {
  return db.collection("tickets").find({ project_id: projectId, status: "open" }).limit(50).toArray();
}
db.collection("tickets").createIndex({ project_id: 1, status: 1, created_at: 1 });
`,
  "test/plan.test.js": `test("the ticket list uses the index", () => {
  const plan = db.collection("tickets").find({ project_id: "p", status: "open" }).explain("executionStats");
  expect(plan.totalDocsExamined).toBeLessThan(10);
});
`,
};

function writeProject(dir, files) {
  for (const [rel, text] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  }
}

/** Every `rule: "x"` literal in the rule modules. */
function emittedRules() {
  const out = new Set();
  for (const f of fs.readdirSync(LIB).filter((x) => x.endsWith(".mjs"))) {
    for (const m of fs.readFileSync(path.join(LIB, f), "utf8").matchAll(/rule:\s*"([a-z-]+)"/g)) out.add(m[1]);
  }
  return out;
}

/** Every rule name any test names, in either quote style. */
function testedRules() {
  const out = new Set();
  for (const f of fs.readdirSync(path.join(ROOT, "test")).filter((x) => x.endsWith(".mjs"))) {
    const text = fs.readFileSync(path.join(ROOT, "test", f), "utf8");
    for (const r of RULE_NAMES) if (text.includes(`"${r}"`) || text.includes(`'${r}'`)) out.add(r);
  }
  return out;
}

/** The number a row reports. The value is formatted for a human, so the count leads. */
function countOf(row) {
  const m = /^-?\d+/.exec(String(row ? row.value : ""));
  return m ? Number(m[0]) : NaN;
}

export async function run() {
  const dir = scratchDir("asf-audit-");
  try {
    writeProject(dir, DIRTY);
    const health = await runHealth(dir, ["standard"]);
    const rows = health.rows;
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));

    console.log("=== 1. every plan has a runner (R1) ===");
    const plans = planMetrics({
      config: DEFAULT_CONFIG, languages: new Set(["javascript", "typescript"]),
      tools: {}, files: ["src/store.ts"], packageDeps: { mongodb: "1" },
    });
    chk("the plan list is the seventeen metrics", plans.length === 17, String(plans.length));
    // The settlement gate reads STORE_LEVELS; the metric registry produces the
    // plans. If the two lists drift, a run can skip a level and still settle.
    const planned = plans.filter((p) => p.level === "model").map((p) => p.key);
    chk("STORE_LEVELS is exactly the planned store metrics", planned.length === STORE_LEVELS.length && STORE_LEVELS.every((k) => planned.includes(k)), `${planned.length} planned, ${STORE_LEVELS.length} required`);
    chk("every plan produced a row", plans.every((p) => byKey[p.key]), plans.filter((p) => !byKey[p.key]).map((p) => p.key).join(","));
    const wired = rows.filter((r) => r.status === "error" && /wired to nothing/.test(r.reason || ""));
    chk("no metric is wired to nothing", wired.length === 0, wired.map((r) => r.key).join(","));

    console.log("=== 2. every store metric is live on a project that trips it (R2) ===");
    for (const key of STORE_METRICS) {
      const row = byKey[key];
      chk(`${key} reports a finding`, row && row.status === "fail" && countOf(row) > 0, row ? `${row.status} ${row.value}` : "missing");
    }
    const silent = rows.filter((r) => r.status === "pass" && STORE_METRICS.includes(r.key));
    chk("no store metric passes on the dirty fixture", silent.length === 0, silent.map((r) => r.key).join(","));

    console.log("=== 3. every finding carries a registered rule (R3, R4) ===");
    const emitted = emittedRules();
    const unregistered = [...emitted].filter((r) => !RULES[r]);
    chk("every emitted rule is registered", unregistered.length === 0, unregistered.join(","));
    const dead = RULE_NAMES.filter((r) => !emitted.has(r));
    chk("every registered rule is emitted", dead.length === 0, dead.join(","));
    const seen = new Set();
    for (const row of rows) for (const d of row.details || []) {
      const m = /^\S+:\d+\s+([a-z-]+) —/.exec(d);
      if (m) seen.add(m[1]);
    }
    chk("the fixture's findings all name a rule", seen.size > 0, [...seen].join(","));

    console.log("=== 4. every rule is stated in a standard (R3) ===");
    const refs = path.join(ROOT, "skills", "aia-asf", "references");
    const standards = { "06j": fs.readFileSync(path.join(refs, "06j-data-model.md"), "utf8"), "06k": fs.readFileSync(path.join(refs, "06k-performance.md"), "utf8") };
    const unstated = RULE_NAMES.filter((r) => {
      const spec = RULES[r];
      return !standards[spec.standard].includes(`**${spec.invariant} —`) && !standards[spec.standard].includes(spec.invariant);
    });
    chk("every rule's invariant is stated", unstated.length === 0, unstated.map((r) => `${r}→${RULES[r].invariant}`).join(","));

    console.log("=== 5. every rule is named by a test (R5) ===");
    const tested = testedRules();
    const untested = RULE_NAMES.filter((r) => !tested.has(r));
    chk("every registered rule is named in a test", untested.length === 0, untested.join(","));

    console.log("=== 6. every metric renders a value, not a shrug (R6) ===");
    const shrug = rows.filter((r) => r.status !== "skipped" && r.status !== "disabled" && String(r.value) === "?");
    chk("no measured metric renders ?", shrug.length === 0, shrug.map((r) => r.key).join(","));
    const reportSrc = fs.readFileSync(path.join(LIB, "report.mjs"), "utf8");
    const unlabelled = STORE_METRICS.filter((k) => !reportSrc.includes(`"${k}"`));
    chk("every store metric has a label", unlabelled.length === 0, unlabelled.join(","));

    console.log("=== 7. the standards' DoD names every level ===");
    const skill = fs.readFileSync(path.join(ROOT, "skills", "aia-asf", "SKILL.md"), "utf8");
    // The levels list specifically, not the whole paragraph: "migration" also
    // appears in the expand-migrate-contract sentence, so a paragraph-wide search
    // passes after the level has been removed from the list.
    const levels = /health`' ([\s\S]{0,300}?) levels pass/.exec(skill);
    chk("the Model DoD has a levels list", !!levels);
    const missing = ["model", "index-coverage", "plan-assertion", "store-family", "access-path", "query", "ownership", "structure", "migration"]
      .filter((l) => !(levels ? levels[1] : "").includes(l));
    chk("the Model DoD names all nine levels", missing.length === 0, missing.join(","));

    console.log("=== 8. a clean store project is silent (R7) ===");
    const cleanDir = scratchDir("asf-audit-clean-");
    try {
      writeProject(cleanDir, CLEAN);
      const clean = await runHealth(cleanDir, ["standard"]);
      const cleanByKey = Object.fromEntries(clean.rows.map((r) => [r.key, r]));
      for (const key of STORE_METRICS) {
        const row = cleanByKey[key];
        chk(`${key} is silent on a clean project`, row && row.status === "pass" && countOf(row) === 0, row ? `${row.status} ${row.value}` : "missing");
      }
      chk("and the gate is healthy", clean.healthy === true, String(clean.healthy));
    } finally {
      scratchRemove(cleanDir);
    }

    console.log(`\n${pass} passed, ${fail} failed`);
    return fail === 0;
  } finally {
    scratchRemove(dir);
  }
}
