/**
 * Debt vs regression — the health gate's baseline rule.
 *
 * Absolute health is the goal. But a project that already has 1,144 violations
 * cannot close a run by fixing a ticket that added none: the gate measures the
 * whole tree, so the ticket inherited every one of them, and the run looped
 * forever. Measured on 2026-12-15 in a Betamaxx session: one run open for ten
 * days, 12 failing metrics, ~1,144 violations, steered three times to "refactor
 * the flagged code" for a ticket that touched two files, then parked because
 * ASF could not tell whether the debt was this run's work or inherited.
 *
 * The distinction the gate was missing is the one it already makes for tests: a
 * red suite is debt when the baseline was red too, and a regression when it was
 * not (`failuresInheritedFromBaseline` in `lib/gates/ledger-facts.mjs`). Health
 * gets the same rule, at the metric level, against `.asf/code-health-baseline.json`.
 *
 *   debt      — a violation the baseline already recorded. Reported, never blocking.
 *   blocking  — a metric that got worse than the baseline, or that failed with no
 *               baseline to excuse it. This is the run's regression.
 *
 * The ratchet only ever tightens: paying debt lowers the baseline, adding debt
 * never raises it. Otherwise today's regression becomes tomorrow's baseline and
 * the gate forgets it — which is how a ratchet stops being one.
 *
 * Pure: rows in, decision out. No IO, no clock (the caller passes `at`).
 *
 * ADR-0019 — past debt is reported, never a blocker, and the ratchet only tightens.
 */

/** A metric value as a number, or null when it is not one ("8.9%", "?", "—"). */
function numeric(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

/** The baseline's metrics as a Map, tolerating every shape a hand-edited file can take. */
function baselineMetrics(baseline) {
  const metrics = baseline && typeof baseline === "object" ? baseline.metrics : null;
  if (!metrics || typeof metrics !== "object") return new Map();
  const out = new Map();
  for (const [key, m] of Object.entries(metrics)) {
    if (!m || typeof m !== "object") continue;
    out.set(String(key), { value: m.value, status: String(m.status || "") });
  }
  return out;
}

/**
 * Is this failing row worse than what the baseline recorded?
 *
 * No baseline entry is NOT worse: a project measured for the first time has all
 * debt, and treating its first measurement as a regression would make every legacy
 * project's first run unclosable.
 *
 * Both numbers present: worse when the count grew. Either number missing: worse
 * only when the baseline was not already failing — a metric that used to pass and
 * can no longer be measured is a regression, not debt.
 */
function isWorse(row, prev) {
  if (!prev) return false;
  const cur = numeric(row.value);
  const prevNum = numeric(prev.value);
  if (cur !== null && prevNum !== null) return cur > prevNum;
  return prev.status !== "fail";
}

/**
 * Classify one row: an error, a regression, inherited debt, or nothing.
 *
 * Its own function because the loop that calls it was the most nested thing in the
 * module and tripped the complexity metric ASF enforces on everyone else.
 */
function classifyRow(row, base) {
  if (!row || typeof row !== "object") return null;
  if (row.status === "error") return { kind: "errors", row };
  if (row.status !== "fail") return null;
  const prev = base.get(String(row.key));
  const inherited = !isWorse(row, prev);
  return { kind: inherited ? "debt" : "blocking", row: { ...row, inherited, baselineValue: prev ? prev.value : null } };
}

/**
 * Split the gate's failing rows into inherited debt and this run's regressions.
 *
 * A failing metric with no baseline entry is DEBT, not a regression: a project
 * measured for the first time has all debt, and the act of recording the baseline
 * is what turns it into debt. Treating it as blocking would make the first
 * measurement of any legacy project an unclosable run.
 */
export function splitDebt(rows, baseline) {
  const base = baselineMetrics(baseline);
  const out = { blocking: [], debt: [], errors: [] };
  for (const row of Array.isArray(rows) ? rows : []) {
    const classified = classifyRow(row, base);
    if (classified) out[classified.kind].push(classified.row);
  }
  return out;
}

/**
 * The baseline after this measurement — lower only.
 *
 * A metric that improved records the improvement, so debt that is paid stays paid.
 * A metric that got worse keeps the old value, so the regression is still visible
 * on the next measurement instead of being absorbed into a new baseline.
 */
export function ratchetBaseline(baseline, rows, { at = "" } = {}) {
  const base = baselineMetrics(baseline);
  const metrics = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || (row.status !== "pass" && row.status !== "fail")) continue;
    const key = String(row.key);
    const prev = base.get(key);
    const cur = numeric(row.value);
    const prevNum = prev ? numeric(prev.value) : null;
    const keepPrev = !!prev && (prevNum === null || cur === null || cur >= prevNum);
    metrics[key] = keepPrev ? { value: prev.value, status: prev.status } : { value: row.value, status: row.status };
  }
  // A metric that stopped running keeps its last recorded value: dropping it would
  // make a metric that no longer measures look like debt that was paid.
  for (const [key, m] of base) if (!(key in metrics)) metrics[key] = { value: m.value, status: m.status };
  return { generatedAt: at, metrics };
}

/** One metric's heading plus the points that fix it. */
function metricLines(row, maxPerMetric) {
  const lines = [`  ${row.key}  ${row.value}  (${row.threshold || "threshold"})`];
  const details = Array.isArray(row.details) ? row.details : [];
  for (const d of details.slice(0, maxPerMetric)) lines.push(`    ${d}`);
  if (details.length > maxPerMetric) lines.push(`    …and ${details.length - maxPerMetric} more in this metric`);
  return lines;
}

/**
 * The full debt report: every failing metric, its count, and the points that fix
 * it — complete enough that "fix all debt" is a sufficient instruction.
 *
 * Returns "" when there is nothing to report, so a caller can treat a non-empty
 * string as "there is debt" without a second measurement.
 */
export function debtReport(rows, baseline, { maxPerMetric = 12 } = {}) {
  const { blocking, debt, errors } = splitDebt(rows, baseline);
  if (!blocking.length && !debt.length && !errors.length) return "";
  const lines = [];
  if (debt.length) {
    lines.push(
      `Code health debt — ${debt.length} metric(s) failing on violations the baseline already recorded. ` +
        `This is PAST debt: it does not block a run, and it is not this ticket's regression.`,
    );
    for (const row of debt) lines.push(...metricLines(row, maxPerMetric));
  }
  if (blocking.length) {
    if (lines.length) lines.push("");
    lines.push(`NEW since the baseline — ${blocking.length} metric(s) worse. This is a regression, and it blocks:`);
    for (const row of blocking) lines.push(...metricLines(row, maxPerMetric));
  }
  if (errors.length) {
    if (lines.length) lines.push("");
    lines.push(`Could not be measured — ${errors.length} metric(s): ${errors.map((r) => r.key).join(", ")}`);
  }
  lines.push("");
  lines.push(`To fix all of it, say "fix all debt" — the list above is the work.`);
  return lines.join("\n");
}

/** The counts a ledger entry carries, so the gate can judge without the report text. */
export function debtCounts(rows, baseline) {
  const { blocking, debt } = splitDebt(rows, baseline);
  return { blocking: blocking.length, debt: debt.length };
}
