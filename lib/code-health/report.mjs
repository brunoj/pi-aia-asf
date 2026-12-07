/**
 * Code Health Gate — evaluation & reporting.
 *
 * Pure module: results + plans → rows + verdict; text formatting; diff against
 * a baseline. No IO.
 */

/** The shape every row carries, so a new row kind cannot forget a field. */
const baseRow = (plan, extra) => ({
  key: plan.key,
  level: plan.level,
  value: "—",
  threshold: plan.thresholdLabel,
  ...extra,
});

/**
 * A row for a metric that never got to speak. These are five different reasons the
 * gate has no opinion, and the distinction IS the report: a gate the project turned
 * off, one that does not apply to this language, a tool that is not installed, a
 * measurement that threw, and a rule the installed eslint does not know. Collapsing
 * them into one "skipped" is how a disabled gate started reading as a pass.
 */
function unevaluatedRow(plan, result) {
  if (plan.status === "disabled") return baseRow(plan, { status: "disabled", reason: plan.reason });
  if (plan.status === "skip-lang") return baseRow(plan, { status: "skipped", reason: plan.reason });
  if (plan.status === "skip-tool") return baseRow(plan, { status: "skipped", reason: plan.reason });
  if (result && result.error) return baseRow(plan, { value: "error", status: "error", reason: result.error });
  if (result && result.unavailable) {
    return baseRow(plan, { status: "skipped", reason: "rule not available in installed eslint" });
  }
  // A built-in metric can decide, from what it read, that it does not apply —
  // and it must say why. "Nothing found" and "nothing to find" are different
  // facts, and only the second one is a skip.
  if (result && result.skipReason) return baseRow(plan, { status: "skipped", reason: result.skipReason });
  return null;
}

/**
 * Where the violations are, so the report flags something the agent can open.
 *
 * A count with no location is a demand that cannot be acted on: the gate could say
 * "refactor the flagged code" while nothing named a file. Model findings and eslint
 * offenders share this channel for that reason (06b Rule 4).
 */
function rowDetails(plan, result) {
  if (Array.isArray(result.findings) && result.findings.length > 0) {
    return result.findings.map((f) => `${f.file}:${f.line}  ${f.rule} — ${f.message}`);
  }
  if (Array.isArray(result.offenders) && result.offenders.length > 0) {
    return result.offenders.map((o) => `${plan.key} at ${o}`);
  }
  return undefined;
}

/**
 * The findings a waiver excused, with the reason.
 *
 * A waiver nobody can see is indistinguishable from a rule that stopped working,
 * so the report prints it next to the findings it silenced.
 */
function waiverDetails(result) {
  if (!Array.isArray(result.waived) || result.waived.length === 0) return [];
  return result.waived.map((f) => `waived ${f.file}:${f.line}  ${f.rule} — ${f.reason}`);
}

/** Evaluate a metric result against its plan. */
export function evaluateRow(plan, result) {
  const unevaluated = unevaluatedRow(plan, result);
  if (unevaluated) return unevaluated;
  const value = result ? result.value : null;
  const failed = value === null || value === undefined
    ? true
    : (plan.compare || "value") === "violations"
      ? value > 0
      : value > plan.threshold;
  const row = baseRow(plan, {
    value: formatValue(plan.key, value),
    status: failed ? "fail" : "pass",
    reason: failed ? `value ${value} exceeds ${plan.thresholdLabel}` : "",
  });
  const details = result ? rowDetails(plan, result) : undefined;
  if (details) row.details = details;
  const excused = result ? waiverDetails(result) : [];
  if (excused.length) row.waived = excused;
  return row;
}

function formatValue(key, value) {
  if (value === null || value === undefined) return "?";
  if (key === "duplication") return `${value}%`;
  if (key === "circularDependencies") return `${value} cycle(s)`;
  if (key === "modelFindings") return `${value} finding(s)`;
  if (key === "indexCoverage") return `${value} unindexed collection(s)`;
  if (key === "planAssertion") return `${value} collection(s) read with no plan assertion`;
  if (key === "storeFamily") return `${value} store(s) with an ambiguous access model`;
  if (key === "accessPathShape") return `${value} access-path violation(s)`;
  if (key === "queryDiscipline") return `${value} query-discipline violation(s)`;
  if (key === "entityOwnership") return `${value} entity(ies) touched from many modules`;
  if (key === "structureFit") return `${value} structure decision(s) missing or drifted`;
  if (key === "migrationSafety") return `${value} unsafe migration(s)`;
  return String(value);
}

/** Aggregate rows into a verdict. */
export function verdict(rows, config) {
  const failures = rows.filter((r) => r.status === "fail");
  const errors = rows.filter((r) => r.status === "error");
  const skipped = rows.filter((r) => r.status === "skipped");
  const ran = rows.filter((r) => r.status === "pass" || r.status === "fail");
  const missingIsFailure = config?.missingTool === "fail" && skipped.length > 0;
  // A gate that ran nothing is not a healthy gate. `healthy` used to be true
  // when every metric was skipped (missingTool defaults to "warn"), so a
  // project with no toolchain, or no source at all, recorded a PASS — the
  // footnote said "examined nothing" while the verdict said pass. Nothing
  // measured is now its own answer, never a green tick.
  const healthy = failures.length === 0 && errors.length === 0 && !missingIsFailure && ran.length > 0;
  return { healthy, failures: failures.length, errors: errors.length, skipped: skipped.length, ran: ran.length };
}

