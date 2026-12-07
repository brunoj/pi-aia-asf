/**
 * A11–A14 and A4–A6: the discipline rules, each with its non-trigger.
 *
 * RISK → CASE (06g):
 *   R1  N+1 fires on a loop over a fixed list → non-trigger: the list is not a
 *       result set, so it is a batch that has not been written yet.
 *   R2  a repeated query is missed → the same predicate twice is a finding.
 *   R3  an entity touched from two modules is flagged → two is a reader and its
 *       writer; three is the finding.
 *   R4  a migration/seed counts as a caller → it is not.
 *   R5  a structure declaration with an unused field is silent → drift.
 *   R6  a destructive migration with a declared discard is flagged → it is not.
 *   R7  a metric mismatch is missed → cosine index + `<->` is the finding.
 *   R8  a partition query without the key is missed → it is the finding.
 *   R9  a query AFTER a loop is counted as inside it → the body is brace-matched.
 *   R10 array.find() is a store call → the argument decides, not the method name.
 *   R11 subqueries in one constant are "the same query twice" → they are one statement.
 *   R12 two implementations of one interface are a repeated query → two units.
 *   R13 a one-row lookup is a SELECT * finding → the row count decides.
 *   R14 a comment is SQL → only string literals and .sql files are read.
 *   R15 a rule with no waiver gets switched off wholesale → `asf-perf-accept` excuses
 *       one finding and the reason is printed, so the waiver is a decision not a silence.
 *
 * Deterministic: fixtures are strings and Maps; no clock, network or ordering.
 */
import { scanQueryDiscipline, nPlusOneFindings, repeatedQueryFindings, selectStarFindings } from "../lib/code-health/query-discipline.mjs";
import { scanEntityOwnership, entityOwners } from "../lib/code-health/entity-ownership.mjs";
import { scanStructureFit, structureDeclarations, patternFields } from "../lib/code-health/structure-fit.mjs";
import { scanMigrationSafety, isMigration } from "../lib/code-health/migration-safety.mjs";
import { scanVectorAccess } from "../lib/code-health/access-path-vector.mjs";
import { scanPartitionAccess } from "../lib/code-health/access-path-partition.mjs";
import { functionSpans, classSpans, bodyAfter, hasTopLevelOr, oneRow } from "../lib/code-health/query-scope.mjs";
import { runQueryDiscipline } from "../lib/code-health/store-runners.mjs";
import { waiversIn, waivedAt, waiverIndex } from "../lib/code-health/waivers.mjs";
import { evaluateRow } from "../lib/code-health/report.mjs";

let pass = 0, fail = 0;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};
const rules = (findings) => findings.map((f) => f.rule);
const decl = (stores = []) => ({ stores, errors: [], present: true });

