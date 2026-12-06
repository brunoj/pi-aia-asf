/**
 * ADR-0013: these rules are behavioural invariants over access paths, never product
 * rules — a driver name is a hint, an unclassifiable store is reported undeclared.
 * ADR-0013 governs this file: A1-A3 are asked of every family, not of one driver.
 * The A1–A3 scan: turn the parsers into findings.
 *
 * Entities are named, not guessed: a document read is tied to the collection
 * handle it was called on, a SQL read to its FROM table, and an index to the
 * collection handle or registry key it was declared under. An index that cannot
 * be tied to an entity is not evidence for or against it.
 */
import { COLLECTION_RE, lineOf } from "./index-coverage.mjs";
import {
  DOC_READ_RE, docIndexKeys, sqlReads, sqlIndexKeys,
  keyPrefixCovers, isUnbounded, scopeLeads, braceBody, parseDocFields,
} from "./access-path.mjs";
import { scopeInjectionIn } from "./store-declaration.mjs";

/** A registry entry: `name: [` whose block carries `key: { ... }`. */
const REGISTRY_ENTRY_RE = /^\s*["']?([A-Za-z0-9_.:-]+)["']?\s*:\s*\[/;

/** Document reads, each tied to the collection handle it was called on. */
export function docReadsNamed(text) {
  const out = [];
  for (const m of text.matchAll(COLLECTION_RE)) {
    const window = text.slice(m.index, m.index + 400);
    const read = DOC_READ_RE.exec(window);
    DOC_READ_RE.lastIndex = 0;
    if (!read) continue;
    const brace = window.indexOf("{", read.index + read[0].length);
    const fields = brace >= 0 && brace - read.index < 60 ? parseDocFields(braceBody(window, brace)) : [];
    const sortAt = window.indexOf(".sort(");
    const sort = sortAt >= 0 ? parseDocFields(braceBody(window, window.indexOf("{", sortAt))).map((f) => f.name) : [];
    out.push({ collection: m[2], method: read[1], line: lineOf(text, m.index), fields, sort });
  }
  return out;
}

/** Document indexes, each tied to a collection handle or a registry key. */
export function docIndexesNamed(text) {
  const out = [];
  for (const idx of docIndexKeys(text)) {
    const handle = nearestCollection(text, idx.line);
    if (handle) out.push({ entity: handle, keys: idx.keys, line: idx.line, kind: "doc" });
  }
  for (const line of text.split("\n")) {
    const m = REGISTRY_ENTRY_RE.exec(line);
    if (!m) continue;
    const at = text.indexOf(line);
    const block = text.slice(at, at + 600);
    const keyAt = block.indexOf("key:");
    if (keyAt < 0) continue;
    const keys = parseDocFields(braceBody(block, block.indexOf("{", keyAt))).map((f) => f.name);
    if (keys.length) out.push({ entity: m[1], keys, line: lineOf(text, at), kind: "doc" });
  }
  return out;
}

/** The collection handle declared before this line, if any. */
function nearestCollection(text, line) {
  const before = text.split("\n").slice(0, line).join("\n");
  const all = [...before.matchAll(COLLECTION_RE)];
  return all.length ? all[all.length - 1][2] : null;
}

/** Fold one file into the entity map. */
function foldFile(entities, rel, text) {
  // A wrapper that injects a field makes it part of every query's equality set.
  // Without this, A2 would demand an index that leads with the read's literal
  // fields and reject the correct index that leads with the scope field.
  const scope = scopeInjectionIn(text);
  for (const r of docReadsNamed(text)) addRead(entities, { name: r.collection, kind: "doc", rel, read: withScope(r, scope) });
  for (const r of sqlReads(text, rel)) addRead(entities, { name: r.table, kind: "sql", rel, read: withScope(r, scope) });
  for (const i of docIndexesNamed(text)) addIndex(entities, i.entity, i.keys);
  for (const i of sqlIndexKeys(text)) addIndex(entities, i.table, i.keys);
}

function withScope(read, scope) {
  if (!scope || read.fields.some((f) => f.name === scope)) return read;
  return { ...read, fields: [...read.fields, { name: scope, kind: "eq" }], scope };
}

function addRead(entities, { name, kind, rel, read }) {
  const e = entity(entities, name, kind);
  e.reads.push({ ...read, file: rel });
}

function addIndex(entities, name, keys) {
  const e = entity(entities, name, "doc");
  e.indexes.push(keys);
}

function entity(entities, name, kind) {
  if (!entities.has(name)) entities.set(name, { name, kind, reads: [], indexes: [] });
  return entities.get(name);
}

/** Is this entity declared cold, with a reason? */
function isCold(name, declaration) {
  return declaration.stores.some((s) => s.cold.includes(name));
}

/** A1 — a read with no predicate is a scan. */
export function unboundedFindings(entities, declaration) {
  const out = [];
  for (const e of entities.values()) {
    if (isCold(e.name, declaration)) continue;
    for (const r of e.reads) {
      if (!isUnbounded(r)) continue;
      out.push({
        file: r.file, line: r.line, rule: "unbounded-read",
        message:
          `"${e.name}" is read with no predicate (${r.file}:${r.line}) — that is a full scan of an entity that grows. ` +
          `Add a predicate the store can serve, or declare "${e.name}" cold in .asf/store.json with a reason (A1)`,
      });
    }
  }
  return out;
}

/** A2 — the key's leading components are the query's equality components. */
export function keyPrefixFindings(entities, declaration) {
  const out = [];
  for (const e of entities.values()) {
    if (isCold(e.name, declaration) || e.indexes.length === 0) continue;
    for (const r of e.reads) {
      if (isUnbounded(r) || r.fields.length === 0) continue;
      // A key that omits the injected scope field is A3's finding, not A2's:
      // reporting the same defect twice makes the report look worse than the code.
      if (r.scope && e.indexes.every((keys) => keys[0] !== r.scope)) continue;
      if (e.indexes.some((keys) => keyPrefixCovers(keys, r))) continue;
      const eq = r.fields.filter((f) => f.kind === "eq").map((f) => f.name).join(", ");
      out.push({
        file: r.file, line: r.line, rule: "key-prefix",
        message:
          `"${e.name}" is read by equality on {${eq}} but no index leads with those keys — ` +
          `the indexes are ${e.indexes.map((k) => `{${k.join(", ")}}`).join(" and ")}. ` +
          `Equality keys lead, then sort, then range (A2, ESR); a key that omits an equality field cannot serve the query`,
      });
    }
  }
  return out;
}

/** A3 — a field injected by a wrapper must lead every key on the entities it touches. */
export function scopeFindings(corpus, entities, declaration) {
  const out = [];
  for (const [rel, text] of corpus) {
    const injected = scopeInjectionIn(text);
    if (!injected) continue;
    const scope = injected;
    const touched = docReadsNamed(text).map((r) => r.collection);
    for (const name of touched) {
      const e = entities.get(name);
      if (!e) continue;
      for (const keys of e.indexes) {
        if (scopeLeads(keys, scope)) continue;
        out.push({
          file: rel, line: 1, rule: "scope-not-leading",
          message:
            `"${rel}" injects "${scope}" into every predicate on "${name}", but the index {${keys.join(", ")}} does not lead with it — ` +
            `the index is correct for the code that was written and wrong for the query that is sent. ` +
            `Put "${scope}" first (A3), or declare the field in .asf/store.json if the wrapper is not a scope`,
        });
      }
    }
  }
  return out;
}

/** Scan a corpus for A1–A3. */
export function scanAccessPath({ corpus, declaration }) {
  const entities = new Map();
  for (const [rel, text] of corpus) foldFile(entities, rel, text);
  const findings = [
    ...unboundedFindings(entities, declaration),
    ...keyPrefixFindings(entities, declaration),
    ...scopeFindings(corpus, entities, declaration),
  ];
  return { entities: [...entities.values()], findings, scanned: corpus.size };
}
