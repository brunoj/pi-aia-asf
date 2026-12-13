#!/usr/bin/env bash
# The suite, in parallel, longest-first.
#
# Why a separate script rather than a flag: the serial runner is the reference a
# failure is reproduced against, and it stays readable. This one is the fast path
# for the inner loop, and it shares test/suites.txt so the two cannot drift.
#
# Two rules make parallelism safe here:
#   - every suite keeps its OWN process. Running suites in one process was tried
#     and breaks them: they mutate module-level state (DOD_ITEMS, PARAMS, the
#     ledger) and expect a fresh extension. Parallelism without isolation creates
#     new reliability problems rather than removing old ones.
#   - the harness gives every suite its own ASF_STATE_ROOT, so no two suites can
#     write the same run state.
#
# Ordering is longest-first (LPT): a parallel run finishes when its slowest shard
# does, so starting the long suites last leaves a tail of short ones with nothing
# to overlap. Durations come from the resume cache, recorded by run-all.sh.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
JOBS="${ASF_JOBS:-$(node "$ROOT/scripts/capacity.mjs" 2>/dev/null || nproc 2>/dev/null || echo 1)}"

node "$ROOT/scripts/preflight.mjs" || { echo "suite refused: preflight failed" >&2; exit 1; }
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

if [ -z "$RUN" ]; then
  echo "nothing to run — every suite is unchanged and already green"
  rm -f "$LEAK_SNAP"
  exit 0
fi

ORDERED=$(node "$HERE/resume.mjs" durations $RUN)
LOGDIR="$(mktemp -d)"
export HERE ROOT LOGDIR JOBS

echo "── $JOBS jobs, $(echo "$RUN" | wc -w) suites, longest first ──"
echo "$ORDERED" | xargs -P "$JOBS" -I{} bash -c '
  t={}
  # Bounded per 06b Rule 15, scaled by the job count: the bound is there to catch a
  # suite that HANGS, not to assert a speed. Under 4-way load a suite that takes 39 s
  # alone (code-health-ext spawns a real eslint) cannot finish in 120 s, and a timeout
  # is indistinguishable from a failure in the report — so the bound grows with the
  # contention it is competing against.
  limit=$(( 120 * JOBS ))
  [ "$t" = "test-health-tools.mjs" ] && limit=$(( 300 * JOBS ))
  [ "$t" = "test-code-health.mjs" ] && limit=$(( 300 * JOBS ))
  [ "$t" = "test-code-health-ext.mjs" ] && limit=$(( 300 * JOBS ))
  [ "$t" = "test-active-process.mjs" ] && limit=$(( 300 * JOBS ))
  timeout $limit node "$HERE/harness.mjs" "$ROOT" "$HERE/$t" > "$LOGDIR/$t.log" 2>&1
  echo $? > "$LOGDIR/$t.exit"
'

fail=0
for t in $RUN; do
  code=$(cat "$LOGDIR/$t.exit" 2>/dev/null || echo 1)
  if [ "$code" = "0" ]; then
    node "$HERE/resume.mjs" record "$t" 0 "$HASH" 0
    echo "  ok    $t"
  else
    fail=1
    node "$HERE/resume.mjs" record "$t" 1 "$HASH" 0
    echo "  FAIL  $t"
    echo "── $t ─────────────────────────────────────────"
    grep -E "^\s*FAIL|Error|Timeout|^exit" "$LOGDIR/$t.log" | head -20
    echo "  (exit $code; full log kept at $LOGDIR/$t.log)"
    echo ""
  fi
done

if ! node "$HERE/leaks.mjs" verify "$LEAK_SNAP"; then fail=1; fi
rm -f "$LEAK_SNAP"
[ $fail -eq 0 ] && rm -rf "$LOGDIR"

[ $fail -eq 0 ] && echo "ALL SUITES PASSED" || echo "SUITE FAILURES"
exit $fail
