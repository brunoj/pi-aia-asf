/**
 * ADR-0013: these rules are behavioural invariants over access paths, never product
 * rules — a driver name is a hint, an unclassifiable store is reported undeclared.
 * ADR-0013 governs this file: A11 asks "how many round trips", which is a question
 * about where a query sits, not about which driver it is sent to.
 *
 * A query-discipline rule is only as good as its notion of "inside". The first
 * version used a fixed 600-character window after a loop header, and on one project
 * 30 of 68 N+1 findings were queries that ran *after* the loop; it compared
 * predicates across a whole file, so three `EXISTS (SELECT 1 …)` subqueries in one
 * constant read as "the same query issued twice". Both are false positives, and a
 * rule that fires on everything gets waived wholesale.
 *
 * So the scope is computed, not approximated: a loop body is brace-matched, a unit
 * of work is the innermost function body, and a statement is the text up to its own
 * semicolon.
 */
import { braceBody } from "./access-path.mjs";

/** Control-flow keywords whose `{` opens a block, not a function body. */
const CONTROL = /^(?:if|for|while|switch|catch|else|do|try|finally)$/;

/**
 * A function-ish header that opens a body: `name(...) {`, `function (...) {`,
 * `(...) => {`, `name => {`.
 */
export const FUNCTION_HEAD_RE =
  /(?:(?:async\s+)?function\s*[\w$]*\s*\([^)]*\)|(?:async\s+)?[\w$]+\s*\([^)]*\)|(?:async\s+)?\([^)]*\)\s*=>|(?:async\s+)?[\w$]+\s*=>)\s*(?::\s*[^{;\n]*?(?:<[^<>]*>)?\s*)?\{/g;

/** The `{…}` bodies of the functions in this file, as [start, end) offsets. */
export function functionSpans(text) {
  const out = [];
  for (const m of text.matchAll(FUNCTION_HEAD_RE)) {
    const paren = m[0].lastIndexOf("(");
    const head = paren === -1 ? m[0].slice(0, m[0].indexOf("=>")) : m[0].slice(0, paren);
    const word = head.trim().split(/\s+/).pop() || "";
    if (CONTROL.test(word)) continue;
    const open = m.index + m[0].length - 1;
    const body = braceBody(text, open);
    if (!body) continue;
    out.push({ start: open, end: open + body.length + 2 });
  }
  return out;
}

/** A class declaration and the body it opens. */
export const CLASS_HEAD_RE = /\bclass\s+[\w$]+[^{]*\{/g;

/** The `{…}` bodies of the classes in this file. */
export function classSpans(text) {
  const out = [];
  for (const m of text.matchAll(CLASS_HEAD_RE)) {
    const open = m.index + m[0].length - 1;
    const body = braceBody(text, open);
    if (!body) continue;
    out.push({ start: open, end: open + body.length + 2 });
  }
  return out;
}

/** The innermost function body containing `index`, or null when it is file scope. */
export function unitOf(spans, index) {
  let best = null;
  for (const s of spans) {
    if (index <= s.start || index >= s.end) continue;
    if (!best || s.end - s.start < best.end - best.start) best = s;
  }
  return best;
}

/** The start of the innermost span containing `index`, or 0 for file scope. */
export function scopeOf(spans, index) {
  const s = unitOf(spans, index);
  return s ? s.start : 0;
}

/**
 * The body of the block that starts at or after `from`.
 *
 * A loop header ends at `)`, so the body is the next `{…}` — unless the next
 * statement boundary comes first, which means the body was an expression
 * (`rows.forEach(r => this.q(r))`) and the window must stop there.
 */
export function bodyAfter(text, from) {
  const window = text.slice(from, from + 400);
  const semi = window.indexOf(";");
  const open = window.indexOf("{");
  if (open === -1 || (semi !== -1 && semi < open)) {
    return window.slice(0, semi === -1 ? window.length : semi);
  }
  return braceBody(text, from + open);
}

/** A column whose equality names at most one row. */
export const KEY_COL_RE = /^(?:id|uuid|email|slug|key|token|handle)$|(?:_uuid|_hash)$/i;

/**
 * Is there an `OR` at the top level of this expression?
 *
 * `WHERE id = $1 OR status = 'open'` is a scan; `WHERE id = $1 AND (a OR b)` is one
 * row. The parenthesis is the difference, so the depth is tracked rather than the
 * word matched.
 */
export function hasTopLevelOr(text) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth === 0 && (c === "O" || c === "o") && /^or\b/i.test(text.slice(i, i + 3))) return true;
  }
  return false;
}

/**
 * Does this statement return at most one row?
 *
 * `SELECT *` costs wire bytes and an index-only scan, and both scale with the row
 * count. A lookup by a key column returns one row, so the projection is free and
 * the finding would be noise. `OR` defeats it: `WHERE id = $1 OR status = 'open'`
 * is a scan.
 */
export function oneRow(stmt) {
  if (/\bLIMIT\s+1\b/i.test(stmt)) return true;
  const where = /\bWHERE\b([\s\S]*)$/i.exec(stmt);
  if (!where || hasTopLevelOr(where[1])) return false;
  const eq = /\b([\w.]+)\s*=\s*(?:\$\d+|\?|'[^']*'|\d+)/.exec(where[1]);
  return !!eq && KEY_COL_RE.test(eq[1].split(".").pop());
}

/** The statements in one SQL literal, each starting at its own SELECT. */
export function statementsFrom(sql, index) {
  return sql.slice(index).split(";")[0].replace(/\s+/g, " ").trim();
}
