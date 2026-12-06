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
 *
 * Deterministic: fixtures are strings and Maps; no clock, network or ordering.
 */
import { scanQueryDiscipline, nPlusOneFindings, repeatedQueryFindings, selectStarFindings } from "../lib/code-health/query-discipline.mjs";
import { scanEntityOwnership, entityOwners } from "../lib/code-health/entity-ownership.mjs";
import { scanStructureFit, structureDeclarations, patternFields } from "../lib/code-health/structure-fit.mjs";
import { scanMigrationSafety, isMigration } from "../lib/code-health/migration-safety.mjs";
import { scanVectorAccess } from "../lib/code-health/access-path-vector.mjs";
import { scanPartitionAccess } from "../lib/code-health/access-path-partition.mjs";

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
  chk("SELECT * is a finding", selectStarFindings("a.js", "SELECT * FROM tickets").length === 1);
  chk("SELECT * LIMIT 1 is not", selectStarFindings("a.js", "SELECT * FROM tickets LIMIT 1").length === 0);
  chk("a migration may copy every column", selectStarFindings("migrations/001.sql", "SELECT * FROM tickets").length === 0);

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
