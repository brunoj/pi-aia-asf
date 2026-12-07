#!/usr/bin/env bash
# Mutation harness for the plan-assertion gate. Backups live in ~/.cache/asf-mut,
# never /tmp, and every restore is verified with cmp.
set -u
cd /home/brunoj/pi-aia-asf || exit 1
BK=~/.cache/asf-mut/p5
mkdir -p "$BK"
cp lib/code-health/plan-assertion.mjs lib/code-health/files.mjs lib/code-health/run.mjs "$BK"/

mutate() {
  local name="$1" file="$2" from="$3" to="$4"
  BACKUP="$BK/$(basename "$file")" node scripts/mutate.mjs "$file" "$from" "$to" || { echo "$name: PATTERN MISSING"; return 2; }
  ASF_IMPACT=health node test/harness.mjs "$PWD" test/test-plan-assertion.mjs > "/tmp/m-$name.log" 2>&1
  local st=$?
  echo "$name exit=$st fails=$(grep -c '^  FAIL' "/tmp/m-$name.log")"
  grep '^  FAIL' "/tmp/m-$name.log" | head -2
  cp "$BK/$(basename "$file")" "$file"
  cmp -s "$BK/$(basename "$file")" "$file" || echo "RESTORE MISMATCH $name"
}

mutate M1 lib/code-health/plan-assertion.mjs \
  'return ASSERT_RE.test(window) && PLAN_FIELD_RE.test(window);' \
  'return PLAN_FIELD_RE.test(window);'

mutate M2 lib/code-health/plan-assertion.mjs \
  '|\bstage\b/i;' \
  '|\bstage\b|\bexecutionStats\b/i;'

mutate M3 lib/code-health/plan-assertion.mjs \
  '!waived.has(c.name) && !plan.asserted.has(c.name)' \
  '!plan.asserted.has(c.name)'

mutate M4 lib/code-health/files.mjs \
  'if (includeTests) for (const d of ["test", "tests", "__tests__"]) dirs.delete(d);' \
  ''

mutate M5 lib/code-health/plan-assertion.mjs \
  '.filter((f) => TEST_FILE_RE.test(f));' \
  '.slice();'

mutate M6 lib/code-health/run.mjs \
  'if (assertions.total === 0) return "no test file found — nothing asserts a query plan";' \
  'if (assertions.total === 0) return undefined;'

echo "--- restored:"
for f in plan-assertion.mjs files.mjs run.mjs; do
  cmp -s "$BK/$f" "lib/code-health/$f" && echo "$f ok" || echo "$f MISMATCH"
done
