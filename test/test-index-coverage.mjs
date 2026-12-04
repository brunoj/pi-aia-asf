/**
 * Index coverage: a collection the code reads must have an index.
 *
 * The risk this derives from is a real one, twice over: a project added indexes
 * ticket by ticket after four "the database is slow again" incidents, and then
 * wrote its own collection-level coverage test — after the damage. The model
 * level cannot catch it: it asks who owns a row when the parent dies, and a store
 * with perfect ownership declarations and no index still saturates a CPU.
 *
 * Non-triggers are as important as triggers here, because a gate that fires on
 * every by-id read teaches an agent to ignore it: `_id` carries an implicit
 * index, an insert-only collection needs none, and a collection named by a
 * variable is invisible rather than guilty.
 *
 * Deterministic: no clock, no network, no filesystem — the scan takes an injected
 * `readFile` and a file list.
 */
import {
  scanIndexCoverage,
  indexCoverageFindings,
  collectionsQueried,
  indexDeclarations,
  filterIsIdOnly,
  readCallAt,
} from "../lib/code-health/index-coverage.mjs";
import { storeTouched, storeSignalIn, isStorePath } from "../lib/gates/store.mjs";
import { planMetrics, hasStoreDependency } from "../lib/code-health/detect.mjs";
import { DEFAULT_CONFIG } from "../lib/code-health/config.mjs";

let pass = 0, fail = 0;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};

