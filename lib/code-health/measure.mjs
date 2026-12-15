/**
 * What a health verdict actually measured — the pure half.
 *
 * `scanned` is the number three readers must agree on: the ledger's
 * "examined nothing, not a pass" rule, the report's own `HEALTHY — N metric(s)
 * checked, M skipped` line, and the summary line the agent reads after the
 * report. It used to be `rows.length`, and `rows` counts every metric PLANNED —
 * including the ones that never ran because a tool was missing. So a project
 * where eight of nine metrics could not run was recorded as a nine-metric
 * audit, the ledger's zero-rule became unreachable, and the tool's summary
 * contradicted the report printed directly above it.
 *
 * The honest number already existed: `verdict()` returns `ran`, which counts
 * pass+fail and deliberately EXCLUDES error rows. Counting `status !==
 * "skipped"` instead would count errors as measured and put the three readers
 * back out of agreement — which is the bug this file exists to prevent.
 *
 * Pure and dependency-free on purpose: the recording glue lives beside the
 * ledger, and this is what the tests can pin without a harness.
 */

/**
 * Metrics actually measured. Skipped, disabled and error rows are NOT counted.
 *
 * Both spellings are accepted because the two objects that travel through this
 * file use different names for the same fact: the gate's verdict says `ran`,
 * the recorded ledger entry says `scanned`. A summary that read only one of them
 * would print "0 metric(s) measured" over an eight-metric audit — which is the
 * exact contradiction this module exists to prevent, so it is read from
 * whichever field the caller has.
 */
export function measuredMetrics(res) {
  if (Number.isFinite(res?.ran)) return Number(res.ran);
  if (Number.isFinite(res?.scanned)) return Number(res.scanned);
  return 0;
}

/** Metrics that were planned but never ran. */
export function skippedMetrics(res) {
  return Number.isFinite(res?.skipped) ? Number(res.skipped) : 0;
}

/**
 * The verdict, describing the CODE rather than the enforcement policy.
 *
 * Three readings had to be reconciled here, and the old two-line version got
 * two of them wrong:
 *
 *  - `exitCode === 1` is "fail" only when the gate is configured to block. A
 *    project that set `gate.mode: "warn"` got exitCode 0 over an unhealthy
 *    codebase and was recorded as "warn" — a policy switch silently changing
 *    the measurement, and the completion gate does not block on "warn". mode
 *    decides whether the CLI exits non-zero; it does not decide what the code
 *    is worth.
 *  - `healthy: false` is "fail" whatever the exit code says.
 *  - A gate that measured nothing (disabled, or no metric could run) is
 *    "not-measured", never "pass" and never a silent "warn".
 */
export function verdictOf(res) {
  if (res?.measured === false || res?.disabled === true) return "not-measured";
  if (res?.healthy === false || res?.exitCode === 1) return "fail";
  if (res?.healthy === true) return "pass";
  return "unknown";
}

/** The one wording, so no caller can invent a contradictory one. */
export function measureSummary(res, level) {
  const skipped = skippedMetrics(res);
  return `${measuredMetrics(res)} metric(s) measured${skipped ? `, ${skipped} skipped` : ""}, level ${level}`;
}

/**
 * The metric keys that did not produce a measurement, and why.
 *
 * `skipped` is a count, and a count cannot answer "did the model metric apply to
 * this project?". The delivery report asks exactly that — a persistence-free
 * project must render `not applicable`, not `not observed` — so the keys travel
 * with the verdict. Names, never a number: a number is what made the five
 * "never ran" reasons indistinguishable in the first place.
 */
export function skippedMetricKeys(res) {
  const rows = Array.isArray(res?.rows) ? res.rows : [];
  return rows.filter((r) => r && r.status !== "pass" && r.status !== "fail").map((r) => String(r.key));
}

/** The ledger entry: `scanned` is what ran, never what was planned. */
export function healthRunEntry(res, level) {
  const entry = { kind: "health-run", level, verdict: verdictOf(res), scanned: measuredMetrics(res) };
  const skippedKeys = skippedMetricKeys(res);
  if (skippedKeys.length) entry.skippedMetrics = skippedKeys;
  // The enforcement mode travels with the verdict so the completion gate can
  // honour a project's declared `gate.mode: "warn"` WITHOUT pretending the
  // code is healthy: the gap is reported instead of blocking, and the report
  // still says fail.
  const mode = res?.config?.gate?.mode;
  if (mode === "warn" || mode === "block") entry.mode = mode;
  // WHERE it measured. The ledger is one per process and a session can touch several
  // checkouts, so a verdict recorded against one must not be read as this run's.
  // This is the shape the 2,349-steer loop actually got stuck on: a verdict produced
  // by measuring `$HOME` was carried as the run's health fact.
  if (typeof res?.root === "string" && res.root) entry.root = res.root;
  // Debt vs regression. A verdict of `fail` over inherited debt is not this run's
  // gap: the project already had those violations when the baseline was recorded,
  // and a ticket that added none must be able to close. The counts travel with the
  // verdict so the completion gate can tell the two apart without re-measuring.
  if (Number.isFinite(res?.blocking)) entry.blocking = Number(res.blocking);
  if (Number.isFinite(res?.debt)) entry.debt = Number(res.debt);
  return entry;
}

/**
 * What the reader is told after a recording.
 *
 * A verdict over zero metrics is spelled out as not-a-pass: the failure mode
 * this guards against is an agent (or a human) reading a green-looking line that
 * summarised a measurement of nothing at all.
 */
export function recordLine(rec) {
  // What recording DID depends on the verdict. Saying "the health gap is now
  // closed" after a `fail` contradicted the gate one line later — a fail still
  // blocks (unless the project set gate.mode: warn) — and an agent told "closed"
  // while being steered "open" is exactly the confusion that feeds a loop.
  let effect;
  if (!rec.recorded) effect = `NOT recorded (${rec.error})`;
  else if (rec.verdict === "pass") effect = "recorded as evidence; the completion gate's health gap is now closed.";
  else if (rec.verdict === "fail" && rec.mode === "warn")
    effect = "recorded as evidence; gate.mode is warn, so this is reported, not blocking — the code is still not healthy.";
  else if (rec.verdict === "fail")
    effect = "recorded as evidence; a failing verdict does NOT close the health gap — fix the flagged code and measure again, or report it as unresolved.";
  else effect = "recorded as evidence; nothing was passed — it is reported as not measured, never as healthy.";
  const nothing = rec.scanned === 0
    ? " Nothing was actually measured — this is not a pass, and installing the " +
      "missing tools (or re-enabling the gate) is what closes this properly."
    : "";
  return `verdict: ${rec.verdict} (${measureSummary(rec, rec.level)}) — ${effect}${nothing}`;
}
