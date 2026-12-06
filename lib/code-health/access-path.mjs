/**
 * ADR-0013: these rules are behavioural invariants over access paths, never product
 * rules — a driver name is a hint, an unclassifiable store is reported undeclared.
 * Access-path invariants A1–A3, checked from the code. ADR-0013 governs this file:
 * the invariants are keyed by access model, and no branch here may name a product.
 *
 * A1 — a read is served by a key, not a scan.
 * A2 — the key's leading components are the query's equality components.
 * A3 — a field injected by a wrapper is declared, and leads every key it touches.
 *
 * A2 is ESR generalised. ESR is the document-family instance of it: equality
 * fields first, then sort, then range. The same rule, written once, holds for a
 * composite SQL index, a Cassandra partition key and a Neo4j lookup index.
 *
 * A3 is the betamaxx incident as a behaviour rule. The store wrapper added
 * `project_id` to every predicate; the index on the hot collection did not contain
 * it; every claim poll walked all 1,044 pending rows of every project to find
 * nothing. The field was invisible at the call site because the wrapper added it,
 * so the index was correct for the code that was written and wrong for the query
 * that was sent.
 */
import { lineOf, sqlTexts } from "./index-coverage.mjs";

/** Operators that make a predicate a RANGE, not an equality. */
export const RANGE_OP_RE = /^\s*\{\s*\$(?:gt|gte|lt|lte|ne|nin|regex|exists)\b/;
/** `$eq` and `$in` behave as equality (a document store may cap `$in` near 200 elements). */
export const EQ_OP_RE = /^\s*\{\s*\$(?:eq|in)\b/;

/** A document read call and the filter that follows it. */
export const DOC_READ_RE =
  /\.(find|findOne|updateOne|updateMany|deleteOne|deleteMany|countDocuments|findOneAndUpdate)\s*\(/g;

/** `createIndex({ a: 1, b: -1 })` — the keys, in order. */
export const DOC_INDEX_RE = /createIndex\s*\(\s*\{/g;

/** A registry entry whose value carries `key:` — the shape projects use. */
export const REGISTRY_KEY_BLOCK_RE = /key\s*:\s*\{/g;

/** SQL predicate columns. */
export const SQL_WHERE_RE = /\bWHERE\b([\s\S]{0,600}?)(?=\bORDER\s+BY\b|\bGROUP\s+BY\b|\bLIMIT\b|["'`]|$)/i;
export const SQL_ORDER_RE = /\bORDER\s+BY\s+([A-Za-z_][A-Za-z0-9_]*(?:\s+(?:ASC|DESC))?(?:\s*,\s*[A-Za-z_][A-Za-z0-9_]*(?:\s+(?:ASC|DESC))?)*)/i;
export const SQL_INDEX_COLS_RE =
  /\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?\S+\s+ON\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/gi;

/** Find the matching `}` for the `{` at `start`. */
export function braceBody(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}") {
      depth--;
      if (depth === 0) return text.slice(start + 1, i);
    }
  }
  return text.slice(start + 1);
}

/** Split on top-level commas — a nested object's commas are not separators. */
export function splitTopLevel(body) {
  const out = [];
  let depth = 0, cur = "";
  for (const ch of body) {
    if (ch === "{" || ch === "[" || ch === "(") depth++;
    else if (ch === "}" || ch === "]" || ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/** `{ a: 1, b: { $gt: 2 } }` → [{ name, kind }] with kind eq|range. */
export function parseDocFields(body) {
  const out = [];
  for (const part of splitTopLevel(body)) {
    const m = /^\s*["'`]?([A-Za-z_$][\w$.-]*)["'`]?\s*:\s*([\s\S]+)$/.exec(part);
    if (!m) continue;
    const value = m[2];
    out.push({ name: m[1], kind: RANGE_OP_RE.test(value) ? "range" : EQ_OP_RE.test(value) || value ? "eq" : "eq" });
  }
  return out;
}

/** Every document read in this file, with its predicate and sort. */
export function docReads(text) {
  const out = [];
  for (const m of text.matchAll(DOC_READ_RE)) {
    const after = text.slice(m.index + m[0].length);
    const brace = after.indexOf("{");
    const fields = brace >= 0 && brace < 40 ? parseDocFields(braceBody(after, brace)) : [];
    const sortAt = text.indexOf(".sort(", m.index);
    const sortBody = sortAt >= 0 && sortAt - m.index < 400 ? braceBody(text, text.indexOf("{", sortAt)) : "";
    const sort = parseDocFields(sortBody).map((f) => f.name);
    out.push({ method: m[1], line: lineOf(text, m.index), fields, sort });
  }
  return out;
}

/** Every document index declared in this file, with its key order. */
export function docIndexKeys(text) {
  const out = [];
  for (const re of [DOC_INDEX_RE, REGISTRY_KEY_BLOCK_RE]) {
    for (const m of text.matchAll(re)) {
      const at = m.index + m[0].length - 1;
      const keys = parseDocFields(braceBody(text, at)).map((f) => f.name);
      if (keys.length) out.push({ keys, line: lineOf(text, m.index) });
    }
  }
  return out;
}

/** SQL predicate columns and ORDER BY, from a WHERE clause. */
export function parseSqlPredicate(where) {
  const fields = [];
  for (const part of where.split(/\bAND\b/i)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(=|<>|!=|>=|<=|>|<|\bIN\b|\bLIKE\b|\bIS\b)/i.exec(part);
    if (!m) continue;
    const op = m[2].toUpperCase();
    fields.push({ name: m[1], kind: op === "=" || op === "IN" ? "eq" : "range" });
  }
  return fields;
}

/**
 * Every SQL read in this file: table, predicate columns, ORDER BY columns.
 *
 * SQL is read only where it can live — a `.sql` file, or a string literal in code.
 * Scanning the raw file made a comment that said "a marker from a build this tree
 * cannot back" a table called "a", which is the same defect the index scan fixed
 * and the same reason: a gate that reports prose is a gate nobody reads.
 */
export function sqlReads(text, rel) {
  const out = [];
  for (const { text: sql, offset } of sqlTexts(text, rel)) {
    for (const m of sql.matchAll(/\b(?:SELECT|DELETE)\b[\s\S]{0,300}?\bFROM\s+([A-Za-z_][A-Za-z0-9_]*)/gi)) {
      const tail = sql.slice(m.index, m.index + 800);
      const where = SQL_WHERE_RE.exec(tail);
      const order = SQL_ORDER_RE.exec(tail);
      out.push({
        table: m[1],
        line: lineOf(text, offset + m.index),
        fields: where ? parseSqlPredicate(where[1]) : [],
        sort: order ? order[1].split(",").map((s) => s.trim().split(/\s+/)[0]) : [],
        hasWhere: !!where,
        hasLimit: /\bLIMIT\b/i.test(tail),
      });
    }
  }
  return out;
}

/** Every SQL index declared in this file: table and column order. */
export function sqlIndexKeys(text) {
  const out = [];
  for (const m of text.matchAll(SQL_INDEX_COLS_RE)) {
    const cols = m[2].split(",").map((c) => c.trim().split(/\s+/)[0]).filter(Boolean);
    if (cols.length) out.push({ table: m[1], keys: cols, line: lineOf(text, m.index) });
  }
  return out;
}

/**
 * A2: does this key serve this read?
 *
 * The equality set must occupy the leading positions (in any order among
 * themselves — MongoDB allows that), and a sort key must not sit after a range key
 * when both are present, because that is the in-memory sort ESR exists to avoid.
 */
export function keyPrefixCovers(keys, read) {
  const eq = read.fields.filter((f) => f.kind === "eq").map((f) => f.name);
  if (eq.length === 0) return true;
  const lead = keys.slice(0, eq.length);
  if (lead.length < eq.length) return false;
  const eqSet = new Set(eq);
  if (!lead.every((k) => eqSet.has(k))) return false;
  const rest = keys.slice(eq.length);
  const sortAt = rest.findIndex((k) => read.sort.includes(k));
  const rangeAt = rest.findIndex((k) => read.fields.some((f) => f.kind === "range" && f.name === k));
  if (sortAt >= 0 && rangeAt >= 0) return sortAt < rangeAt;
  return true;
}

/** A1: a read with no predicate is a scan. */
export function isUnbounded(read) {
  if (read.table !== undefined) return !read.hasWhere && !read.hasLimit;
  return read.fields.length === 0;
}

/**
 * A3: the scope field must lead every key on the entities the wrapper touches.
 * `keys` is one index's key order; `scope` is the injected field.
 */
export function scopeLeads(keys, scope) {
  return keys[0] === scope;
}
