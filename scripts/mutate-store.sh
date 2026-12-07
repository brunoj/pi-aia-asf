#!/usr/bin/env bash
# Mutation harness for the store-discipline rules (A4-A6, A11-A14).
# Backups live in ~/.cache/asf-mut, never /tmp, and every restore is verified with cmp.
set -u
cd /home/brunoj/pi-aia-asf || exit 1
BK=~/.cache/asf-mut/store
mkdir -p "$BK"
FILES="lib/code-health/query-discipline.mjs lib/code-health/entity-ownership.mjs lib/code-health/structure-fit.mjs lib/code-health/migration-safety.mjs lib/code-health/access-path-vector.mjs lib/code-health/access-path-partition.mjs lib/code-health/store-family.mjs lib/code-health/query-scope.mjs lib/code-health/store-runners.mjs lib/code-health/rules.mjs lib/code-health/report.mjs lib/code-health/run.mjs lib/code-health/waivers.mjs skills/aia-asf/SKILL.md"
for f in $FILES; do cp "$f" "$BK/"; done

mutate() {
  local name="$1" file="$2" from="$3" to="$4" suite="${5:-test/test-store-discipline.mjs}"
  BACKUP="$BK/$(basename "$file")" node scripts/mutate.mjs "$file" "$from" "$to" || { echo "$name: PATTERN MISSING"; return 2; }
  ASF_IMPACT=store node test/harness.mjs "$PWD" "$suite" > "/tmp/ms-$name.log" 2>&1
  local st=$?
  echo "$name exit=$st fails=$(grep -c '^  FAIL' "/tmp/ms-$name.log")"
  grep '^  FAIL' "/tmp/ms-$name.log" | head -2
  cp "$BK/$(basename "$file")" "$file"
  cmp -s "$BK/$(basename "$file")" "$file" || echo "RESTORE MISMATCH $name"
}

# A11: N+1 is a query inside a loop over rows.
mutate M1 lib/code-health/query-discipline.mjs \
  'if (!RESULT_SET_RE.test(source) && !QUERY_CALL_RE.test(source)) continue;' \
  'if (false) continue;'

# A11: SELECT * with LIMIT 1 is a non-trigger.
mutate M2 lib/code-health/query-scope.mjs \
  'if (/\bLIMIT\s+1\b/i.test(stmt)) return true;' \
  'if (false) return true;'

# A12: an entity touched from three modules is a finding.
mutate M3 lib/code-health/entity-ownership.mjs \
  'export const MANY_MODULES = 3;' \
  'export const MANY_MODULES = 99;'

# A13: a declared pattern whose fields nobody reads is the re-tooling trigger.
mutate M4 lib/code-health/structure-fit.mjs \
  'if (unused.length === 0) continue;' \
  'continue;'

# A14: a migration that cannot be re-run is a finding.
mutate M5 lib/code-health/migration-safety.mjs \
  'for (const re of [CREATE_TABLE_RE, ADD_COLUMN_RE]) {' \
  'for (const re of []) {'

# A4: the metric must match the index.
mutate M6 lib/code-health/access-path-vector.mjs \
  'if (forTable.some((i) => i.metric === q.metric)) continue;' \
  'continue;'

# A6: ALLOW FILTERING is a scan of every partition.
mutate M7 lib/code-health/access-path-partition.mjs \
  'for (const m of text.matchAll(ALLOW_FILTERING_RE)) {' \
  'for (const m of []) {'

# The classifier must report ambiguity, not guess.
mutate M8 lib/code-health/store-family.mjs \
  'export const MIN_MARGIN = 2;' \
  'export const MIN_MARGIN = 0;' \
  test/test-store-families.mjs

# --- A11 scope: the non-triggers that make the rule usable ---

# R9: the loop body is brace-matched, not a 600-character window.
mutate M9 lib/code-health/query-discipline.mjs \
  'if (!QUERY_CALL_RE.test(bodyAfter(text, loop.bodyStart))) continue;' \
  'if (!QUERY_CALL_RE.test(text.slice(loop.bodyStart, loop.bodyStart + 600))) continue;'

