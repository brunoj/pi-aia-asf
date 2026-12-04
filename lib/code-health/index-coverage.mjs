/**
 * Index coverage: a collection the code READS must have an index.
 *
 * This is the gate a project writes for itself after the fourth "the database is
 * slow again" incident, generalised. The model level asks who owns a row when the
 * parent dies; it has nothing to say about what a query scans, and a store with
 * perfect ownership declarations and no index will still saturate a CPU.
 *
 * The scan is deliberately conservative in one direction: a collection is only
 * reported when the code names it as a string literal AND calls a read method on
 * it AND no index for that name appears anywhere in the project. A collection
 * built from a variable is invisible here — the report says how many files it
 * read, so "nothing found" is never mistaken for "nothing to find".
 *
 * Two escapes, both greppable:
 *   - an index declaration: `createIndex`, `CREATE INDEX ... ON`, or a registry
 *     object whose key is the collection and whose value carries `key:` (the
 *     shape projects use to declare hot-path indexes in one place);
 *   - `asf-perf-accept: <reason>` in the file that reads it — a declaration, not
 *     a silence, and it appears in the health report.
 */
import { listSourceFiles } from "./files.mjs";

/** Read methods. A write-only collection needs no index; these all scan. */
export const READ_METHODS =
  /\.(find|findOne|aggregate|countDocuments|count|distinct|updateOne|updateMany|deleteOne|deleteMany|replaceOne|findOneAndUpdate|findOneAndDelete|findOneAndReplace)\s*\(/;

/** `.collection("name")` with a literal — a variable name is not visible here. */
export const COLLECTION_RE = /\.collection\s*\(\s*(["'`])([A-Za-z0-9_.:-]+)\1\s*\)/g;

/** An index created right after the collection handle. */
export const INDEX_CALL_RE = /createIndex\s*\(/;

/** A registry entry: `tokens: [` whose body carries `key:`. */
export const REGISTRY_KEY_RE = /^\s*["']?([A-Za-z0-9_.:-]+)["']?\s*:\s*\[/;

/** SQL reads. `SELECT`/`DELETE` need a FROM; `UPDATE` needs a SET. */
export const SQL_READ_RE = /\b(?:SELECT|DELETE)\b[\s\S]{0,200}?\bFROM\s+([A-Za-z_][A-Za-z0-9_]*)/gi;
export const SQL_UPDATE_RE = /\bUPDATE\s+([A-Za-z_][A-Za-z0-9_]*)\s+SET\b/gi;
export const SQL_INDEX_RE =
  /\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?\S+\s+ON\s+([A-Za-z_][A-Za-z0-9_]*)/gi;

/** The waiver, in the file that reads the collection. */
export const WAIVER_RE = /asf-perf-accept\s*:\s*([^\n]+)/;

/** Does this file talk to a store at all? Decides whether the metric applies. */
export const STORE_FILE_RE =
  /\.collection\s*\(|\b(?:SELECT|DELETE)\b[\s\S]{0,200}?\bFROM\b|\bUPDATE\s+\w+\s+SET\b|\bCREATE\s+(?:UNIQUE\s+)?INDEX\b|createIndex\s*\(/i;

/** Bound the corpus: a scan that reads everything is a scan that never runs. */
export const DEFAULT_LIMIT = 2000;

/** 1-based line of a character offset. */
export function lineOf(text, index) {
  return text.slice(0, Math.max(0, index)).split("\n").length;
}

/**
 * Is this filter an `_id` lookup and nothing else? `_id` carries an implicit
 * index, so requiring another one would be a false alarm on every by-id read.
 */
export function filterIsIdOnly(rest) {
  const head = /^\s*\{\s*["']?_id["']?\s*:/.exec(rest);
  if (!head) return false;
  const body = rest.slice(head[0].length);
  const close = body.indexOf("}");
  if (close < 0) return true;
  return !/,\s*["']?[A-Za-z_][\w"']*\s*:/.test(body.slice(0, close));
}

/** The first read call after a collection handle, and whether it is by id only. */
export function readCallAt(text, index) {
  const window = text.slice(index, index + 400);
  const m = READ_METHODS.exec(window);
  if (!m) return null;
  return { method: m[1], idOnly: filterIsIdOnly(window.slice(m.index + m[0].length)) };
}

/** Every collection this file reads, with the line that reads it. */
export function collectionsQueried(text) {
  const out = [];
  for (const m of text.matchAll(COLLECTION_RE)) {
    const call = readCallAt(text, m.index);
    if (!call || call.idOnly) continue;
    out.push({ name: m[2], line: lineOf(text, m.index), method: call.method });
  }
  return out;
}

/** Every index this file declares, by collection or table name. */
export function indexDeclarations(text) {
  const names = new Set();
  for (const m of text.matchAll(SQL_INDEX_RE)) names.add(m[1]);
  for (const m of text.matchAll(COLLECTION_RE)) {
    if (INDEX_CALL_RE.test(text.slice(m.index, m.index + 300))) names.add(m[2]);
  }
  for (const line of text.split("\n")) {
    const m = REGISTRY_KEY_RE.exec(line);
    if (!m) continue;
    const at = text.indexOf(line);
    if (at >= 0 && /\bkey\s*:/.test(text.slice(at, at + 500))) names.add(m[1]);
  }
  return names;
}

/** Every table this file reads. */
export function tablesQueried(text) {
  const out = [];
  for (const re of [SQL_READ_RE, SQL_UPDATE_RE]) {
    for (const m of text.matchAll(re)) out.push({ name: m[1], line: lineOf(text, m.index), method: "sql" });
  }
  return out;
}

async function readOrNull(fs, path) {
  try {
    return await fs(path, "utf-8");
  } catch {
    return null;
  }
}

/** Fold one file's reads, indexes and waiver into the running picture. */
function foldFile(state, rel, text) {
  if (STORE_FILE_RE.test(text)) state.storeFiles++;
  for (const name of indexDeclarations(text)) state.indexed.add(name);
  const waiver = WAIVER_RE.exec(text);
  const sites = [...collectionsQueried(text), ...tablesQueried(text)];
  for (const site of sites) {
    if (waiver) state.waived.set(site.name, waiver[1].trim());
    if (!state.queried.has(site.name)) state.queried.set(site.name, []);
    state.queried.get(site.name).push({ file: rel, line: site.line, method: site.method });
  }
}

/**
 * Scan a project. `files` and `readFile` are injectable for tests.
 * Returns { collections, unindexed, indexed, waived, scanned, total, truncated }.
 */
export async function scanIndexCoverage({ root, files, readFile, limit = DEFAULT_LIMIT } = {}) {
  const fs = readFile || (await import("node:fs/promises")).readFile;
  const all = files || listSourceFiles(root);
  const list = all.slice(0, limit);
  const state = { queried: new Map(), indexed: new Set(), waived: new Map(), storeFiles: 0 };
  let scanned = 0;
  for (const rel of list) {
    const text = await readOrNull(fs, `${root}/${rel}`);
    if (text === null) continue;
    scanned++;
    foldFile(state, rel, text);
  }
  const collections = [];
  const unindexed = [];
  for (const [name, sites] of state.queried) {
    const entry = { name, sites, indexed: state.indexed.has(name), waived: state.waived.get(name) || null };
    collections.push(entry);
    if (!entry.indexed && !entry.waived) unindexed.push(entry);
  }
  return {
    collections,
    unindexed,
    indexed: [...state.indexed],
    waived: [...state.waived.keys()],
    scanned,
    storeFiles: state.storeFiles,
    total: all.length,
    truncated: all.length > list.length,
  };
}

/** Findings, in the shape the health gate reports. */
export function indexCoverageFindings(result) {
  return result.unindexed.map((c) => {
    const where = c.sites.map((s) => `${s.file}:${s.line}`).join(", ");
    return {
      file: c.sites[0].file,
      line: c.sites[0].line,
      message:
        `collection "${c.name}" is read (${where}) and no index is declared for it anywhere in the project — ` +
        `add an index (ESR: equality fields first, then sort, then range) or waive with \`asf-perf-accept: <reason>\` (06k)`,
    };
  });
}
