/**
 * ADR-0014: a structure is a decision made for a named access pattern, and a
 * migration is expand, migrate, contract.
 * ADR-0014 governs this file: A12 — one module owns an entity's access.
 * A12 — one module owns an entity's access.
 *
 * An entity read and written from many modules cannot be reshaped safely: nobody
 * can see all the callers, so every migration is a guess. This is the architecture
 * half of A7 — an orphaned derived copy is a model defect, and an entity with no
 * owner is the reason the defect was possible.
 *
 * The check counts distinct files that touch an entity. "Many" is three: two is a
 * read and its writer, which is the normal shape; three is a conversation nobody
 * is moderating.
 *
 * Non-triggers, both declared rather than silent:
 *   - a migration or a seed script, which is not a caller;
 *   - a second owner named in `.asf/store.json` (`owners: [...]`), for the
 *     reporting module that legitimately reads everything.
 */
import { COLLECTION_RE, lineOf } from "./index-coverage.mjs";
import { sqlReads } from "./access-path.mjs";

/** Files that are not callers: migrations, seeds, fixtures, scripts. */
export const NON_CALLER_RE = /(?:^|\/)(?:migrations?|seeds?|fixtures?|scripts?|test|tests|__tests__)\//i;

/** How many distinct modules may touch one entity before it is a finding. */
export const MANY_MODULES = 3;

/** Every entity this file touches, with the line that touches it. */
export function entitiesTouched(text, rel) {
  const out = [];
  for (const m of text.matchAll(COLLECTION_RE)) out.push({ name: m[2], line: lineOf(text, m.index) });
  for (const r of sqlReads(text, rel)) out.push({ name: r.table, line: r.line });
  return out;
}

/** Fold the corpus into entity → files. */
export function entityOwners(corpus) {
  const owners = new Map();
  for (const [rel, text] of corpus) {
    if (NON_CALLER_RE.test(rel)) continue;
    for (const e of entitiesTouched(text, rel)) {
      if (!owners.has(e.name)) owners.set(e.name, []);
      const files = owners.get(e.name);
      if (!files.some((f) => f.file === rel)) files.push({ file: rel, line: e.line });
    }
  }
  return owners;
}

/** A12 — entities touched from many modules, unless a second owner is declared. */
export function ownershipFindings(corpus, declaration) {
  const declared = new Set();
  for (const s of declaration.stores) for (const o of s.owners || []) declared.add(o);
  const out = [];
  for (const [name, files] of entityOwners(corpus)) {
    if (files.length < MANY_MODULES || declared.has(name)) continue;
    out.push({
      file: files[0].file, line: files[0].line, rule: "entity-ownership",
      message:
        `"${name}" is touched from ${files.length} modules (${files.map((f) => f.file).join(", ")}) — ` +
        `no one can see all the callers, so no one can reshape it safely. ` +
        `Move its reads and writes behind one module, or declare the second owner in .asf/store.json (A12)`,
    });
  }
  return out;
}

/** Scan a corpus for A12. */
export function scanEntityOwnership(corpus, declaration) {
  return { findings: ownershipFindings(corpus, declaration), scanned: corpus.size };
}