export async function run() {
  console.log("=== 1. A11 — N+1 (R1) ===");
  const n1 = `for (const row of rows) { await db.query("SELECT * FROM x WHERE id = $1", [row.id]); }`;
  chk("a query in a loop over a result set is a finding", rules(nPlusOneFindings("a.js", n1)).includes("n-plus-one"));
  const fixed = `for (const id of [1, 2, 3]) { await db.query("SELECT * FROM x WHERE id = $1", [id]); }`;
  chk("a loop over a fixed list is not (R1)", nPlusOneFindings("a.js", fixed).length === 0);
  const forEach = `rows.forEach(async (r) => { await db.query("SELECT 1 FROM x"); });`;
  chk("forEach over a result set is a finding", nPlusOneFindings("a.js", forEach).length > 0);

  console.log("=== 2. A11 — repeated query (R2) ===");
  const twice = `await db.query("SELECT id FROM tickets WHERE a = 1"); await db.query("SELECT id FROM tickets WHERE a = 1");`;
  chk("the same query twice is a finding", rules(repeatedQueryFindings("a.js", twice)).includes("repeated-query"));
  const different = `await db.query("SELECT id FROM tickets WHERE a = 1"); await db.query("SELECT id FROM tickets WHERE a = 2");`;
  chk("different predicates are not", repeatedQueryFindings("a.js", different).length === 0);

  console.log("=== 3. A11 — SELECT * ===");
  const star = selectStarFindings("a.js", `db.query("SELECT * FROM tickets")`);
  chk("SELECT * is a finding", star.length === 1);
  chk("and it carries the rule the report renders", star[0].rule === "select-star");
  chk("SELECT * LIMIT 1 is not", selectStarFindings("a.js", `db.query("SELECT * FROM tickets LIMIT 1")`).length === 0);
  chk("a migration may copy every column", selectStarFindings("migrations/001.sql", "SELECT * FROM tickets").length === 0);

  console.log("=== 3b. A11 — the scope is computed, not approximated (R9-R14) ===");
  const afterLoop = `for (const row of rows) { total += row.n; }\nawait db.query("SELECT 1 FROM x");`;
  chk("a query after the loop is not (R9)", nPlusOneFindings("a.js", afterLoop).length === 0);
  const arrayFind = `batch.results.map((r) => { const t = batch.tickets.find((x) => x.id === r.id); return t; });`;
  chk("array.find is not a store call (R10)", nPlusOneFindings("a.js", arrayFind).length === 0);
  const collectionFind = `for (const r of rows) { await s.find("reports", { title: r.title }); }`;
  chk("s.find(collection, filter) is a store call (R10)", nPlusOneFindings("a.js", collectionFind).length === 1);
  const twoQueries = `for (const r of rows) { await db.query("DELETE FROM a WHERE id = $1"); await db.query("DELETE FROM b WHERE id = $1"); }`;
  chk("one finding per loop, not per query", nPlusOneFindings("a.js", twoQueries).length === 1);

  const subqueries = `const S = \`CASE WHEN EXISTS (SELECT 1 FROM te WHERE te.id = r.id AND te.kind = 'error') THEN 'high'
    WHEN EXISTS (SELECT 1 FROM te WHERE te.id = r.id AND te.kind = 'error') THEN 'high' END\`;`;
  chk("subqueries in one statement are not repeated (R11)", repeatedQueryFindings("a.js", subqueries).length === 0);
  const twoFunctions = `async function a() { await db.query("SELECT id FROM t WHERE x = 1"); }\nasync function b() { await db.query("SELECT id FROM t WHERE x = 1"); }`;
  chk("the same query in two functions is not (R12)", repeatedQueryFindings("a.js", twoFunctions).length === 0);
  const twoClasses = `class A { q = "SELECT id FROM t WHERE x = 1"; }\nclass B { q = "SELECT id FROM t WHERE x = 1"; }`;
  chk("two implementations of one interface are not (R12)", repeatedQueryFindings("a.js", twoClasses).length === 0);
  const twiceOneFn = `async function a() { await db.query("SELECT id FROM t WHERE x = 1"); await db.query("SELECT id FROM t WHERE x = 1"); }`;
  chk("twice in one function is one finding", repeatedQueryFindings("a.js", twiceOneFn).length === 1);
  const prefix = `async function a() { await db.query("SELECT n FROM t WHERE status = 'pending'"); await db.query("SELECT n FROM t WHERE status = 'active'"); }`;
  chk("two predicates that share a prefix are not the same query", repeatedQueryFindings("a.js", prefix).length === 0);

  chk("a lookup by id is not (R13)", selectStarFindings("a.js", `db.prepare('SELECT * FROM plans WHERE id = ?').get(id)`).length === 0);
  chk("a single-row accessor is not (R13)", selectStarFindings("a.js", `db.prepare('SELECT * FROM leases WHERE ticket_id = ?').get(t)`).length === 0);
  chk("a key column is not (R13)", selectStarFindings("a.js", `db.prepare('SELECT * FROM sessions WHERE token_hash = ?').all(t)`).length === 0);
  chk("an OR defeats the key (R13)", selectStarFindings("a.js", `db.prepare('SELECT * FROM plans WHERE id = ? OR status = ?').all(a, b)`).length === 1);
  chk("a parenthesised OR does not (R13)", selectStarFindings("a.js", `db.prepare('SELECT * FROM t WHERE token_hash = ? AND (a IS NULL OR b > ?)').get(a, b)`).length === 0);
  chk("a subquery projection is not", selectStarFindings("a.js", `db.prepare('SELECT id FROM t WHERE EXISTS (SELECT * FROM u WHERE u.id = t.id)').all()`).length === 0);
  chk("a list read is", selectStarFindings("a.js", `db.prepare('SELECT * FROM reports ORDER BY created_at DESC').all()`).length === 1);
  chk("a comment is not SQL (R14)", selectStarFindings("a.js", `// SELECT * FROM tickets\nconst x = 1;`).length === 0);

  console.log("=== 3c. the scope helpers ===");
  chk("a method with a return type is a span", functionSpans(`class A { async m(): Promise<void> { return; } }`).length === 1);
  chk("an if block is not a span", functionSpans(`if (x) { y(); }`).length === 0);
  chk("two classes are two spans", classSpans(`class A { m() {} } class B { m() {} }`).length === 2);
  const loopText = `for (const r of rows) { a(); }`;
  chk("a loop body is brace-matched", bodyAfter(loopText, loopText.indexOf(")") + 1).trim() === "a();");
  const exprText = `rows.forEach(r => this.q(r));`;
  chk("an expression body stops at the semicolon", bodyAfter(exprText, exprText.indexOf("(") + 1).includes("this.q(r)"));
  chk("a top-level OR is a disjunction", hasTopLevelOr("id = $1 OR status = 'x'") === true);
  chk("a parenthesised OR is not", hasTopLevelOr("id = $1 AND (a OR b)") === false);
  chk("oneRow reads LIMIT 1", oneRow("SELECT * FROM t LIMIT 1") === true);
  chk("oneRow reads a key equality", oneRow("SELECT * FROM t WHERE t.id = $1") === true);
  chk("oneRow refuses a non-key equality", oneRow("SELECT * FROM t WHERE status = $1") === false);

  console.log("=== 3d. a waiver is a decision, and it appears in the report (R15) ===");
  const plan = { key: "queryDiscipline", level: "model", threshold: 0, thresholdLabel: "no violation", compare: "violations" };
  const waivedCorpus = new Map([["a.js", `// asf-perf-accept: cold admin report\ndb.query("SELECT * FROM reports ORDER BY created_at DESC");`]]);
  const waivedRun = runQueryDiscipline(plan, ".", { corpus: waivedCorpus });
  chk("a waived finding does not count", waivedRun.value === 0, String(waivedRun.value));
  chk("but it is reported with its reason", waivedRun.waived.length === 1 && /cold admin report/.test(waivedRun.waived[0].reason));
  const bare = new Map([["a.js", `db.query("SELECT * FROM reports ORDER BY created_at DESC");`]]);
  chk("without the waiver it counts", runQueryDiscipline(plan, ".", { corpus: bare }).value === 1);
  const far = new Map([["a.js", `// asf-perf-accept: elsewhere\n\n\n\ndb.query("SELECT * FROM reports ORDER BY created_at DESC");`]]);
  chk("a waiver four lines away does not silence it", runQueryDiscipline(plan, ".", { corpus: far }).value === 1);
  const row = evaluateRow(plan, { value: 0, findings: [], waived: [{ file: "a.js", line: 2, rule: "select-star", reason: "cold admin report" }] });
  chk("the report carries the waiver", Array.isArray(row.waived) && /cold admin report/.test(row.waived[0]));

  // The boundary, because "the line above" is a rule and an off-by-one makes the
  // waiver cover a finding it was never written for.
  const ws = waiversIn("// asf-perf-accept: cold\ncode();\nmore();");
  chk("a waiver is found on its own line", ws.length === 1 && ws[0].line === 1, JSON.stringify(ws));
  chk("it covers the next line", !!waivedAt(ws, 2));
  chk("NEGATIVE: it does not cover the line after that", !waivedAt(ws, 3));
  chk("NEGATIVE: it does not cover the line before it", !waivedAt(ws, 0));
  const pair = waiversIn("// asf-perf-accept: one\na();\n// asf-perf-accept: two\nb();");
  chk("two waivers in one file are both found", pair.length === 2 && pair[0].reason === "one" && pair[1].reason === "two", JSON.stringify(pair));
  const idx = waiverIndex(new Map([["a.js", "// asf-perf-accept: cold"], ["b.js", "code();"]]));
  chk("the index is per file", idx.get("a.js").length === 1 && idx.get("b.js").length === 0);
  chk("NEGATIVE: an unrelated comment is not a waiver", waiversIn("// TODO: cold").length === 0);

  console.log("=== 4. A12 — entity ownership (R3, R4) ===");
  const three = new Map([
    ["a.js", `db.collection("tickets").find({ a: 1 });`],
    ["b.js", `db.collection("tickets").find({ b: 1 });`],
    ["c.js", `db.collection("tickets").find({ c: 1 });`],
  ]);
  chk("three modules is a finding", rules(scanEntityOwnership(three, decl()).findings).includes("entity-ownership"));
  const two = new Map([["a.js", `db.collection("tickets").find({});`], ["b.js", `db.collection("tickets").find({});`]]);
  chk("two modules is not (R3)", scanEntityOwnership(two, decl()).findings.length === 0);
  const withSeed = new Map([...three, ["migrations/001.js", `db.collection("tickets").insert({});`]]);
  chk("a migration is not a caller (R4)", entityOwners(withSeed).get("tickets").length === 3);
  const declaredOwner = decl([{ family: "document", owners: ["tickets"] }]);
  chk("a declared second owner silences it", scanEntityOwnership(three, declaredOwner).findings.length === 0);

  console.log("=== 5. A13 — structure fit (R5) ===");
  const undecided = new Map([["a.js", `db.collection("tickets").find({ project_id: 1 });`]]);
  chk("a read entity with no decision is a finding", rules(scanStructureFit(undecided, decl()).findings).includes("structure-undecided"));
  const decided = new Map([["a.js", `// asf-structure: tickets = normalised; pattern: read by project_id\ndb.collection("tickets").find({ project_id: 1 });`]]);
  chk("a decision whose field is used is silent", scanStructureFit(decided, decl()).findings.length === 0);
  const drifted = new Map([["a.js", `// asf-structure: tickets = normalised; pattern: read by project_id, order by created_at\ndb.collection("tickets").find({ project_id: 1 });`]]);
  chk("a declared field no query uses is drift (R5)", rules(scanStructureFit(drifted, decl()).findings).includes("structure-drift"));
  const appendOnly = new Map([["a.js", `// asf-structure: events = append-only; pattern: scan by time\ndb.collection("events").find({});`]]);
  chk("an append-only shape has no drift question", !rules(scanStructureFit(appendOnly, decl()).findings).includes("structure-drift"));
  chk("pattern fields are extracted", patternFields("read by project_id, order by created_at").join(",") === "project_id,created_at");
  chk("declarations are parsed", structureDeclarations(decided)[0].entity === "tickets");

  console.log("=== 6. A14 — migration safety (R6) ===");
  const drop = new Map([
    ["migrations/002.sql", `ALTER TABLE tickets DROP COLUMN legacy_status;`],
    ["src/store.js", `await db.query("SELECT legacy_status FROM tickets");`],
  ]);
  chk("a drop with a live reader is a finding", rules(scanMigrationSafety(drop).findings).includes("migration-destructive"));
  const discarded = new Map([
    ["migrations/002.sql", `-- asf-migration: discard legacy_status was never populated\nALTER TABLE tickets DROP COLUMN legacy_status;`],
    ["src/store.js", `await db.query("SELECT legacy_status FROM tickets");`],
  ]);
  chk("a declared discard silences it (R6)", !rules(scanMigrationSafety(discarded).findings).includes("migration-destructive"));
  const noGuard = new Map([["migrations/001.sql", `CREATE TABLE tickets (id INT);`]]);
  chk("CREATE TABLE without IF NOT EXISTS is a finding", rules(scanMigrationSafety(noGuard).findings).includes("migration-idempotence"));
  const guarded = new Map([["migrations/001.sql", `CREATE TABLE IF NOT EXISTS tickets (id INT);`]]);
  chk("the guard silences it", !rules(scanMigrationSafety(guarded).findings).includes("migration-idempotence"));
  const notNull = new Map([["migrations/003.sql", `ALTER TABLE tickets ADD COLUMN owner_id INT NOT NULL;`]]);
  chk("NOT NULL with no default is a finding", rules(scanMigrationSafety(notNull).findings).includes("migration-backfill"));
  const backfilled = new Map([["migrations/003.sql", `-- asf-migration: backfill tickets.owner_id from org_members\nALTER TABLE tickets ADD COLUMN owner_id INT NOT NULL;`]]);
  chk("a declared backfill silences it", !rules(scanMigrationSafety(backfilled).findings).includes("migration-backfill"));
  const noRollback = new Map([["migrations/004.sql", `DROP TABLE old_tickets;`]]);
  chk("a destructive change with no rollback is a finding", rules(scanMigrationSafety(noRollback).findings).includes("migration-rollback"));
  chk("a migration is recognised by path", isMigration("migrations/001.sql", "SELECT 1"));
  chk("a plain sql file is not a migration", isMigration("src/query.sql", "SELECT 1") === false);

  console.log("=== 7. A4 — the approximate index (R7) ===");
  const cosineIndex = `CREATE INDEX ON docs USING hnsw (embedding vector_cosine_ops);`;
  const l2Query = `SELECT id FROM docs ORDER BY embedding <-> $1 LIMIT 10;`;
  const mismatch = scanVectorAccess(new Map([["q.sql", cosineIndex + l2Query]]), decl([{ family: "vector", metric: "cosine" }]));
  chk("cosine index + <-> is a finding (R7)", rules(mismatch.findings).includes("vector-metric"));
  const match = scanVectorAccess(new Map([["q.sql", cosineIndex + `SELECT id FROM docs ORDER BY embedding <=> $1 LIMIT 10;`]]), decl([{ family: "vector" }]));
  chk("cosine index + <=> is silent", !rules(match.findings).includes("vector-metric"));
  const dim = scanVectorAccess(new Map([["s.sql", `CREATE TABLE docs (embedding vector(768));`]]), decl([{ family: "vector", dimension: 1536 }]));
  chk("a dimension mismatch is a finding", rules(dim.findings).includes("vector-dimension"));
  const ivf = scanVectorAccess(new Map([["q.sql", `CREATE INDEX ON docs USING ivfflat (embedding vector_l2_ops);`]]), decl([{ family: "vector" }]));
  chk("ivfflat with no probes is a finding", rules(ivf.findings).includes("vector-probes"));
  const probes = scanVectorAccess(new Map([["q.sql", `CREATE INDEX ON docs USING ivfflat (embedding vector_l2_ops); SET ivfflat.probes = 10;`]]), decl([{ family: "vector" }]));
  chk("setting probes silences it", !rules(probes.findings).includes("vector-probes"));

  console.log("=== 8. A5 — filter co-indexing ===");
  const unindexedFilter = `SELECT id FROM docs WHERE tenant_id = $1 ORDER BY embedding <=> $2 LIMIT 10;`;
  const f1 = scanVectorAccess(new Map([["q.sql", cosineIndex + unindexedFilter]]), decl([{ family: "vector" }]));
  chk("an unindexed filter field is a finding", rules(f1.findings).includes("vector-filter-index"));
  const f2 = scanVectorAccess(new Map([["q.sql", cosineIndex + unindexedFilter + `CREATE INDEX ON docs (tenant_id);`]]), decl([{ family: "vector" }]));
  chk("an indexed filter field is silent", !rules(f2.findings).includes("vector-filter-index"));
  const f3 = scanVectorAccess(new Map([["q.sql", cosineIndex + unindexedFilter]]), decl([{ family: "vector", filterFields: ["tenant_id"] }]));
  chk("a declared filter field is silent", !rules(f3.findings).includes("vector-filter-index"));

  console.log("=== 9. A6 — partition bound (R8) ===");
  const filtering = new Map([["q.cql", `SELECT * FROM events WHERE user_id = 1 ALLOW FILTERING;`]]);
  chk("ALLOW FILTERING is a finding", rules(scanPartitionAccess(filtering, decl()).findings).includes("partition-scan"));
  const noKey = new Map([["q.sql", `SELECT * FROM events WHERE kind = 'x';`]]);
  const pk = decl([{ family: "widecolumn", partitionKey: "user_id", hot: ["events"] }]);
  chk("a query without the partition key is a finding (R8)", rules(scanPartitionAccess(noKey, pk).findings).includes("partition-key"));
  const withKey = new Map([["q.sql", `SELECT * FROM events WHERE user_id = 1 AND kind = 'x';`]]);
  chk("a query with the partition key is silent", !rules(scanPartitionAccess(withKey, pk).findings).includes("partition-key"));
  const ts = decl([{ family: "timeseries", timeColumn: "at", hot: ["metrics"] }]);
  const noRange = new Map([["q.sql", `SELECT * FROM metrics WHERE host = 'a';`]]);
  chk("a time-series read with no range is a finding", rules(scanPartitionAccess(noRange, ts).findings).includes("time-range"));
  const withRange = new Map([["q.sql", `SELECT * FROM metrics WHERE at > now() - interval '1 day';`]]);
  chk("a time-series read with a range is silent", !rules(scanPartitionAccess(withRange, ts).findings).includes("time-range"));

  console.log("=== 10. the whole scan is quiet on a clean corpus ===");
  const clean = new Map([["a.js", `db.collection("tickets").find({ project_id: 1 }).limit(10);`]]);
  chk("query discipline is silent", scanQueryDiscipline(clean).findings.length === 0);
  chk("ownership is silent on one module", scanEntityOwnership(clean, decl()).findings.length === 0);

  console.log(`\n${pass} passed, ${fail} failed`);
  return fail === 0;
}
