/**
 * Performance placement (P34) and the declared target (P33).
 *
 * **Placement.** A performance check belongs in one of two tiers, and the tier is
 * the deliverable: a check that runs on every commit must cost seconds, and a check
 * that costs minutes belongs on a schedule. The failure this prevents is a deep
 * soak test drifting into the per-commit path until developers switch the whole
 * thing off — which is worse than never having had it.
 *
 *   perf.cheapBudgetSeconds      the per-commit tier's wall-clock budget
 *   perf.scheduledBudgetSeconds  the scheduled deep tier's wall-clock budget
 *
 * A scenario declares its tier; the gate charges its `durationSeconds` against that
 * tier's budget. A scenario that declares no tier is reported, because a check whose
 * placement is unknown is a check nobody knows when it runs.
 *
 * **Target.** `perf.target` is the one parameter that must NOT have a default. A
 * latency target is a product decision, and a number ASF invented would be a
 * fabricated specification. With nobody having declared a target the verdict is the
 * literal string `no-default: needs a declared target` — never a silent pass, and
 * never a number ASF made up.
 */

import { noEvidence, perfVerdict, scannedIsPass } from "./perf-evidence.mjs";

export const TIERS = ["cheap", "deep"];

/**
 * Charge each scenario's duration against the budget of the tier it declares.
 */
export function placementGate(
  scenarios,
  { cheapBudgetSeconds, scheduledBudgetSeconds, scannedZeroIsPass = false } = {},
) {
  const gate = "perf-placement";
  const budgets = { cheap: cheapBudgetSeconds, deep: scheduledBudgetSeconds };
  const judged = scenarios.filter((s) => typeof s.durationSeconds === "number");
  if (!judged.length) return noEvidence(gate, "durationSeconds");

  const findings = [];
  let charged = 0;
  for (const s of judged) {
    const tier = s.tier;
    if (!TIERS.includes(tier)) {
      findings.push(`${s.scenario}: declares no tier (${JSON.stringify(tier)}) — a check whose placement is unknown is a check nobody knows when it runs`);
      continue;
    }
    const budget = budgets[tier];
    if (typeof budget !== "number" || !Number.isFinite(budget)) {
      findings.push(`${s.scenario}: tier "${tier}" has no resolved budget`);
      continue;
    }
    charged++;
    if (s.durationSeconds > budget) {
      findings.push(
        `${s.scenario}: ${s.durationSeconds}s in the ${tier} tier, above its ${budget}s budget — move it to the other tier or make it cheaper`,
      );
    }
  }

  const scanned = scannedIsPass(charged, { scannedZeroIsPass });
  if (!scanned.pass) {
    return perfVerdict({ gate, verdict: "no-evidence", scanned: charged, findings, reasons: [scanned.reason] });
  }
  return perfVerdict({
    gate,
    verdict: findings.length ? "fail" : "pass",
    scanned: charged,
    findings,
    reasons: findings.length ? [] : [`${charged} scenario(s) within their tier budgets (cheap ${cheapBudgetSeconds}s, deep ${scheduledBudgetSeconds}s)`],
  });
}

/**
 * The declared target a claim is judged against.
 *
 * The claim's own `target` wins — it is the most specific declaration. Only when it
 * is absent does `perf.target` apply, and when both are absent the answer is the
 * literal string, not a pass and not an invented number.
 */
export function resolveTarget(claim, { target } = {}) {
  const own = claim && typeof claim.target === "string" ? claim.target.trim() : "";
  if (own) return { target: own, origin: "claim", ok: true };
  const declared = typeof target === "string" ? target.trim() : "";
  if (declared) return { target: declared, origin: "perf.target", ok: true };
  return {
    target: null,
    origin: "no-default",
    ok: false,
    verdict: "no-default: needs a declared target",
    reason:
      "no target is declared — a latency or throughput target is a product decision, and a number ASF invented would be a fabricated specification",
  };
}

/**
 * Judge recorded scenarios against their targets.
 *
 * Only scenarios that carry a `measured` object are judged: a scenario with a
 * target and no measurement is reported as unmeasured, not as met.
 */
export function targetGate(scenarios, { target, scannedZeroIsPass = false } = {}) {
  const gate = "perf.target";
  const judged = scenarios.filter((s) => s.measured && typeof s.measured === "object");
  const targeted = scenarios.filter((s) => s.target || target);
  if (!judged.length) {
    if (!targeted.length) return noEvidence(gate, "target");
    return perfVerdict({
      gate,
      verdict: "no-evidence",
      scanned: 0,
      reasons: [`${targeted.length} scenario(s) declare a target but none carries a measurement — a target with no measurement is not met, it is unmeasured`],
    });
  }

  const findings = [];
  let met = 0;
  for (const s of judged) {
    const t = resolveTarget(s, { target });
    if (!t.ok) {
      findings.push(`${s.scenario}: ${t.verdict} — ${t.reason}`);
      continue;
    }
    const verdict = judgeAgainstTarget(s.measured, t.target);
    if (verdict === null) {
      findings.push(`${s.scenario}: target "${t.target}" is not a threshold this gate can read — state it as e.g. "p95 < 200ms"`);
      continue;
    }
    if (verdict) met++;
    else findings.push(`${s.scenario}: measured ${JSON.stringify(s.measured)} does not meet "${t.target}"`);
  }

  const scanned = scannedIsPass(met, { scannedZeroIsPass });
  if (!scanned.pass) {
    return perfVerdict({ gate, verdict: "fail", scanned: met, findings, reasons: [scanned.reason] });
  }
  return perfVerdict({
    gate,
    verdict: findings.length ? "fail" : "pass",
    scanned: met,
    findings,
    reasons: findings.length ? [] : [`${met} scenario(s) met their declared target`],
  });
}

/**
 * `p95 < 200ms` against `{ p95: 180 }` → true.
 *
 * Returns `null` when the target is not a readable threshold, so the caller can
 * report it rather than guess. Deliberately narrow: a target this gate cannot read
 * is a target nobody can check.
 */
export function judgeAgainstTarget(measured, target) {
  const m = /^\s*(p\d{2}|median|mean|throughput|rps)\s*(<|<=|≤|>|>=|≥)\s*([\d.]+)\s*(ms|s|seconds|milliseconds|rps|qps)?\s*$/i.exec(String(target || ""));
  if (!m) return null;
  const [, metricRaw, op, numRaw, unitRaw] = m;
  const metric = metricRaw.toLowerCase();
  const actual = measured[metric] ?? measured[metricRaw];
  if (typeof actual !== "number" || !Number.isFinite(actual)) return null;

  // Compare in the unit the MEASUREMENT is in. A measured latency is milliseconds
  // and a measured throughput is requests per second, so a target written in
  // seconds is converted once, here — not by dividing the measurement, which would
  // compare 180 against 0.2.
  const unit = (unitRaw || "").toLowerCase();
  const num = Number(numRaw);
  const bound = unit === "s" || unit === "seconds" ? num * 1000 : num;

  if (op === "<") return actual < bound;
  if (op === "<=" || op === "≤") return actual <= bound;
  if (op === ">") return actual > bound;
  return actual >= bound;
}
