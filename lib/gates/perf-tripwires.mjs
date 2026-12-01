/**
 * The CI-cheap tier (P30 phase 1): three tripwires that run on every commit.
 *
 * These are the checks that catch the two shapes of performance bug that a
 * benchmark never sees, because they are not about speed at all:
 *
 *   queryBudget — an N+1. The fixture that motivated the default issued 11 queries
 *                 at n=10 and 41 at n=40, so a FIXED ceiling catches the scaling
 *                 shape rather than the constant. A per-request budget that grows
 *                 with the request is not a budget.
 *   planScan    — a full table scan. A query that reads every row is correct and
 *                 fast on the developer's 200-row fixture, and is the thing that
 *                 falls over in production.
 *   load        — the shape of the curve, not one number. Sub-linear scaling means
 *                 a shared resource is saturating, and a single throughput figure
 *                 cannot say that.
 *
 * Each gate reads recorded evidence (see `perf-evidence.mjs`) and judges only the
 * scenarios that carry its field. A gate that examined nothing returns
 * `no-evidence`, never `pass`.
 */

import { noEvidence, perfVerdict, scannedIsPass } from "./perf-evidence.mjs";

/**
 * N+1 tripwire. `scan.queryBudgetPerRequest` is the ceiling.
 *
 * The budget is per REQUEST, and `queriesPerRequest` is already that number — the
 * fixture that set the default issued 11 queries for one request processing 10
 * items, and 41 for one request processing 40. Dividing by an item count would
 * turn the N+1 into a constant, which is the shape the fixed ceiling exists to
 * catch.
 */
export function queryBudgetGate(scenarios, { budget, scannedZeroIsPass = false } = {}) {
  const gate = "queryBudget";
  if (typeof budget !== "number" || !Number.isFinite(budget)) {
    return perfVerdict({ gate, verdict: "skipped", scanned: 0, reasons: ["no query budget resolved — the gate has nothing to compare against"] });
  }
  const judged = scenarios.filter((s) => typeof s.queriesPerRequest === "number");
  if (!judged.length) return noEvidence(gate, "queriesPerRequest");

  const findings = [];
  for (const s of judged) {
    if (s.queriesPerRequest > budget) {
      findings.push(`${s.scenario}: ${s.queriesPerRequest} queries for one request, above the budget of ${budget}`);
    }
  }
  const scanned = scannedIsPass(judged.length, { scannedZeroIsPass });
  if (!scanned.pass) return perfVerdict({ gate, verdict: "no-evidence", scanned: judged.length, reasons: [scanned.reason] });
  return perfVerdict({
    gate,
    verdict: findings.length ? "fail" : "pass",
    scanned: judged.length,
    findings,
    reasons: findings.length ? [] : [`${judged.length} scenario(s) within ${budget} queries per request`],
  });
}

/**
 * Full-scan tripwire. `scan.fullScanRows` is the row count above which a scan is
 * reported.
 *
 * The default is a starting value and says so in the parameter table: no fetched
 * source sets it, so it is labelled as a starting value rather than dressed up as
 * research. A project calibrates it to 1/10th of its largest table.
 */
export function planScanGate(scenarios, { threshold, scannedZeroIsPass = false } = {}) {
  const gate = "planScan";
  if (typeof threshold !== "number" || !Number.isFinite(threshold)) {
    return perfVerdict({ gate, verdict: "skipped", scanned: 0, reasons: ["no full-scan threshold resolved"] });
  }
  const judged = scenarios.filter((s) => typeof s.planRows === "number");
  if (!judged.length) return noEvidence(gate, "planRows");

  const findings = [];
  for (const s of judged) {
    if (s.planRows > threshold) {
      findings.push(`${s.scenario}: the plan reads ${s.planRows} rows, above the ${threshold}-row full-scan threshold`);
    }
  }
  const scanned = scannedIsPass(judged.length, { scannedZeroIsPass });
  if (!scanned.pass) return perfVerdict({ gate, verdict: "no-evidence", scanned: judged.length, reasons: [scanned.reason] });
  return perfVerdict({
    gate,
    verdict: findings.length ? "fail" : "pass",
    scanned: judged.length,
    findings,
    reasons: findings.length ? [] : [`${judged.length} scenario(s) below the ${threshold}-row scan threshold`],
  });
}

/**
 * Scalability. `scale.linearity` is the minimum throughput-per-load ratio before a
 * bottleneck is reported.
 *
 * The ratio is `min(throughput/load) / max(throughput/load)` across the load steps:
 * a system that scales linearly holds it near 1, and a system that plateaus drops
 * it toward 0. Fewer than three steps is not a curve — it is reported as scanned,
 * not as a pass, because two points always fit a line.
 */
export function loadGate(scenarios, { linearity, scannedZeroIsPass = false } = {}) {
  const gate = "load";
  if (typeof linearity !== "number" || !Number.isFinite(linearity)) {
    return perfVerdict({ gate, verdict: "skipped", scanned: 0, reasons: ["no linearity threshold resolved"] });
  }
  const judged = scenarios.filter((s) => Array.isArray(s.loadSteps) && s.loadSteps.length >= 3);
  const tooFew = scenarios.filter((s) => Array.isArray(s.loadSteps) && s.loadSteps.length > 0 && s.loadSteps.length < 3);
  if (!judged.length) {
    const why = tooFew.length
      ? `only ${tooFew.map((s) => `${s.scenario} (${s.loadSteps.length} step(s))`).join(", ")} — a curve needs at least three load steps, and two points always fit a line`
      : "no scenario carries loadSteps";
    return noEvidence(gate, why);
  }

  const findings = [];
  for (const s of judged) {
    const ratios = s.loadSteps.filter((p) => typeof p.load === "number" && p.load > 0 && typeof p.throughput === "number").map((p) => p.throughput / p.load);
    if (ratios.length < 3) continue;
    const min = Math.min(...ratios);
    const max = Math.max(...ratios);
    const slope = max === 0 ? 0 : min / max;
    if (slope < linearity) {
      findings.push(
        `${s.scenario}: throughput per unit load falls to ${(slope * 100).toFixed(0)}% of its best step (${slope.toFixed(3)} < ${linearity}) — a shared resource is saturating`,
      );
    }
  }
  const scanned = scannedIsPass(judged.length, { scannedZeroIsPass });
  if (!scanned.pass) return perfVerdict({ gate, verdict: "no-evidence", scanned: judged.length, reasons: [scanned.reason] });
  return perfVerdict({
    gate,
    verdict: findings.length ? "fail" : "pass",
    scanned: judged.length,
    findings,
    reasons: findings.length ? [] : [`${judged.length} scenario(s) scale at or above ${linearity}`],
  });
}
