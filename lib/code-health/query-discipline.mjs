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
 *   - repeated query: the same predicate issued twice in one file.
 *   - SELECT *: fetching every column to read one.
 */
import { lineOf } from "./index-coverage.mjs";

/** A `for … of` loop and the expression it iterates. */
export const FOR_OF_RE = /\bfor\s*\(\s*(?:const|let|var)\s+\w+\s+of\s+([^)]+)\)/g;
/** `rows.forEach(…)` — the receiver is the thing being iterated. */
export const ITERATOR_RE = /([A-Za-z_$][\w$]*)\s*\.\s*(?:forEach|map|flatMap)\s*\(/g;

/** A store round trip. */
export const QUERY_CALL_RE =
  /\.(?:find|findOne|query|execute|aggregate|select|insert|update|delete)\s*\(|\bSELECT\b[\s\S]{0,120}?\bFROM\b/i;

/** Names that read as a result set. A loop over one of these is N+1 territory. */
export const RESULT_SET_RE = /\b(?:rows|items|results|records|list|docs|entries|hits|matches|children)\b/i;

/** `SELECT *` — every column to read one. */
export const SELECT_STAR_RE = /\bSELECT\s+\*\s+FROM\b/gi;

/** How far into a loop body to look for a query. */
export const BODY_WINDOW = 600;

/** Loops whose source is a result set, with the body that follows. */
export function resultSetLoops(text) {
  const out = [];
  for (const re of [FOR_OF_RE, ITERATOR_RE]) {
    for (const m of text.matchAll(re)) {
      const source = (m[1] || "").trim();
      if (!RESULT_SET_RE.test(source) && !QUERY_CALL_RE.test(source)) continue;
      out.push({ line: lineOf(text, m.index), source, body: text.slice(m.index, m.index + BODY_WINDOW) });
    }
  }
  return out;
}

/** A11a — a query inside a loop over a result set. */
export function nPlusOneFindings(rel, text) {
  const out = [];
  for (const loop of resultSetLoops(text)) {
    const afterLoopHeader = loop.body.slice(loop.body.indexOf(")") + 1);
    if (!QUERY_CALL_RE.test(afterLoopHeader)) continue;
    out.push({
      file: rel, line: loop.line, rule: "n-plus-one",
      message:
        `a query runs inside a loop over "${loop.source}" (${rel}:${loop.line}) — one round trip per row. ` +
        `Batch it: fetch the set in one query (IN / $in / a join), or aggregate on the store side (A11)`,
    });
  }
  return out;
}

/** The queries a file issues, normalised so whitespace is not a difference. */
export function queryKeys(text) {
  const out = [];
  for (const m of text.matchAll(/\bSELECT\b[\s\S]{0,300}?\bFROM\s+\w+[\s\S]{0,200}?(?=["'`;]|$)/gi)) {
    out.push({ key: m[0].replace(/\s+/g, " ").trim(), line: lineOf(text, m.index) });
  }
  for (const m of text.matchAll(/\.collection\s*\(\s*["'`]([\w.-]+)["'`]\s*\)\s*\.\s*(find|findOne|aggregate)\s*\(\s*\{([\s\S]{0,200}?)\}/g)) {
    out.push({ key: `${m[1]}.${m[2]}({${m[3].replace(/\s+/g, " ").trim()}})`, line: lineOf(text, m.index) });
  }
  return out;
}

/** A11b — the same query issued twice in one file. */
export function repeatedQueryFindings(rel, text) {
  const seen = new Map();
  const out = [];
  for (const q of queryKeys(text)) {
    if (!seen.has(q.key)) { seen.set(q.key, q.line); continue; }
    out.push({
      file: rel, line: q.line, rule: "repeated-query",
      message:
        `the same query is issued twice in ${rel} (first at line ${seen.get(q.key)}) — "${q.key.slice(0, 80)}". ` +
        `Fetch once and pass the result, or the second round trip is pure cost (A11)`,
    });
  }
  return out;
}

/** A11c — SELECT * in a request path. */
export function selectStarFindings(rel, text) {
  const out = [];
  for (const m of text.matchAll(SELECT_STAR_RE)) {
    const window = text.slice(m.index, m.index + 300);
    // A migration or a seed may legitimately copy every column; a request path may not.
    if (/\bLIMIT\s+1\b/i.test(window) || /migration|seed/i.test(rel)) continue;
    out.push({
      file: rel, line: lineOf(text, m.index), rule: "select-star",
      message:
        `SELECT * in ${rel}:${lineOf(text, m.index)} fetches every column to use some of them — ` +
        `name the columns the caller reads, so the store can serve the query from an index and the wire carries less (A11)`,
    });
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