/** Human-readable report. */
const STATUS_MARK = { fail: "✗", pass: "✓", error: "!", skipped: "–" };

function rowLine(row) {
  const mark = STATUS_MARK[row.status] || "·";
  const reason = row.reason ? "  (" + row.reason + ")" : "";
  return `${mark} ${row.level.padEnd(12)} ${row.key.padEnd(22)} ${String(row.value).padEnd(10)} ${row.threshold}${reason}`;
}

function detailLines(row) {
  const lines = [];
  if (Array.isArray(row.details) && row.details.length > 0) {
    const shown = row.details.slice(0, 12);
    lines.push(...shown.map((d) => `      ${d}`));
    if (row.details.length > shown.length) lines.push(`      … ${row.details.length - shown.length} more`);
  }
  // A waiver is printed even when the metric passes: it is the reason the count is
  // zero, and a reason nobody sees is a rule that looks like it stopped working.
  if (Array.isArray(row.waived) && row.waived.length > 0) {
    lines.push(...row.waived.slice(0, 6).map((d) => `      ${d}`));
  }
  return lines;
}

/** The last line: a verdict that never overstates what was actually measured. */
function verdictLine(v) {
  if (!v.healthy && v.ran === 0) {
    return `NOT MEASURED — no metric ran (${v.skipped} skipped${v.errors ? `, ${v.errors} errored` : ""}). A gate that measured nothing is not a pass.`;
  }
  if (v.healthy) return `HEALTHY — ${v.ran} metric(s) checked${v.skipped ? `, ${v.skipped} skipped` : ""}`;
  if (v.failures === 0 && v.errors === 0 && v.skipped > 0) {
    return `NOT healthy — ${v.skipped} metric(s) skipped (missingTool: "fail"). Install the tools or lower the bar.`;
  }
  return `${v.failures} violation(s), ${v.errors} error(s)${v.skipped ? `, ${v.skipped} skipped` : ""} — NOT healthy`;
}

export function formatReport(rows, config) {
  if (!config.enabled) return "Code Health Gate: disabled (enabled: false).";
  const lines = ["Code Health Gate report", "──────────────────────"];
  if (rows.length === 0) lines.push("(no metrics to run — no source files, or all levels disabled)");
  for (const row of rows) {
    lines.push(rowLine(row));
    lines.push(...detailLines(row));
  }
  lines.push("──────────────────────", verdictLine(verdict(rows, config)));
  return lines.join("\n");
}

/** Machine-readable report. */
export function jsonReport(rows, config) {
  return {
    enabled: config.enabled,
    generatedAt: new Date().toISOString(),
    rows: rows.map((r) => ({
      key: r.key,
      level: r.level,
      value: r.value,
      threshold: r.threshold,
      status: r.status,
      reason: r.reason || "",
      details: r.details || [],
    })),
    verdict: config.enabled ? verdict(rows, config) : { healthy: false, measured: false, failures: 0, errors: 0, skipped: 0, ran: 0 },
  };
}

/**
 * Diff the current rows against a baseline (previous report's rows).
 * Flags metrics that got WORSE: value increased (for max-threshold metrics),
 * or a metric that was pass and is now fail.
 */
export function diffRows(currentRows, baselineRows) {
  const byKey = new Map(baselineRows.map((r) => [r.key, r]));
  const changes = [];
  for (const row of currentRows) {
    if (row.status !== "pass" && row.status !== "fail") continue;
    const prev = byKey.get(row.key);
    if (!prev) {
      changes.push({ key: row.key, change: "new", detail: `new metric: ${row.value}` });
      continue;
    }
    const prevNum = numeric(prev.value);
    const curNum = numeric(row.value);
    if (prevNum !== null && curNum !== null) {
      if (curNum > prevNum) {
        changes.push({ key: row.key, change: "worse", detail: `${prev.value} → ${row.value}` });
      }
    } else if (prev.status === "pass" && row.status === "fail") {
      changes.push({ key: row.key, change: "worse", detail: `${prev.value} → ${row.value}` });
    }
  }
  return changes;
}

function numeric(value) {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return null;
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

/** Baseline payload (committed .asf-code-health-baseline.json). */
export function baselinePayload(rows) {
  return {
    generatedAt: new Date().toISOString(),
    metrics: Object.fromEntries(
      rows
        .filter((r) => r.status === "pass" || r.status === "fail")
        .map((r) => [r.key, { value: r.value, status: r.status }]),
    ),
  };
}

/** Format a diff for display. */
export function formatDiff(changes) {
  if (changes.length === 0) return "No metric regressed since the baseline.";
  const lines = ["Metric regressions vs baseline:"];
  for (const c of changes) {
    lines.push(`  ✗ ${c.key}: ${c.change} (${c.detail})`);
  }
  return lines.join("\n");
}
