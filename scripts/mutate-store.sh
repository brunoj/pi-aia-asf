#!/usr/bin/env bash
# Mutation harness for the store-discipline rules (A4-A6, A11-A14).
# Backups live in ~/.cache/asf-mut, never /tmp, and every restore is verified with cmp.
set -u
cd /home/brunoj/pi-aia-asf || exit 1
BK=~/.cache/asf-mut/store
mkdir -p "$BK"
FILES="lib/code-health/query-discipline.mjs lib/code-health/entity-ownership.mjs lib/code-health/structure-fit.mjs lib/code-health/migration-safety.mjs lib/code-health/access-path-vector.mjs lib/code-health/access-path-partition.mjs lib/code-health/store-family.mjs"
for f in $FILES; do cp "$f" "$BK/"; done

mutate() {
  local name="$1" file="$2" from="$3" to="$4" suite="${5:-test/test-store-discipline.mjs}"
  BACKUP="$BK/$(basename "$file")" node /tmp/mut.mjs "$file" "$from" "$to" || { echo "$name: PATTERN MISSING"; return 2; }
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
mutate M2 lib/code-health/query-discipline.mjs \
  'if (/\bLIMIT\s+1\b/i.test(window) || /migration|seed/i.test(rel)) continue;' \
  'if (/migration|seed/i.test(rel)) continue;'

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
