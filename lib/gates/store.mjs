/**
 * Did this run touch a store?
 *
 * The completion gate used to answer "how big is this run" and let scale decide
 * whether a store was examined. A one-line change to a query is still a change
 * to a query, and the project that motivated this gate made every one of its
 * changes in auto/small runs — where health, model and performance were not
 * required at all. So the question is not the size of the run, it is whether the
 * run touched the thing that can saturate a database.
 *
 * Two ways a file says so, because a store is named by its path OR by what it
 * does: `modules/mongodb/mongodb.js` is a store by name, and `src/anything.ts`
 * that calls `.collection("x").find(...)` is a store by behaviour.
 */

/** Store-shaped path segments — the same set the 06j route uses, so they agree. */
export const STORE_PATH_RE =
  /(^|[/._-])(migrations?|schema|models?|entit(y|ies)|repositor(y|ies)|prisma|mongoose|collections?|seeds?|dao|db|mongodb|mongo|stores?|persistence|database|knex|sequelize|typeorm|drizzle|dynamodb|firestore|postgres|mysql|sqlite|tables?)([/._-]|$)|\.sql$/i;

/** A store call, whatever the driver is called. */
export const STORE_CALL_RE =
  /\.collection\s*\(|\.(?:find|findOne|aggregate|countDocuments|updateOne|updateMany|deleteMany|insertOne|insertMany|createIndex)\s*\(|\b(?:SELECT|DELETE)\b[\s\S]{0,200}?\bFROM\b|\bUPDATE\s+\w+\s+SET\b|\bCREATE\s+(?:UNIQUE\s+)?INDEX\b/i;

/** A driver import — a project that connects to a store has one. */
export const DRIVER_RE =
  /(?:from|require\s*\()\s*["'](?:mongodb|mongoose|prisma|@prisma\/client|sequelize|typeorm|drizzle-orm|knex|pg|pg-promise|mysql2?|better-sqlite3|sqlite3|@aws-sdk\/client-dynamodb|firebase|firebase-admin|@google-cloud\/firestore|redis|ioredis|cassandra-driver|neo4j-driver)["']/i;

/** How many touched files to read. `filesTouched` is capped at 10 by the state. */
export const DEFAULT_LIMIT = 50;

export function isStorePath(rel) {
  return STORE_PATH_RE.test(rel);
}

/** The first signal this text carries, or null. */
export function storeSignalIn(text) {
  if (DRIVER_RE.test(text)) return "driver import";
  if (STORE_CALL_RE.test(text)) return "store call";
  return null;
}

async function readOrNull(fs, path) {
  try {
    return await fs(path, "utf-8");
  } catch {
    return null;
  }
}

/**
 * Which of these files make the run a store run.
 * Returns { touched, evidence: [{ file, signal }] }.
 */
export async function storeTouched(files, { root, readFile, limit = DEFAULT_LIMIT } = {}) {
  const fs = readFile || (await import("node:fs/promises")).readFile;
  const list = (files || []).filter((f) => typeof f === "string" && f.trim()).slice(0, limit);
  const evidence = [];
  for (const rel of list) {
    if (isStorePath(rel)) {
      evidence.push({ file: rel, signal: "store path" });
      continue;
    }
    const text = await readOrNull(fs, `${root}/${rel}`);
    if (text === null) continue;
    const signal = storeSignalIn(text);
    if (signal) evidence.push({ file: rel, signal });
  }
  return { touched: evidence.length > 0, evidence };
}
