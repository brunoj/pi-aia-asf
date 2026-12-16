/**
 * Store families are access models; rules are behavioural invariants.
 *
 * RISK → CASE (06g):
 *   R1  the classifier names a family from a driver import → "a driver name is
 *       not the classifier"; non-trigger: real query grammar classifies.
 *   R2  an ambiguous file is guessed at → it must be null, and a store-ish file
 *       with no grammar must be reported undeclared.
 *   R3  A1 fires on a bounded read → non-trigger: LIMIT or a predicate.
 *   R4  A2 accepts an index that omits an equality field → the betamaxx shape.
 *   R5  A2 accepts a range key before a sort key → in-memory sort.
 *   R6  A3 misses the injected scope field → the incident.
 *   R7  a declaration typo is silent → unknown family and unknown field are errors.
 *
 * Deterministic: fixtures are strings; no clock, network or filesystem ordering.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FAMILIES, SIGNALS, classifyFile, classifyProject, scoreFamilies, familyFindings, STORE_HINT_RE,
  derivedCopyFindings,
} from "../lib/code-health/store-family.mjs";
import {
  parseStoreDeclaration, scopeInjectionIn, declarationFindings, DECLARATION_FILE,
} from "../lib/code-health/store-declaration.mjs";
import {
  parseDocFields, docReads, docIndexKeys, sqlReads, sqlIndexKeys,
  keyPrefixCovers, isUnbounded, scopeLeads, braceBody,
} from "../lib/code-health/access-path.mjs";
import { stringLiterals } from "../lib/code-health/index-coverage.mjs";
import { runStoreFamily } from "../lib/code-health/store-runners.mjs";
import {
  docReadsNamed, docIndexesNamed, scanAccessPath,
} from "../lib/code-health/access-path-scan.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIB = path.join(ROOT, "lib", "code-health");

let pass = 0, fail = 0;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};

const MONGO = `
  const rows = await db.collection("agent_work_queue").find({ status: "pending" }).toArray();
  await db.collection("agent_work_queue").createIndex({ status: 1, created_at: 1 });
`;
const SQL = `
  const rows = await pool.query("SELECT id, status FROM tickets WHERE project_id = $1 ORDER BY created_at");
  await pool.query("CREATE INDEX tickets_project ON tickets (project_id, created_at)");
`;
const VECTOR = `
  const hits = await pool.query("SELECT id FROM docs ORDER BY embedding <=> $1 LIMIT 10");
  await pool.query("CREATE INDEX ON docs USING hnsw (embedding vector_cosine_ops)");
`;
const GRAPH = `
  const r = await session.run("MATCH (u:User {id: $id})-[:FOLLOWS]->(f) RETURN f", { id });
`;
const AMBIGUOUS = `const rows = await pool.execute(sql);`;

export async function run() {
  console.log("=== 1. families are access models (R1) ===");
  chk("the family list is the access models", FAMILIES.join(",") === "document,relational,vector,keyvalue,widecolumn,search,graph,timeseries");
  chk("a driver import alone does not classify", classifyFile(`import { MongoClient } from "mongodb";`) === null);
  chk("a collection handle does", classifyFile(MONGO)?.family === "document");
  chk("SQL grammar does", classifyFile(SQL)?.family === "relational");
  chk("a distance operator does", classifyFile(VECTOR)?.family === "vector");
  chk("a Cypher match does", classifyFile(GRAPH)?.family === "graph");
  chk("the evidence is reported, not just the name", (classifyFile(MONGO)?.evidence || []).includes("collection handle"));

  console.log("=== 2. ambiguity is an answer (R2) ===");
  chk("one weak signal is not enough", classifyFile(AMBIGUOUS) === null);
  // A lead of one point is not a decision: two grammars in one file is ambiguity,
  // not a winner. This is the case a margin-free classifier gets wrong.
  const NEAR_TIE = `db.collection("x").find({}); const r = await pool.query("SELECT 1 FROM y");`;
  chk("a one-point lead is still ambiguous", classifyFile(NEAR_TIE) === null);
  const near = scoreFamilies(NEAR_TIE);
  chk("and the scores are close", Math.abs(near.document.score - near.relational.score) < 2);
  chk("a store-ish file with no grammar is undeclared", STORE_HINT_RE.test(AMBIGUOUS));
  const proj = classifyProject(new Map([
    ["a.js", MONGO], ["b.js", SQL], ["c.js", VECTOR], ["d.js", AMBIGUOUS],
  ]));
  chk("a project can have several families", proj.families.length === 3, proj.families.map((f) => f.family).join(","));
  chk("the unclassified file is reported", proj.undeclared.length === 1 && proj.undeclared[0].file === "d.js");
  chk("and the report says what it saw", /no recognisable query grammar/.test(proj.undeclared[0].evidence) && proj.undeclared[0].evidence.includes("pool.execute"));
  const tied = classifyProject(new Map([["t.js", `db.collection("x").find({}); const r = await pool.query("SELECT 1 FROM y");`]]));
  chk("a tie names both families", tied.undeclared.length === 1 && /document/.test(tied.undeclared[0].evidence) && /relational/.test(tied.undeclared[0].evidence));
  chk("the finding names ADR-0013", familyFindings(proj)[0].message.includes("ADR-0013"));

  console.log("=== 3. the declaration (R7) ===");
  const good = parseStoreDeclaration(JSON.stringify({ stores: [
    { name: "primary", family: "document", scopeField: "project_id", hot: ["agent_work_queue"], cold: ["settings"] },
  ] }));
  chk("a valid declaration parses", good.errors.length === 0 && good.stores.length === 1);
  chk("and keeps the scope field", good.stores[0].scopeField === "project_id");
  const badFamily = parseStoreDeclaration(JSON.stringify({ stores: [{ family: "mongodb" }] }));
  chk("a product name is not a family", badFamily.errors.length === 1 && /must be one of/.test(badFamily.errors[0]));
  const typo = parseStoreDeclaration(JSON.stringify({ stores: [{ family: "document", scopeFeild: "x" }] }));
  chk("a typo is an error, not silence", typo.errors.some((e) => /unknown field "scopeFeild"/.test(e)));
  const notJson = parseStoreDeclaration("{ nope");
  chk("invalid JSON is an error", notJson.errors.length === 1);
  chk("a missing declaration is not an error", parseStoreDeclaration("{}").stores.length === 0);

  console.log("=== 4. scope injection is detected (R6) ===");
  chk("spread + literal field", scopeInjectionIn("const q = { ...filter, project_id };") === "project_id");
  chk("Object.assign", scopeInjectionIn("Object.assign(where, { tenant_id: ctx.tenant });") === "tenant_id");
  chk("no injection", scopeInjectionIn("const q = { ...filter };") === null);

  console.log("=== 5. the parsers ===");
  chk("doc fields: equality", parseDocFields(`a: 1, b: "x"`).every((f) => f.kind === "eq"));
  chk("doc fields: range", parseDocFields(`a: { $gt: 1 }`)[0].kind === "range");
  chk("doc fields: $ne is a range", parseDocFields(`a: { $ne: 1 }`)[0].kind === "range");
  chk("doc fields: $in is equality", parseDocFields(`a: { $in: [1,2] }`)[0].kind === "eq");
  chk("nested braces do not split a field", parseDocFields(`a: { b: 1, c: 2 }, d: 3`).length === 2);
  chk("doc reads carry the predicate", docReads(MONGO)[0].fields[0].name === "status");
  chk("doc index keys keep order", docIndexKeys(MONGO)[0].keys.join(",") === "status,created_at");
  chk("sql reads carry the table", sqlReads(SQL)[0].table === "tickets");
  chk("sql reads carry the predicate", sqlReads(SQL)[0].fields[0].name === "project_id");
  chk("sql reads carry ORDER BY", sqlReads(SQL)[0].sort[0] === "created_at");
  chk("sql index columns keep order", sqlIndexKeys(SQL)[0].keys.join(",") === "project_id,created_at");

  console.log("=== 6. A2 — the key prefix (R4, R5) ===");
  chk("equality covered by the leading key", keyPrefixCovers(["a", "b"], { fields: [{ name: "a", kind: "eq" }], sort: [] }));
  chk("an index that omits the equality field does not cover (R4)",
    keyPrefixCovers(["b"], { fields: [{ name: "a", kind: "eq" }], sort: [] }) === false);
  chk("equality keys may be in any order among themselves",
    keyPrefixCovers(["b", "a"], { fields: [{ name: "a", kind: "eq" }, { name: "b", kind: "eq" }], sort: [] }));
  chk("sort after equality is served", keyPrefixCovers(["a", "b"], { fields: [{ name: "a", kind: "eq" }], sort: ["b"] }));
  chk("range before sort is not ESR (R5)",
    keyPrefixCovers(["a", "r", "s"], { fields: [{ name: "a", kind: "eq" }, { name: "r", kind: "range" }], sort: ["s"] }) === false);
  chk("sort before range is ESR",
    keyPrefixCovers(["a", "s", "r"], { fields: [{ name: "a", kind: "eq" }, { name: "r", kind: "range" }], sort: ["s"] }));

  console.log("=== 7. A1 — bounded reads (R3) ===");
  chk("find({}) is unbounded", isUnbounded({ fields: [] }));
  chk("find({a:1}) is bounded", isUnbounded({ fields: [{ name: "a", kind: "eq" }] }) === false);
  chk("SQL without WHERE and LIMIT is unbounded", isUnbounded({ table: "t", hasWhere: false, hasLimit: false }));
  chk("SQL with LIMIT is bounded", isUnbounded({ table: "t", hasWhere: false, hasLimit: true }) === false);

  console.log("=== 8. A3 — the scope field leads (R6) ===");
  chk("scope first", scopeLeads(["project_id", "status"], "project_id"));
  chk("scope second does not lead", scopeLeads(["status", "project_id"], "project_id") === false);

  console.log("=== 9. the scan produces findings ===");
  const corpus = new Map([
    ["store.js", `
      const scope = (filter) => ({ ...filter, project_id });
      const q = db.collection("agent_work_queue");
      await q.find({ status: "pending" }).toArray();
      await q.createIndex({ status: 1, created_at: 1 });
    `],
    ["other.js", `
      await db.collection("settings").find({});
      await db.collection("settings").createIndex({ key: 1 });
    `],
  ]);
  const decl = { stores: [{ family: "document", scopeField: "project_id", hot: [], cold: [] }], errors: [], present: true };
  const scan = scanAccessPath({ corpus, declaration: decl });
  const rules = scan.findings.map((f) => f.rule);
  chk("the scope field is a finding", rules.includes("scope-not-leading"));
  chk("the unbounded read is a finding", rules.includes("unbounded-read"));
  chk("the scope finding names the field", scan.findings.find((f) => f.rule === "scope-not-leading").message.includes("project_id"));
  chk("the scope finding names the index", scan.findings.find((f) => f.rule === "scope-not-leading").message.includes("status, created_at"));
  chk("the scope finding names A3", scan.findings.find((f) => f.rule === "scope-not-leading").message.includes("A3"));

  console.log("=== 10. non-triggers: the correct shapes stay silent ===");
  const clean = new Map([
    ["store.js", `
      const scope = (filter) => ({ ...filter, project_id });
      const q = db.collection("agent_work_queue");
      await q.find({ status: "pending" }).toArray();
      await q.createIndex({ project_id: 1, status: 1, created_at: 1 });
    `],
  ]);
  const cleanScan = scanAccessPath({ corpus: clean, declaration: decl });
  chk("a scope-first index is silent", cleanScan.findings.length === 0, cleanScan.findings.map((f) => f.rule).join(","));

  const cold = new Map([["s.js", `await db.collection("settings").find({}); await db.collection("settings").createIndex({ key: 1 });`]]);
  const coldDecl = { stores: [{ family: "document", scopeField: null, hot: [], cold: ["settings"] }], errors: [], present: true };
  chk("a declared cold entity is silent", scanAccessPath({ corpus: cold, declaration: coldDecl }).findings.length === 0);

  console.log("=== 11. a declaration that contradicts behaviour is reported ===");
  const contradiction = declarationFindings(
    { stores: [{ family: "document" }], errors: [], present: true },
    { families: [{ family: "vector", files: ["v.js"], evidence: ["distance operator"] }], undeclared: [] },
  );
  chk("the contradiction is a finding", contradiction.length === 1 && contradiction[0].rule === "store-declaration");
  chk("and it names both sides", /vector/.test(contradiction[0].message) && /does not declare/.test(contradiction[0].message));

  // Risk: the remedy text promised "declare it in .asf/store.json" and the code could
  // not honour it — `classifyProject` takes the corpus only and `familyFindings` read
  // `result.undeclared` and nothing else. A finding whose documented remedy is a no-op is
  // a finding nobody can close, and the reader concludes the agent is not trying.
  console.log("=== 11b. a declaration closes the finding it promised to close ===");
  const AMBIG_FILE = new Map([["a.js", 'db.query("SELECT * FROM t WHERE x = 1"); cache.set(k, v);']]);
  const none = runStoreFamily({}, ".", { corpus: AMBIG_FILE, declaration: { stores: [], errors: [] } });
  chk("TRIGGER: an undeclared store is a finding", none.findings.filter((f) => f.rule === "undeclared-store").length === 1);
  const declared = parseStoreDeclaration(JSON.stringify({ stores: [{ name: "t", family: "document", files: ["a.js"] }] }));
  const closed = runStoreFamily({}, ".", { corpus: AMBIG_FILE, declaration: declared });
  chk("and declaring the file closes it", closed.findings.filter((f) => f.rule === "undeclared-store").length === 0, `errors=${declared.errors.join(",")}`);
  chk("the remedy names the field that actually closes it", /files: \["a\.js"\]/.test(none.findings[0].message), none.findings[0].message.slice(0, 90));
  const otherFile = parseStoreDeclaration(JSON.stringify({ stores: [{ name: "t", family: "document", files: ["b.js"] }] }));
  const stillOpen = runStoreFamily({}, ".", { corpus: AMBIG_FILE, declaration: otherFile });
  chk("NON-TRIGGER: declaring a DIFFERENT file closes nothing", stillOpen.findings.filter((f) => f.rule === "undeclared-store").length === 1);
  const globbed = parseStoreDeclaration(JSON.stringify({ stores: [{ name: "t", family: "document", files: ["*.js"] }] }));
  chk("a glob is honoured", runStoreFamily({}, ".", { corpus: AMBIG_FILE, declaration: globbed }).findings.filter((f) => f.rule === "undeclared-store").length === 0);

  // Risk: entity-ownership reads `s.owners`, but KNOWN_FIELDS did not list it and the
  // parse built a fresh object without it — so the documented remedy was rejected as a
  // typo AND dropped. The error said "typo" about the thing the finding asked for.
  console.log("=== 11c. the parser accepts every field a rule reads ===");
  const withOwners = parseStoreDeclaration(JSON.stringify({ stores: [{ name: "x", family: "document", owners: ["reports"] }] }));
  chk("TRIGGER: owners is accepted", withOwners.errors.length === 0, withOwners.errors.join(","));
  chk("and carried through the parse", JSON.stringify(withOwners.stores[0].owners) === '["reports"]');
  chk("NON-TRIGGER: a real typo is still rejected", parseStoreDeclaration(JSON.stringify({ stores: [{ name: "x", family: "document", ownerrs: [] }] })).errors.length === 1);
  chk("NON-TRIGGER: a non-array owners is not silently accepted as a list", JSON.stringify(parseStoreDeclaration(JSON.stringify({ stores: [{ name: "x", family: "document", owners: "reports" }] })).stores[0].owners) === "[]");

  // Risk: stringLiterals did not skip regex literals, so `/^```/` put three backticks
  // into the walk and every quote after it was paired wrong. The "literal" that came out
  // was 2,020 characters of real code and comments, and sqlReads found `FROM both` in the
  // prose — a table named "both" that does not exist. A desynchronised scanner does not
  // produce one wrong answer; it produces garbage for the rest of the file.
  console.log("=== 11d. a regex literal does not desynchronise the literal scan ===");
  const REGEXY = 'if (/^```/.test(l)) { kinds.push(x); }\nconst q = "SELECT * FROM tickets WHERE id = 1";\n// Read from BOTH ends of the link\n';
  const lits = stringLiterals(REGEXY);
  chk("TRIGGER: the real literal after the regex is found", lits.some((l) => l.text.includes("FROM tickets")), JSON.stringify(lits.map((l) => l.text.slice(0, 20))));
  chk("and no literal contains a comment", !lits.some((l) => l.text.includes("BOTH")), "the prose stays out of the scan");
  chk("NON-TRIGGER: a division is not eaten as a regex", stringLiterals("const r = a / b; const s = \"kept\";").some((l) => l.text === "kept"));
  chk("NON-TRIGGER: a regex after return is skipped", !stringLiterals("return /['\"]/g;").some((l) => l.text.includes("'")));
  chk("NON-TRIGGER: a slash inside a character class does not close the regex", stringLiterals("const re = /[/]/; const s = \"after\";").some((l) => l.text === "after"));

  console.log("=== 12. named entities ===");
  chk("a doc read is tied to its collection", docReadsNamed(MONGO)[0].collection === "agent_work_queue");
  chk("a doc index is tied to its collection", docIndexesNamed(MONGO)[0].entity === "agent_work_queue");
  chk("braceBody finds the matching close", braceBody("{ a: { b: 1 } }", 0).trim() === "a: { b: 1 }");

  console.log("=== 12b. A7 — a derived copy has a deletion path ===");
  const VECTOR_WRITE = `const ddl = "CREATE INDEX ON docs USING hnsw (embedding vector_cosine_ops)";\nawait db.query("INSERT INTO docs (id, embedding) VALUES ($1, $2)");`;
  const derived = new Map([["v.js", VECTOR_WRITE]]);
  const derivedProj = classifyProject(derived);
  chk("a derived store is classified as vector", derivedProj.families.some((f) => f.family === "vector"));
  const orphans = derivedCopyFindings(derived, derivedProj);
  chk("a derived store with no deletion path is a finding", orphans.length === 1 && orphans[0].rule === "derived-copy");
  chk("and it names the family", /vector/.test(orphans[0].message));
  // The deletion must not add SQL grammar: `DELETE FROM` is a relational signal and
  // would make the file ambiguous, so the fixture would pass because nothing was
  // classified — a green that proves nothing.
  const withDelete = new Map([["v.js", VECTOR_WRITE + `\nawait docs.delete(id);`]]);
  const withDeleteProj = classifyProject(withDelete);
  chk("the deletion fixture is still classified as vector", withDeleteProj.families.some((f) => f.family === "vector"));
  chk("a deletion path silences it", derivedCopyFindings(withDelete, withDeleteProj).length === 0);
  chk("appendOnly declares the copy is the record", derivedCopyFindings(derived, derivedProj, { stores: [{ family: "vector", appendOnly: true }] }).length === 0);
  const authored = new Map([["a.js", `db.collection("tickets").find({ a: 1 });`]]);
  chk("an authored store is not a derived copy", derivedCopyFindings(authored, classifyProject(authored)).length === 0);

  console.log("=== 12c. the rule names the report renders ===");
  const undeclaredProj = classifyProject(new Map([["d.js", AMBIGUOUS]]));
  chk("undeclared-store carries its rule", familyFindings(undeclaredProj)[0].rule === "undeclared-store");
  const keyPrefix = scanAccessPath({
    corpus: new Map([["k.js", `db.collection("t").find({ b: 1 });\ndb.collection("t").createIndex({ a: 1 });`]]),
    declaration: { stores: [] },
  });
  chk("key-prefix carries its rule", keyPrefix.findings.some((f) => f.rule === "key-prefix"));

  console.log("=== 13. the rules are behavioural, and the standards say so ===");
  // A rule source may EXPLAIN a product in a comment; it may not branch on one.
  const stripComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/.*$/gm, "");
  const PRODUCTS = /mongo|postgres|pgvector|qdrant|dynamo|elastic|neo4j|redis|cassandra|mysql|sqlite|milvus|pinecone|weaviate|opensearch|firestore|prisma|sequelize|typeorm|drizzle|knex/i;
  const RULE_SOURCES = [
    "store-family.mjs", "store-declaration.mjs", "access-path.mjs", "access-path-scan.mjs",
    "access-path-vector.mjs", "access-path-partition.mjs", "query-discipline.mjs",
    "entity-ownership.mjs", "structure-fit.mjs", "migration-safety.mjs",
  ];
  const named = RULE_SOURCES.filter((f) => PRODUCTS.test(stripComments(fs.readFileSync(path.join(LIB, f), "utf8"))));
  chk("no rule source names a product in its code", named.length === 0);
  const families = fs.readFileSync(path.join(LIB, "store-family.mjs"), "utf8");
  chk("the eight families are access models", ["document", "relational", "vector", "keyvalue", "widecolumn", "search", "graph", "timeseries"].every((f) => families.includes(f)));

  const refs = path.join(ROOT, "skills", "aia-asf", "references");
  const j = fs.readFileSync(path.join(refs, "06j-data-model.md"), "utf8");
  const k = fs.readFileSync(path.join(refs, "06k-performance.md"), "utf8");
  chk("06j has an access-models section", /## 8\. Access models/.test(j));
  chk("06j has a structures-and-evolution section", /## 9\. Structures and evolution/.test(j));
  chk("06j states A7 (derived copies have an owner)", /A7 — every derived copy has an owner/.test(j));
  chk("06j states A12 (one module owns access)", /A12 — one module owns/.test(j));
  chk("06j states A13 (structure matches the access pattern)", /A13 — the structure matches the access pattern/.test(j));
  chk("06j states A14 (expand, migrate, contract)", /A14 — a migration is expand, migrate, contract/.test(j));
  chk("06k has an access-path-invariants section", /## 11\. Access-path invariants/.test(k));
  chk("06k has a query-discipline section", /## 12\. Query discipline/.test(k));
  chk("06k states A1 (bounded reads)", /A1 — every read is bounded/.test(k));
  chk("06k states A3 (the injected field leads the index)", /A3 — the field the store injects/.test(k));
  chk("06k states A11 (once per unit of work)", /A11 — a query is issued once/.test(k));
  chk("every invariant names a non-trigger", (k.match(/Non-trigger/g) || []).length >= 5);

  const adr = (n) => fs.readFileSync(path.join(ROOT, ".asf", "decisions", n), "utf8");
  chk("ADR-0013 exists and is accepted", /status: accepted/.test(adr("0013-a-store-is-classified-by-how-it-is-accessed-never-by-its-p.md")));
  chk("ADR-0014 exists and is accepted", /status: accepted/.test(adr("0014-a-structure-is-a-decision-with-an-access-pattern-and-a-migrat.md")));

  console.log(`\n${pass} passed, ${fail} failed`);
  return fail === 0;
}