/** A project in memory: file list + an injected reader. */
function fixture(files) {
  const map = new Map(Object.entries(files));
  return {
    files: [...map.keys()],
    readFile: async (p) => {
      const rel = String(p).replace(/^\/p\//, "");
      if (!map.has(rel)) throw new Error(`ENOENT ${rel}`);
      return map.get(rel);
    },
  };
}

async function scan(files, opts = {}) {
  const f = fixture(files);
  return scanIndexCoverage({ root: "/p", files: f.files, readFile: f.readFile, ...opts });
}

export async function run() {
  console.log("=== 1. a read collection needs an index ===");
  const covered = await scan({
    "src/db.js": 'db.collection("tokens").createIndex({ token_hash: 1 });\ndb.collection("tokens").find({ token_hash: h });',
  });
  chk("a collection read with createIndex is covered", covered.unindexed.length === 0, JSON.stringify(covered.unindexed.map((c) => c.name)));

  const bare = await scan({ "src/db.js": 'db.collection("tokens").find({ token_hash: h });' });
  chk("a collection read with no index is reported", bare.unindexed.length === 1 && bare.unindexed[0].name === "tokens");
  const finding = indexCoverageFindings(bare)[0];
  chk("the finding names the collection", finding.message.includes('"tokens"'));
  chk("the finding names the file and line", finding.message.includes("src/db.js:1"));
  chk("the finding names the waiver", finding.message.includes("asf-perf-accept"));
  chk("the finding asks for ESR order", finding.message.includes("ESR"));

  const elsewhere = await scan({
    "src/read.js": 'db.collection("tokens").find({ token_hash: h });',
    "src/indexes.js": 'db.collection("tokens").createIndex({ token_hash: 1 });',
  });
  chk("an index declared in another file covers the read", elsewhere.unindexed.length === 0);

  console.log("=== 2. non-triggers: a gate that fires on everything is ignored ===");
  const byId = await scan({ "src/db.js": 'db.collection("tickets").findOne({ _id: id });' });
  chk("NEGATIVE: an _id-only read needs no extra index", byId.unindexed.length === 0);
  const byIdAndStatus = await scan({ "src/db.js": 'db.collection("tickets").findOne({ _id: id, status: "open" });' });
  chk("an _id read that also filters another field IS reported", byIdAndStatus.unindexed.length === 1);
  const insertOnly = await scan({ "src/db.js": 'db.collection("audit").insertOne({ at: Date.now() });' });
  chk("NEGATIVE: an insert-only collection needs no index", insertOnly.unindexed.length === 0);
  const variable = await scan({ "src/db.js": "db.collection(name).find({ a: 1 });" });
  chk("NEGATIVE: a collection named by a variable is invisible, not guilty", variable.collections.length === 0);
  const ui = await scan({ "src/components/Button.tsx": "export const Button = () => <button />;" });
  chk("NEGATIVE: a file with no store call has nothing to report", ui.unindexed.length === 0 && ui.storeFiles === 0);

  console.log("=== 3. the registry shape projects use for hot-path indexes ===");
  const registry = await scan({
    "src/mongodb.js": [
      "const HOT_PATH_INDEXES = {",
      "  tokens: [",
      '    { name: "tokens_hash", key: { token_hash: 1 } },',
      "  ],",
      "};",
      'db.collection("tokens").find({ token_hash: h });',
    ].join("\n"),
  });
  chk("a registry entry with a key covers the collection", registry.unindexed.length === 0, JSON.stringify(registry.unindexed.map((c) => c.name)));

  console.log("=== 4. SQL ===");
  const sqlCovered = await scan({
    "src/q.ts": 'const q = "SELECT id FROM users WHERE email = ?";\nconst i = "CREATE INDEX users_email ON users (email)";',
  });
  chk("a SQL read with CREATE INDEX is covered", sqlCovered.unindexed.length === 0);
  const sqlBare = await scan({ "src/q.ts": 'const q = "SELECT id FROM users WHERE email = ?";' });
  chk("a SQL read with no index is reported", sqlBare.unindexed.length === 1 && sqlBare.unindexed[0].name === "users");
  const sqlUpdate = await scan({ "src/q.ts": 'const q = "UPDATE tickets SET status = ? WHERE id = ?";' });
  chk("a SQL UPDATE is a read (it scans)", sqlUpdate.unindexed.length === 1 && sqlUpdate.unindexed[0].name === "tickets");

  console.log("=== 5. the waiver is a declaration, not a silence ===");
  const waived = await scan({
    "src/db.js": '// asf-perf-accept: the settings collection holds 12 rows and never grows\ndb.collection("settings").find({});',
  });
  chk("a waived collection is not reported", waived.unindexed.length === 0);
  chk("the waiver reason is recorded", waived.waived.includes("settings") && waived.collections[0].waived.includes("12 rows"));

  console.log("=== 6. the scan says how much it read ===");
  const truncated = await scan({ "a.js": 'db.collection("x").find({});', "b.js": 'db.collection("y").find({});' }, { limit: 1 });
  chk("a capped scan reports truncation", truncated.truncated === true && truncated.total === 2 && truncated.scanned === 1);
  const counted = await scan({ "a.js": 'db.collection("x").find({});', "b.js": "const x = 1;" });
  chk("storeFiles counts the files that talk to a store", counted.storeFiles === 1, String(counted.storeFiles));

  console.log("=== 7. parsing helpers ===");
  chk("findOne is matched as findOne, not find", readCallAt(".collection(\"x\").findOne({ _id: 1 })", 0).method === "findOne");
  chk("_id alone is id-only", filterIsIdOnly("{ _id: id }") === true);
  chk("_id plus a field is not id-only", filterIsIdOnly("{ _id: id, status: 1 }") === false);
  chk("a non-_id filter is not id-only", filterIsIdOnly("{ status: 1 }") === false);
  chk("collectionsQueried finds the read", collectionsQueried('db.collection("a").find({})').length === 1);
  chk("indexDeclarations finds createIndex", indexDeclarations('db.collection("a").createIndex({ b: 1 })').has("a"));

  console.log("=== 8. did this run touch a store? ===");
  chk("a store-shaped path is a store", isStorePath("platform/modules/mongodb/mongodb.js") === true);
  chk("a store module is a store", isStorePath("platform/modules/tickets/store.js") === true);
  chk("a schema is a store", isStorePath("src/db/schema.sql") === true);
  chk("NEGATIVE: 'restore' is not a store", isStorePath("src/restore.ts") === false);
  chk("NEGATIVE: 'feedback' is not a db", isStorePath("src/feedback.ts") === false);
  chk("NEGATIVE: a UI component is not a store", isStorePath("src/components/Button.tsx") === false);

  const byPath = await storeTouched(["platform/modules/mongodb/mongodb.js"], { root: "/p" });
  chk("a store path is touched without reading the file", byPath.touched === true && byPath.evidence[0].signal === "store path");
  const byDriver = await storeTouched(["src/anything.ts"], {
    root: "/p",
    readFile: async () => 'import { MongoClient } from "mongodb";',
  });
  chk("a driver import makes a plain file a store", byDriver.touched === true && byDriver.evidence[0].signal === "driver import");
  const byCall = await storeTouched(["src/anything.ts"], {
    root: "/p",
    readFile: async () => 'const rows = await db.collection("tickets").find({});',
  });
  chk("a store call makes a plain file a store", byCall.touched === true && byCall.evidence[0].signal === "store call");
  const plain = await storeTouched(["src/components/Button.tsx"], {
    root: "/p",
    readFile: async () => "export const Button = () => <button />;",
  });
  chk("NEGATIVE: a UI file is not a store run", plain.touched === false && plain.evidence.length === 0);
  const missing = await storeTouched(["src/gone.ts"], { root: "/p", readFile: async () => { throw new Error("ENOENT"); } });
  chk("NEGATIVE: an unreadable file is not a store", missing.touched === false);
  chk("storeSignalIn names the driver", storeSignalIn('require("mongoose")') === "driver import");
  chk("storeSignalIn names the call", storeSignalIn('db.collection("x").find({})') === "store call");
  chk("storeSignalIn is silent on a plain file", storeSignalIn("const x = 1;") === null);

  console.log("=== 9. a store driver in package.json makes the levels apply ===");
  chk("mongodb in dependencies is a store", hasStoreDependency({ mongodb: "^6" }) === true);
  chk("a dev dependency counts too", hasStoreDependency({ "better-sqlite3": "^9" }) === true);
  chk("NEGATIVE: a UI dependency is not a store", hasStoreDependency({ react: "^18" }) === false);
  chk("NEGATIVE: no dependencies is not a store", hasStoreDependency({}) === false && hasStoreDependency(null) === false);

  const tools = { eslint: true, eslintSonarjs: true, madge: true, jscpd: true, dependencyCruiser: true };
  const languages = new Set(["javascript"]);
  const noStore = planMetrics({ config: DEFAULT_CONFIG, languages, tools, files: ["src/app.js"], packageDeps: {} });
  const byDep = planMetrics({ config: DEFAULT_CONFIG, languages, tools, files: ["src/app.js"], packageDeps: { mongodb: "^6" } });
  const key = (plans, k) => plans.find((p) => p.key === k);
  chk("NEGATIVE: a project with no store has index coverage disabled", key(noStore, "indexCoverage").enabled === false);
  chk("a store driver enables index coverage", key(byDep, "indexCoverage").enabled === true);
  chk("a store driver enables the model level too", key(byDep, "modelFindings").enabled === true);
  chk("the disabled metric says why it is off", /no persistence files/.test(key(noStore, "indexCoverage").disableReason));

  console.log(`\n${pass} passed, ${fail} failed`);
  return fail === 0;
}
