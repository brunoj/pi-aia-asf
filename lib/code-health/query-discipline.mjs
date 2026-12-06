/**
 * ADR-0013: these rules are behavioural invariants over access paths, never product
 * rules — a driver name is a hint, an unclassifiable store is reported undeclared.
 * ADR-0013 governs this file: A11 is a property of the call, not of the driver.
 * A11 — a query is issued once per unit of work.
 *
 * The cost of a request is the number of round trips it makes, not the number of
 * rows it touches. 1,044 rows examined to return nothing is an access-path defect
 * (A1–A6); 1,044 round trips to render one screen is a query-discipline defect,
 * and they are fixed differently.
 *
 * Three shapes, each with the non-trigger that keeps it honest:
 *   - N+1: a query inside a loop whose source is a result set. A loop over a fixed
 *     list of ids is not N+1 — it is a batch that has not been written yet, and the
 *     gate cannot tell the difference without the list.
 *   - repeated query: the same predicate issued twice in one unit of work. A
 *     subquery is part of one statement, and two functions are two units.
 *   - SELECT *: fetching every column to read one, when the statement can return
 *     more than one row.
 *
 * Scope is computed by `query-scope.mjs`, not approximated by a character window:
 * the window version reported 30 of 68 N+1 findings on a query that ran after the
 * loop, and read three `EXISTS (SELECT 1 …)` subqueries in one constant as the same
 * query issued twice.
 */
import { lineOf, sqlTexts } from "./index-coverage.mjs";
import { bodyAfter, functionSpans, classSpans, scopeOf, oneRow, statementsFrom } from "./query-scope.mjs";

