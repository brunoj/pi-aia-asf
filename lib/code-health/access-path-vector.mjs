/**
 * ADR-0013: these rules are behavioural invariants over access paths, never product
 * rules — a driver name is a hint, an unclassifiable store is reported undeclared.
 * ADR-0013 governs this file: A4/A5 are the vector family's instance of A2.
 * A4 and A5 — an approximate index is queried with the parameters it was built
 * for, and a filter combined with a ranked retrieval must be indexable in the
 * same path.
 *
 * A vector index is not "an index on the embedding column". It is a structure
 * built for ONE metric at ONE dimension, and it is used only when the query asks
 * in that metric. A cosine index and an `<->` operator is an index that never
 * runs: the planner falls back to a sequential scan and the plan says so.
 *
 * A5 is the filtered-search trap. Post-filtering runs the similarity search first
 * and drops results that fail the filter, so a request for ten results returns
 * three. Pre-filtering scores every match, which is exact and expensive. Either
 * way, the filter field needs its own index or the engine cannot choose.
 */
import { lineOf } from "./index-coverage.mjs";

/** Distance operator → metric. */
export const OP_METRIC = { "<->": "l2", "<=>": "cosine", "<#>": "inner-product" };

/** A vector index opclass → the metric it serves. */
export const OPCLASS_METRIC = { vector_l2_ops: "l2", vector_cosine_ops: "cosine", vector_ip_ops: "inner-product" };

/** `USING hnsw (col vector_cosine_ops)` / `USING ivfflat (...)`. */
export const ANN_INDEX_RE =
  /\bUSING\s+(hnsw|ivfflat)\s*\(\s*([A-Za-z_][\w]*)\s+([A-Za-z_][\w]*_ops)\b/gi;

/** `vector(1536)` in a DDL. */
export const DIMENSION_RE = /\bvector\s*\(\s*(\d+)\s*\)/gi;

/** The ANN search parameters, when a query sets them. */
export const ANN_PARAM_RE = /\bSET\s+(?:LOCAL\s+)?(?:ivfflat\.probes|hnsw\.ef_search)\b/i;

/** A similarity query: the operator and the table it reads. */
export function similarityQueries(text) {
  const out = [];
  for (const op of Object.keys(OP_METRIC)) {
    for (const m of text.matchAll(new RegExp(op.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"))) {
      const before = text.slice(Math.max(0, m.index - 400), m.index);
      const table = [...before.matchAll(/\bFROM\s+([A-Za-z_][A-Za-z0-9_]*)/gi)].pop();
      out.push({ operator: op, metric: OP_METRIC[op], table: table ? table[1] : null, line: lineOf(text, m.index) });
    }
  }
  return out;
}

/** Every ANN index declared in the corpus. */
export function annIndexes(corpus) {
  const out = [];
  for (const [rel, text] of corpus) {
    for (const m of text.matchAll(ANN_INDEX_RE)) {
      out.push({ file: rel, line: lineOf(text, m.index), kind: m[1].toLowerCase(), column: m[2], metric: OPCLASS_METRIC[m[3]] || null });
    }
  }
  return out;
}

/** A4a — the operator's metric must match the index's metric. */
export function metricMismatchFindings(corpus, declaration) {
  const indexes = annIndexes(corpus);
  if (indexes.length === 0) return [];
  const out = [];
  for (const [rel, text] of corpus) {
    for (const q of similarityQueries(text)) {
      const forTable = indexes.filter((i) => !q.table || i.file === rel || i.column);
      if (forTable.length === 0) continue;
      if (forTable.some((i) => i.metric === q.metric)) continue;
      const declared = declaration.stores.find((s) => s.metric);
      out.push({
        file: rel, line: q.line, rule: "vector-metric",
        message:
          `${rel}:${q.line} searches with "${q.operator}" (${q.metric}) but the ANN index is built for ` +
          `${forTable.map((i) => i.metric).join("/")} — the index is never used and the query falls back to a scan. ` +
          `Match the operator to the opclass, or rebuild the index for ${q.metric}${declared ? ` (declared metric: ${declared.metric})` : ""} (A4)`,
      });
    }
  }
  return out;
}

/** A4b — the declared embedding dimension must match the column's. */
export function dimensionFindings(corpus, declaration) {
  const declared = declaration.stores.filter((s) => s.dimension);
  if (declared.length === 0) return [];
  const out = [];
  for (const [rel, text] of corpus) {
    for (const m of text.matchAll(DIMENSION_RE)) {
      const actual = Number(m[1]);
      if (declared.some((s) => s.dimension === actual)) continue;
      out.push({
        file: rel, line: lineOf(text, m.index), rule: "vector-dimension",
        message:
          `${rel}:${lineOf(text, m.index)} declares vector(${actual}) but .asf/store.json declares dimension ` +
          `${declared.map((s) => s.dimension).join("/")} — an embedding written at the wrong width is either truncated or rejected (A4)`,
      });
    }
  }
  return out;
}

/** A4c — an IVFFlat index with no probes set searches one list. */
export function probesFindings(corpus) {
  const ivf = annIndexes(corpus).filter((i) => i.kind === "ivfflat");
  if (ivf.length === 0) return [];
  const setsProbes = [...corpus.values()].some((t) => ANN_PARAM_RE.test(t));
  if (setsProbes) return [];
  return [{
    file: ivf[0].file, line: ivf[0].line, rule: "vector-probes",
    message:
      `an IVFFlat index is declared at ${ivf[0].file}:${ivf[0].line} but no query sets ivfflat.probes — ` +
      `the default is 1, so the search explores one list and recall is whatever that list happens to contain. ` +
      `Set probes per query, or accept the default with a reason (A4)`,
  }];
}

/** A5 — every field filtered alongside a similarity search must have its own index. */
export function filterIndexFindings(corpus, declaration) {
  const out = [];
  for (const [rel, text] of corpus) {
    for (const q of similarityQueries(text)) {
      const where = /\bWHERE\b([\s\S]{0,400}?)(?=\bORDER\s+BY\b|\bLIMIT\b|["'`]|$)/i.exec(text);
      if (!where) continue;
      const cols = [...where[1].matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*(?:=|IN\b|>|<)/gi)].map((m) => m[1]);
      for (const col of cols) {
        const indexed = new RegExp(`\\(\\s*[^)]*\\b${col}\\b`, "i").test(text) || new RegExp(`ON\\s+\\w+\\s*\\(\\s*${col}`, "i").test(text);
        const declaredFilter = declaration.stores.some((s) => (s.filterFields || []).includes(col));
        if (indexed || declaredFilter) continue;
        out.push({
          file: rel, line: q.line, rule: "vector-filter-index",
          message:
            `${rel}:${q.line} filters on "${col}" alongside a similarity search, and no index covers it — ` +
            `the engine cannot pre-filter, so it either post-filters (fewer results than asked) or scores every match (A5)`,
        });
      }
    }
  }
  return out;
}

/** Scan a corpus for A4 and A5. */
export function scanVectorAccess(corpus, declaration) {
  return {
    findings: [
      ...metricMismatchFindings(corpus, declaration),
      ...dimensionFindings(corpus, declaration),
      ...probesFindings(corpus),
      ...filterIndexFindings(corpus, declaration),
    ],
    scanned: corpus.size,
  };
}
