/**
 * ADR-0014: a structure is a decision made for a named access pattern, and a
 * migration is expand, migrate, contract.
 * ADR-0014 governs this file: A13 — drift is the re-tooling trigger.
 * A13 — the structure matches the access pattern, and re-tooling is triggered.
 *
 * Normalised or denormalised, embedded or referenced, materialised or computed:
 * the shape of the data is a decision made for a named access pattern, and it is
 * revisited when that pattern changes. A structure that no longer matches its
 * access pattern is a recorded re-tooling trigger, not a hope that someone notices.
 *
 * The incident behind this work had a structure that was correct when it was
 * written and wrong eighteen months later. Nothing in the factory asked whether
 * the shape still fit. The CPU asked instead.
 *
 * The declaration is a comment in the module that owns the entity:
 *
 *   // asf-structure: tickets = normalised; pattern: read by project_id, order by created_at
 *   // asf-structure: events = append-only; pattern: scan by time
 *
 * Two findings: an entity read with no recorded decision, and a declared pattern
 * whose fields no query uses — the shape outlived the access pattern it was chosen
 * for, which is exactly the re-tooling trigger.
 */
import { COLLECTION_RE, lineOf } from "./index-coverage.mjs";
import { sqlReads } from "./access-path.mjs";

/** `asf-structure: <entity> = <shape>; pattern: <pattern>` */
export const STRUCTURE_RE = /asf-structure\s*:\s*([\w.-]+)\s*=\s*([\w-]+)\s*;\s*pattern\s*:\s*([^\n]+)/g;

/** Shapes that have no access-pattern question: they are append and scan. */
export const PATTERNLESS_SHAPES = ["append-only", "log", "ledger"];

/** The field names a pattern mentions. */
export function patternFields(pattern) {
  return [...pattern.matchAll(/\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b/g)].map((m) => m[1]);
}

/** Every structure declaration in the corpus. */
export function structureDeclarations(corpus) {
  const out = [];
  for (const [rel, text] of corpus) {
    for (const m of text.matchAll(STRUCTURE_RE)) {
      out.push({ entity: m[1], shape: m[2], pattern: m[3].trim(), file: rel, line: lineOf(text, m.index) });
    }
  }
  return out;
}

/** The fields one file reads from an entity. */
function fieldsInFile({ text, rel, entity, fields }) {
  for (const m of text.matchAll(COLLECTION_RE)) {
    if (m[2] !== entity) continue;
    const window = text.slice(m.index, m.index + 300);
    for (const f of window.matchAll(/["']?([a-z][a-z0-9]*(?:_[a-z0-9]+)+)["']?\s*:/g)) fields.add(f[1]);
  }
  for (const r of sqlReads(text, rel)) {
    if (r.table !== entity) continue;
    for (const f of r.fields) fields.add(f.name);
    for (const s of r.sort) fields.add(s);
  }
}

/** The fields the code actually reads from an entity. */
export function readFields(corpus, entity) {
  const fields = new Set();
  for (const [rel, text] of corpus) fieldsInFile({ text, rel, entity, fields });
  return fields;
}

/** Entities the code reads at all. */
export function readEntities(corpus) {
  const out = new Set();
  for (const [rel, text] of corpus) {
    for (const m of text.matchAll(COLLECTION_RE)) out.add(m[2]);
    for (const r of sqlReads(text, rel)) out.add(r.table);
  }
  return out;
}

/** A13 — a read entity with no recorded structure decision. */
export function missingDecisionFindings(corpus, declaration) {
  const declared = new Set(structureDeclarations(corpus).map((d) => d.entity));
  const cold = new Set();
  for (const s of declaration.stores) for (const c of s.cold) cold.add(c);
  const out = [];
  for (const name of readEntities(corpus)) {
    if (declared.has(name) || cold.has(name)) continue;
    out.push({
      file: ".asf/store.json", line: 1, rule: "structure-undecided",
      message:
        `"${name}" is read but no structure decision is recorded — add ` +
        `\`asf-structure: ${name} = <normalised|denormalised|embedded|materialised|append-only>; pattern: <the access pattern it serves>\` ` +
        `in the module that owns it. A shape nobody chose is a shape nobody can revisit (A13)`,
    });
  }
  return out;
}

/** A13 — a declared pattern no query uses: the shape outlived its access pattern. */
export function driftFindings(corpus) {
  const out = [];
  for (const d of structureDeclarations(corpus)) {
    if (PATTERNLESS_SHAPES.includes(d.shape)) continue;
    const wanted = patternFields(d.pattern);
    if (wanted.length === 0) continue;
    const actual = readFields(corpus, d.entity);
    const unused = wanted.filter((f) => !actual.has(f));
    if (unused.length === 0) continue;
    out.push({
      file: d.file, line: d.line, rule: "structure-drift",
      message:
        `"${d.entity}" is declared ${d.shape} for "${d.pattern}", but no query reads {${unused.join(", ")}} — ` +
        `the structure outlived the access pattern it was chosen for. Revisit the shape, or correct the declaration (A13)`,
    });
  }
  return out;
}

/** Scan a corpus for A13. */
export function scanStructureFit(corpus, declaration) {
  return {
    findings: [...missingDecisionFindings(corpus, declaration), ...driftFindings(corpus)],
    scanned: corpus.size,
  };
}
