/**
 * ADR-0014: a structure is a decision made for a named access pattern, and a
 * migration is expand, migrate, contract.
 * ADR-0014 governs this file: A14 — idempotent, reversible, and it says where the
 * old rows went.
 * A14 — a migration is expand, migrate, contract, and it declares what happens to
 * existing data.
 *
 * A schema change and the code change that depends on it are separate steps.
 * Expand: add the new shape, write both. Migrate: backfill, verify. Contract:
 * remove the old shape only after no code reads it. A migration is idempotent,
 * reversible or carries a declared rollback, and every shape change says what
 * happens to the rows that already exist.
 *
 * A migration that cannot be re-run, cannot be undone, and does not say where the
 * old data went is three findings, not one.
 *
 * Declarations, in the migration file:
 *   -- asf-migration: backfill <entity>.<column> from <source>
 *   -- asf-migration: discard <reason>
 *   -- asf-migration: rollback <how>
 */
import { lineOf } from "./index-coverage.mjs";

/** A migration file: under migrations/, or any .sql that changes a shape. */
export const MIGRATION_PATH_RE = /(?:^|\/)migrations?\//i;
/** A versioned file is a migration even outside migrations/: 001_init.sql, 2024-05-01_x.sql. */
export const VERSIONED_SQL_RE = /(?:^|\/)(?:\d{3,}[_-][\w-]+\.sql|\d{4}-\d{2}-\d{2}[_-][\w-]+\.sql)$/i;
export const SHAPE_CHANGE_RE = /\b(?:ALTER\s+TABLE|DROP\s+(?:TABLE|COLUMN|INDEX)|CREATE\s+TABLE|RENAME\s+(?:COLUMN|TABLE))\b/i;

/** Destructive operations, with what they destroy. */
export const DESTRUCTIVE_RE =
  /\bDROP\s+COLUMN\s+(?:IF\s+EXISTS\s+)?([A-Za-z_][A-Za-z0-9_]*)|DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([A-Za-z_][A-Za-z0-9_]*)|RENAME\s+COLUMN\s+([A-Za-z_][A-Za-z0-9_]*)\s+TO\s+([A-Za-z_][A-Za-z0-9_]*)/gi;

/** A NOT NULL column added without a default: existing rows have no value. */
export const NOT_NULL_NO_DEFAULT_RE =
  /\bADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][A-Za-z0-9_]*)\s+[^,;]*\bNOT\s+NULL\b(?![^,;]*\bDEFAULT\b)/gi;

/** Idempotence guards. */
export const CREATE_TABLE_RE = /\bCREATE\s+TABLE\s+(?!IF\s+NOT\s+EXISTS)([A-Za-z_][A-Za-z0-9_]*)/gi;
export const ADD_COLUMN_RE = /\bADD\s+COLUMN\s+(?!IF\s+NOT\s+EXISTS)([A-Za-z_][A-Za-z0-9_]*)/gi;

/** The declarations that make a destructive change legitimate. */
export const BACKFILL_RE = /asf-migration\s*:\s*backfill\s+([^\n]+)/i;
export const DISCARD_RE = /asf-migration\s*:\s*discard\s+([^\n]+)/i;
export const ROLLBACK_RE = /asf-migration\s*:\s*rollback\s+([^\n]+)/i;

/** Is this file a migration? */
export function isMigration(rel) {
  return MIGRATION_PATH_RE.test(rel) || VERSIONED_SQL_RE.test(rel);
}

/** Every name the non-migration code still references. */
export function liveNames(corpus) {
  const names = new Set();
  for (const [rel, text] of corpus) {
    if (isMigration(rel)) continue;
    for (const m of text.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\b/g)) names.add(m[1]);
  }
  return names;
}

/** A14a — a destructive change while code still reads the old shape. */
export function destructiveFindings(rel, text, live) {
  const out = [];
  for (const m of text.matchAll(DESTRUCTIVE_RE)) {
    const names = [m[1], m[2], m[3]].filter(Boolean);
    const stillUsed = names.filter((n) => live.has(n));
    if (stillUsed.length === 0) continue;
    if (DISCARD_RE.test(text)) continue;
    out.push({
      file: rel, line: lineOf(text, m.index), rule: "migration-destructive",
      message:
        `${rel}:${lineOf(text, m.index)} destroys {${stillUsed.join(", ")}} while code still references it — ` +
        `expand first (add the new shape, write both), migrate, then contract after the readers are gone. ` +
        `If the data is genuinely discarded, say so: \`-- asf-migration: discard <reason>\` (A14)`,
    });
  }
  return out;
}

/** A14b — a shape change that cannot be re-run. */
export function idempotenceFindings(rel, text) {
  const out = [];
  for (const re of [CREATE_TABLE_RE, ADD_COLUMN_RE]) {
    for (const m of text.matchAll(re)) {
      out.push({
        file: rel, line: lineOf(text, m.index), rule: "migration-idempotence",
        message:
          `${rel}:${lineOf(text, m.index)} creates ${m[1]} without an IF NOT EXISTS guard — ` +
          `a migration that cannot be re-run is a migration that fails on the second deploy (A14)`,
      });
    }
  }
  return out;
}

/** A14c — a NOT NULL column with no default and no backfill. */
export function backfillFindings(rel, text) {
  const out = [];
  for (const m of text.matchAll(NOT_NULL_NO_DEFAULT_RE)) {
    if (BACKFILL_RE.test(text)) continue;
    out.push({
      file: rel, line: lineOf(text, m.index), rule: "migration-backfill",
      message:
        `${rel}:${lineOf(text, m.index)} adds "${m[1]}" NOT NULL with no DEFAULT — existing rows have no value and the migration fails or writes a lie. ` +
        `Declare the backfill: \`-- asf-migration: backfill ${m[1]} from <source>\` (A14)`,
    });
  }
  return out;
}

/** A14d — a destructive change with no rollback. */
export function rollbackFindings(rel, text) {
  if (!DESTRUCTIVE_RE.test(text) || ROLLBACK_RE.test(text)) return [];
  return [{
    file: rel, line: 1, rule: "migration-rollback",
    message:
      `${rel} destroys a shape and declares no rollback — say how it is undone: \`-- asf-migration: rollback <how>\` (A14)`,
  }];
}

/** Scan a corpus for A14. */
export function scanMigrationSafety(corpus) {
  const live = liveNames(corpus);
  const findings = [];
  for (const [rel, text] of corpus) {
    if (!isMigration(rel)) continue;
    findings.push(...destructiveFindings(rel, text, live));
    findings.push(...idempotenceFindings(rel, text));
    findings.push(...backfillFindings(rel, text));
    findings.push(...rollbackFindings(rel, text));
  }
  return { findings, scanned: corpus.size };
}