/** A `for … of` loop and the expression it iterates. */
export const FOR_OF_RE = /\bfor\s*\(\s*(?:const|let|var)\s+\w+\s+of\s+([^)]+)\)/g;
/** `rows.forEach(…)` — the receiver is the thing being iterated. */
export const ITERATOR_RE = /([A-Za-z_$][\w$]*)\s*\.\s*(?:forEach|map|flatMap)\s*\(/g;

/**
 * A store round trip.
 *
 * `.find(` alone is ambiguous: `batch.tickets.find((x) => …)` is an array method
 * and costs nothing, while `s.find("reports", { title })` is a round trip. The
 * argument decides — a collection name or a filter object is a query, a function is
 * a predicate over memory.
 */
export const QUERY_CALL_RE =
  /\.(?:findOne|query|execute|prepare|aggregate|select|insert|update|delete)\s*\(|\.find\s*\(\s*["'`{]|\bSELECT\b[\s\S]{0,120}?\bFROM\b/i;

/** Names that read as a result set. A loop over one of these is N+1 territory. */
export const RESULT_SET_RE = /\b(?:rows|items|results|records|list|docs|entries|hits|matches|children)\b/i;

/** `SELECT *` — every column to read one. */
export const SELECT_STAR_RE = /\bSELECT\s+\*\s+FROM\b/gi;

/** A SELECT that is part of a larger statement rather than a round trip of its own. */
export const SUBQUERY_RE = /EXISTS\s*\(\s*$|IN\s*\(\s*$|=\s*\(\s*$/i;

/** A SQL query, normalised so whitespace is not a difference. */
export const SQL_QUERY_RE = /\bSELECT\b[\s\S]{0,300}?\bFROM\s+\w+/gi;

/**
 * A call that returns at most one row: `.get()`, `.findOne()`, `.one()`, `.first()`.
 * The projection costs nothing when the wire carries one row.
 */
export const SINGLE_ROW_CALL_RE = /^\s*\)?\s*\.\s*(?:get|findOne|one|first)\s*\(/;

/** A document-store query on a named collection. */
export const COLLECTION_QUERY_RE =
  /\.collection\s*\(\s*["'`]([\w.-]+)["'`]\s*\)\s*\.\s*(find|findOne|aggregate)\s*\(\s*\{([\s\S]{0,200}?)\}/g;

/** Loops whose source is a result set, with where their body starts. */
export function resultSetLoops(text) {
  const out = [];
  for (const re of [FOR_OF_RE, ITERATOR_RE]) {
    for (const m of text.matchAll(re)) {
      const source = (m[1] || "").trim();
      if (!RESULT_SET_RE.test(source) && !QUERY_CALL_RE.test(source)) continue;
      out.push({ line: lineOf(text, m.index), source, bodyStart: m.index + m[0].length });
    }
  }
  return out;
}

/** A11a — a query inside a loop over a result set. */
export function nPlusOneFindings(rel, text) {
  const out = [];
  for (const loop of resultSetLoops(text)) {
    if (!QUERY_CALL_RE.test(bodyAfter(text, loop.bodyStart))) continue;
    out.push({
      file: rel, line: loop.line, rule: "n-plus-one",
      message:
        `a query runs inside a loop over "${loop.source}" (${rel}:${loop.line}) — one round trip per row. ` +
        `Batch it: fetch the set in one query (IN / $in / a join), or aggregate on the store side (A11)`,
    });
  }
  return out;
}

/** The queries a file issues, with where each one sits. */
export function queryKeys(text, rel) {
  const out = [];
  for (const { text: sql, offset } of sqlTexts(text, rel)) {
    let at = 0;
    for (const stmt of sql.split(";")) {
      const norm = stmt.replace(/\s+/g, " ").trim();
      const m = SQL_QUERY_RE.exec(stmt);
      SQL_QUERY_RE.lastIndex = 0;
      if (m && norm && !SUBQUERY_RE.test(stmt.slice(Math.max(0, m.index - 30), m.index))) {
        out.push({ key: norm.slice(0, 300), index: offset + at + m.index });
      }
      at += stmt.length + 1;
    }
  }
  for (const m of text.matchAll(COLLECTION_QUERY_RE)) {
    out.push({ key: `${m[1]}.${m[2]}({${m[3].replace(/\s+/g, " ").trim()}})`, index: m.index });
  }
  return out.map((q) => ({ ...q, line: lineOf(text, q.index) }));
}

/**
 * A11b — the same query issued twice in one unit of work.
 *
 * A unit is the innermost function body: two functions that happen to send the same
 * predicate are two units, and reporting them would make the rule fire on every
 * file that has a helper. One pair is one finding, not one per extra occurrence.
 */
export function repeatedQueryFindings(rel, text) {
  const spans = functionSpans(text);
  const classes = classSpans(text);
  const seen = new Map();
  const reported = new Set();
  const out = [];
  for (const q of queryKeys(text, rel)) {
    // A unit is (class, function): two implementations of one interface are two
    // alternatives, and only one of them runs.
    const id = `${scopeOf(classes, q.index)}|${scopeOf(spans, q.index)}|${q.key}`;
    if (reported.has(id)) continue;
    if (!seen.has(id)) { seen.set(id, q.line); continue; }
    reported.add(id);
    out.push({
      file: rel, line: q.line, rule: "repeated-query",
      message:
        `the same statement appears twice in one unit of work in ${rel} (first at line ${seen.get(id)}) — "${q.key.slice(0, 80)}". ` +
        `If both paths run, the second round trip is pure cost; if they are branches, hoist the fetch above them (A11)`,
    });
  }
  return out;
}

/**
 * A11c — `SELECT *` on a statement that can return more than one row.
 *
 * The cost is wire bytes and the loss of an index-only scan, and both scale with the
 * row count. A lookup by a key column returns one row, so the projection is free and
 * the finding would be noise; a migration or a seed may legitimately copy every
 * column. A subquery's projection is irrelevant — the outer statement decides.
 */
export function selectStarFindings(rel, text) {
  if (/migration|seed/i.test(rel)) return [];
  const out = [];
  for (const { text: sql, offset } of sqlTexts(text, rel)) {
    for (const m of sql.matchAll(SELECT_STAR_RE)) {
      if (SUBQUERY_RE.test(sql.slice(Math.max(0, m.index - 30), m.index))) continue;
      const stmt = statementsFrom(sql, m.index);
      if (oneRow(stmt)) continue;
      if (SINGLE_ROW_CALL_RE.test(text.slice(offset + sql.length + 1, offset + sql.length + 40))) continue;
      out.push({
        file: rel, line: lineOf(text, offset + m.index), rule: "select-star",
        message:
          `SELECT * in ${rel}:${lineOf(text, offset + m.index)} fetches every column to use some of them — ` +
          `name the columns the caller reads, so the store can serve the query from an index and the wire carries less (A11)`,
      });
    }
  }
  return out;
}

/** Scan a corpus for A11. */
export function scanQueryDiscipline(corpus) {
  const findings = [];
  for (const [rel, text] of corpus) {
    findings.push(...nPlusOneFindings(rel, text));
    findings.push(...repeatedQueryFindings(rel, text));
    findings.push(...selectStarFindings(rel, text));
  }
  return { findings, scanned: corpus.size };
}
