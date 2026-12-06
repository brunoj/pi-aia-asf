/**
 * Plan assertions: a collection the code reads must have a test that asks the
 * database what the query costs.
 *
 * This exists because of one failure that no static check can see. A project's
 * store wrapper injected `project_id` into every query condition; the index on
 * the hot collection did not contain it, so every claim poll walked all 1,044
 * pending rows of every project to find nothing. The collection HAD an index, so
 * the collection-level coverage test passed. The field that made the query slow
 * was not in the code the query was written in — it was injected at runtime.
 *
 * The only mechanism that catches that class is the one the project built after
 * the incident: seed the shape the live box had, run the real query, and assert
 * `totalDocsExamined`. So the gate asks whether such an assertion exists, per
 * collection, and refuses to call a store change done without one — or without a
 * declared waiver for a query that is genuinely cold.
 *
 * ADR-0012 (supersedes ADR-0011): a store edit owes a store measurement, and the
 * measurement includes the query plan. This module is that level;
 * `index-coverage.mjs` is the one before it.
 *
 * What it does NOT prove, and the report says so: that the assertion is strong.
 * `expect(docs).toBeLessThan(2000)` on a seeded table of fifty rows passes and
 * proves nothing. That is a review question, and 06j M9 states it.
 */
import { listSourceFiles } from "./files.mjs";
import { lineOf, TEST_PATH_RE } from "./index-coverage.mjs";

/** The same predicate the index scan uses, so the two cannot disagree. */
export const TEST_FILE_RE = TEST_PATH_RE;

/** The plan call. MongoDB's `explain(`, SQL's `EXPLAIN`. */
export const PLAN_CALL_RE = /\bexplain\s*\(|\bEXPLAIN\b/gi;

/** An assertion — a plan printed is not a plan asserted. */
export const ASSERT_RE = /\bexpect\s*\(|\bassert\b|\bt\.(?:is|deepEqual|truthy|equal)\s*\(|\bshould\b|\.to(?:Be|Equal|Contain|Match|BeLessThan|BeGreaterThan|BeTruthy)/;

/** A plan field: the numbers and stages that make an assertion about a plan. */
export const PLAN_FIELD_RE =
  /\btotalDocsExamined\b|\btotalKeysExamined\b|\bnReturned\b|\bCOLLSCAN\b|\bIXSCAN\b|\bSeq Scan\b|\bIndex Scan\b|\bstage\b/i;

/** How far from the plan call an assertion may sit and still be about it. */
export const WINDOW = 2500;

/** Bound the corpus the same way the index scan does. */
export const DEFAULT_LIMIT = 2000;

/** Is this plan call followed by an assertion about a plan field? */
export function planAssertionAt(text, index) {
  const window = text.slice(index, index + WINDOW);
  return ASSERT_RE.test(window) && PLAN_FIELD_RE.test(window);
}

/** Every plan assertion in this file, with the line that makes it. */
export function planAssertions(text) {
  const out = [];
  for (const m of text.matchAll(PLAN_CALL_RE)) {
    if (planAssertionAt(text, m.index)) out.push({ line: lineOf(text, m.index) });
  }
  return out;
}

/** Does this text name the collection as a word? */
export function mentions(text, name) {
  const escaped = String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^A-Za-z0-9_])${escaped}([^A-Za-z0-9_]|$)`).test(text);
}

async function readOrNull(fs, path) {
  try {
    return await fs(path, "utf-8");
  } catch {
    return null;
  }
}

/**
 * Which collections have a plan assertion naming them.
 *
 * Matching is by the collection NAME appearing in a test that asserts a plan,
 * not by the call that produced it: a test may reach the store through a helper,
 * a fixture or a raw driver handle, and the name is the only thing all of those
 * share. A test that never names the collection is invisible — that is the
 * documented limit, and the waiver is the escape.
 *
 * Returns { asserted, files, scanned, total, truncated }.
 */
export async function scanPlanAssertions({ root, files, readFile, corpus, collections = [], limit = DEFAULT_LIMIT } = {}) {
  const fs = readFile || (await import("node:fs/promises")).readFile;
  const all = (corpus ? [...corpus.keys()] : files || listSourceFiles(root, [], { includeTests: true })).filter((f) => TEST_FILE_RE.test(f));
  const list = all.slice(0, limit);
  const asserted = new Set();
  const filesWithAssertion = [];
  let scanned = 0;
  for (const rel of list) {
    const text = corpus ? corpus.get(rel) : await readOrNull(fs, `${root}/${rel}`);
    if (text === null || text === undefined) continue;
    scanned++;
    const found = planAssertions(text);
    if (!found.length) continue;
    filesWithAssertion.push({ file: rel, line: found[0].line });
    for (const name of collections) if (mentions(text, name)) asserted.add(name);
  }
  return { asserted, files: filesWithAssertion, scanned, total: all.length, truncated: all.length > list.length };
}

/**
 * Collections the code reads that no test asserts a plan for.
 * `coverage` is the index scan's result; `waived` comes from it.
 */
export function planAssertionFindings(coverage, plan) {
  const waived = new Set(coverage.waived || []);
  return (coverage.collections || [])
    .filter((c) => !waived.has(c.name) && !plan.asserted.has(c.name))
    .map((c) => {
      const where = c.sites.map((s) => `${s.file}:${s.line}`).join(", ");
      return {
        file: c.sites[0].file,
        line: c.sites[0].line,
        rule: "no-plan-assertion",
        message:
          `collection "${c.name}" is read (${where}) and no test asserts a query plan for it — ` +
          `seed the shape the live data has, run the real query, and assert totalDocsExamined (or the SQL plan) ` +
          `stays close to the rows returned; or waive a cold query with \`asf-perf-accept: <reason>\` (06j M9)`,
      };
    });
}