# R10: `.find(` on an array is not a store call; the argument decides.
mutate M10 lib/code-health/query-discipline.mjs \
  '|\.find\s*\(\s*["'"'"'`{]|' \
  '|\.find\s*\(|'

# R11: a subquery is part of one statement, not a round trip of its own.
mutate M11 lib/code-health/query-discipline.mjs \
  'export const SUBQUERY_RE = /EXISTS\s*\(\s*$|IN\s*\(\s*$|=\s*\(\s*$/i;' \
  'export const SUBQUERY_RE = /$^/i;'

# R12: two implementations of one interface are two units of work.
mutate M12 lib/code-health/query-discipline.mjs \
  'const id = `${scopeOf(classes, q.index)}|${scopeOf(spans, q.index)}|${q.key}`;' \
  'const id = `${scopeOf(spans, q.index)}|${q.key}`;'

# R13: a one-row lookup is not a projection problem.
mutate M13 lib/code-health/query-discipline.mjs \
  'if (oneRow(stmt)) continue;' \
  'if (false) continue;'

# R13: a top-level OR defeats the key equality.
mutate M14 lib/code-health/query-scope.mjs \
  'hasTopLevelOr(where[1])' \
  'false'

# R13: a single-row accessor carries one row.
mutate M15 lib/code-health/query-discipline.mjs \
  'if (SINGLE_ROW_CALL_RE.test(text.slice(offset + sql.length + 1, offset + sql.length + 40))) continue;' \
  'if (false) continue;'

# --- the audit's own invariants: each one must fail when the thing it checks breaks ---

# R1: a metric with no runner is an error, not a silent zero.
mutate M16 lib/code-health/run.mjs \
  '  "asf-query": runQueryDiscipline,' \
  '' \
  test/test-store-audit.mjs

# R2: a metric that reads an empty corpus reports zero, which reads as clean.
mutate M17 lib/code-health/store-runners.mjs \
  'opts.corpus || (await readCorpus(root, files, { readFile: opts.readFile, limit: opts.indexLimit }))' \
  'opts.corpus || new Map()' \
  test/test-store-audit.mjs

# R3: a rule emitted but not registered is a finding no standard backs.
mutate M18 lib/code-health/rules.mjs \
  '  "select-star": { invariant: "A11", standard: "06k", metric: "queryDiscipline" },' \
  '' \
  test/test-store-audit.mjs

# R4: a rule registered but never emitted means the registry drifted from the code.
mutate M19 lib/code-health/query-discipline.mjs \
  'rule: "select-star"' \
  'rule: "select-star-renamed"' \
  test/test-store-audit.mjs

# R6: a metric with no label renders a shrug.
mutate M20 lib/code-health/report.mjs \
  '  if (key === "queryDiscipline") return `${value} query-discipline violation(s)`;' \
  '' \
  test/test-store-audit.mjs

# The DoD must name every level the gate measures.
mutate M21 skills/aia-asf/SKILL.md \
  'ownership, structure and migration levels pass' \
  'ownership and structure levels pass' \
  test/test-store-audit.mjs

# A7: a derived copy with no deletion path is an orphan.
mutate M22 lib/code-health/store-family.mjs \
  'if (texts.some((t) => DERIVED_DELETE_RE.test(t))) continue;' \
  '' \
  test/test-store-families.mjs

# The settlement gate must require every level the metric registry plans.
mutate M23 lib/code-health/rules.mjs \
  '  "accessPathShape", "queryDiscipline", "entityOwnership", "structureFit", "migrationSafety",' \
  '  "accessPathShape",' \
  test/test-store-audit.mjs

# A waiver that is not applied is a rule with no escape hatch.
mutate M24 lib/code-health/waivers.mjs \
  '    if (w) waived.push({ ...f, reason: w.reason });' \
  '    if (w) kept.push(f);' \
  test/test-store-discipline.mjs
