/**
 * ADR-0013: these rules are behavioural invariants over access paths, never product
 * rules — a driver name is a hint, an unclassifiable store is reported undeclared.
 * ADR-0013 governs this file: A6 is the partitioned family's instance of A2.
 * A6 — a query bounds the partition it scans.
 *
 * Wide-column and time-series stores are partitioned for a reason: a query that
 * names the partition key touches one partition, and a query that does not touches
 * all of them. Cassandra makes the cost explicit with `ALLOW FILTERING`, which is
 * the finding written down by the person who wrote it.
 *
 * The declaration supplies what the code cannot show: which column is the
 * partition key, and which one is time.
 */
import { lineOf } from "./index-coverage.mjs";
import { sqlReads } from "./access-path.mjs";

/** The escape hatch that turns a scan into a documented scan. */
export const ALLOW_FILTERING_RE = /\bALLOW\s+FILTERING\b/gi;

/** A6a — ALLOW FILTERING is a scan across partitions. */
export function allowFilteringFindings(corpus) {
  const out = [];
  for (const [rel, text] of corpus) {
    for (const m of text.matchAll(ALLOW_FILTERING_RE)) {
      out.push({
        file: rel, line: lineOf(text, m.index), rule: "partition-scan",
        message:
          `${rel}:${lineOf(text, m.index)} uses ALLOW FILTERING — the query scans every partition. ` +
          `Model the table around the query (partition key = the equality the query always has), or declare the scan as a maintenance job with a reason (A6)`,
      });
    }
  }
  return out;
}

/** A6b — a query on a partitioned entity that does not name the partition key. */
export function partitionKeyFindings(corpus, declaration) {
  const keys = declaration.stores.filter((s) => s.partitionKey);
  if (keys.length === 0) return [];
  const out = [];
  for (const [rel, text] of corpus) {
    for (const r of sqlReads(text, rel)) {
      const store = keys.find((s) => s.hot.includes(r.table) || s.cold.includes(r.table) || s.name === r.table);
      const key = store ? store.partitionKey : keys[0].partitionKey;
      if (r.fields.some((f) => f.name === key)) continue;
      out.push({
        file: rel, line: r.line, rule: "partition-key",
        message:
          `${rel}:${r.line} reads "${r.table}" without the partition key "${key}" — the query touches every partition. ` +
          `Add the partition key to the predicate, or declare the entity cold in .asf/store.json (A6)`,
      });
    }
  }
  return out;
}

/** A6c — a time-series query with no time range. */
export function timeRangeFindings(corpus, declaration) {
  const timeStores = declaration.stores.filter((s) => s.timeColumn);
  if (timeStores.length === 0) return [];
  const out = [];
  for (const [rel, text] of corpus) {
    for (const r of sqlReads(text, rel)) {
      const store = timeStores.find((s) => s.hot.includes(r.table) || s.cold.includes(r.table) || s.name === r.table);
      if (!store) continue;
      const hasRange = r.fields.some((f) => f.name === store.timeColumn && f.kind === "range");
      if (hasRange) continue;
      out.push({
        file: rel, line: r.line, rule: "time-range",
        message:
          `${rel}:${r.line} reads "${r.table}" with no range on "${store.timeColumn}" — a time-series read without a time bound scans the whole history. ` +
          `Add the range, or declare the entity cold in .asf/store.json (A6)`,
      });
    }
  }
  return out;
}

/** Scan a corpus for A6. */
export function scanPartitionAccess(corpus, declaration) {
  return {
    findings: [
      ...allowFilteringFindings(corpus),
      ...partitionKeyFindings(corpus, declaration),
      ...timeRangeFindings(corpus, declaration),
    ],
    scanned: corpus.size,
  };
}
