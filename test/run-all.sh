#!/usr/bin/env bash
# Runs the full pi-aia-asf test suite against the real extension + skill text.
#
# Three things happen before the first suite runs, because each of them used to
# be discovered AFTER 340 seconds of testing:
#   - preflight: is there disk, inodes, a clean tree, an npm login? A full /tmp
#     failed a release twice with "Unknown system error -122", which reads as a
#     release bug and cost a full suite re-run each time to rule out.
#   - resume: if the repo is byte-identical to the last green run, the suites that
#     already passed do not run again. ASF_RESUME=0 forces a full run.
#   - leak snapshot: a suite that leaves temp dirs behind is a suite failure, not
#     a surprise a week later.
#
# --targeted runs only the suites that reference the changed files. It is for the
# iteration loop (edit, test, edit, test), where a full suite per edit is what
# produced 524 full runs in one session. It is recorded as a SUBSET and cannot
# satisfy the publish floor, which needs a full green — so a targeted run can never
# be mistaken for one. When the selector cannot prove the narrowing is safe it says
# FULL and the whole suite runs anyway.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"

node "$ROOT/scripts/preflight.mjs" || { echo "suite refused: preflight failed" >&2; exit 1; }

# A temp tree inside the project is not isolated: anything that resolves a path by
# walking up from it finds the real project, so a check can attest the wrong artifact and
# the suite passes or fails for a reason that has nothing to do with the code. Refusing
# here is the whole point — the alternative is a suite whose verdict depends on where
# TMPDIR happens to point.
node "$ROOT/scripts/temp-isolation.mjs" check --root "$ROOT" || { echo "suite refused: temp isolation" >&2; exit 1; }

"$HERE/setup.sh" >/dev/null || { echo "setup failed"; exit 1; }

LEAK_SNAP="$(mktemp)"
node "$HERE/leaks.mjs" snapshot > "$LEAK_SNAP"

SUITES=$(sed '/^$/d' "$HERE/suites.txt")
HASH=$(node "$HERE/resume.mjs" hash)
if [ "${ASF_RESUME:-1}" = "0" ]; then
  RUN="$SUITES"
else
  RUN=$(node "$HERE/resume.mjs" plan $SUITES)
fi

TARGETED=0
for arg in "$@"; do [ "$arg" = "--targeted" ] && TARGETED=1; done
if [ "$TARGETED" = "1" ]; then
  node "$HERE/select.mjs" --explain
  PICKED=$(node "$HERE/select.mjs")
  if [ "$PICKED" = "FULL" ]; then
    echo "selector cannot narrow safely — running the full suite"
  else
    RUN="$PICKED"
  fi
fi

fail=0
for t in $RUN; do
  echo "── $t ─────────────────────────────────────────"
  # Bounded per 06b Rule 15. Most are pure file/text assertions; the health
  # suite really spawns eslint/jscpd/madge on a fixture, so it gets more room.
  # The limit is measured, not guessed: 4x the suite's recorded cost, floor 120s. A fixed
  # 120s killed test-store-audit (36s idle) under load 16, and test-worktree measured 105s
  # — one busy machine from the same fate. The limit catches a HANG, and a hang is
  # infinite, so a multiple of the real cost catches it while leaving a loaded box room.
  limit=$(node "$HERE/resume.mjs" timeout "$t" 2>/dev/null || echo 120)
  started=$(date +%s%N)
  if timeout $limit node "$HERE/harness.mjs" "$ROOT" "$HERE/$t"; then
    code=0
  else
    code=1
    fail=1
  fi
  # The duration is recorded so the parallel runner can start the long suites
  # first instead of discovering them as a tail with nothing left to overlap.
  node "$HERE/resume.mjs" record "$t" "$code" "$HASH" $(( ($(date +%s%N) - started) / 1000000 ))
  echo ""
done

# A leak is a suite failure: it is the same defect that broke the release.
if ! node "$HERE/leaks.mjs" verify "$LEAK_SNAP"; then fail=1; fi
rm -f "$LEAK_SNAP"

[ $fail -eq 0 ] && echo "ALL SUITES PASSED" || echo "SUITE FAILURES"
exit $fail
