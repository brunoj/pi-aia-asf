/**
 * The benchmark comparison gate (P30/P31).
 *
 * A benchmark that reports "12% slower" is not a verdict, it is a number with a
 * percentage sign. Repeated identical runs on the same hardware have shown
 * coefficients of variation from 0.03% to over 100%, and a naive ±% threshold
 * false-fires on unchanged code — locally, a 15% gate missed a real 10% regression
 * in 40 of 40 trials, and a 10% gate missed it in 19 of 40. Significance plus
 * effect size caught all 40 with 0 false fires.
 *
 * So this gate refuses to produce a verdict unless the comparison is one that
 * means something, and every refusal names what is missing:
 *
 *   bench.samples            enough samples per arm
 *   bench.warmups            enough warmup iterations before sampling
 *   bench.significance       the alpha the verdict is judged at (non-adaptive)
 *   bench.effectRatio        the minimum median ratio that counts as a regression
 *   bench.loadAverageFactor  refuse on a busy machine, which has no verdict
 *   valid.interleavedComparison  test and control interleaved in randomized order
 *   valid.rawSamplesRetained     raw samples kept so the verdict can be re-derived
 *
 * The last two are declared as non-adaptive validity constants. They used to be
 * exempt from the consumption guard on the grounds that "there is nothing for them
 * to be consumed by" — which was false: this gate is what consumes them, and the
 * exemption was hiding a real consumer.
 */

import { compareSamples, machineBusy } from "./measurement.mjs";
import { noEvidence, perfVerdict, scannedIsPass } from "./perf-evidence.mjs";

/**
 * Judge one recorded scenario. Returns exactly one of:
 *   { skip: reason }                 no verdict, and why
 *   { compared: true, finding }      a verdict was produced (finding is null when clear)
 *
 * Split out of the gate so each rule reads as a rule rather than as a branch inside
 * a loop, and so the gate itself stays a fold over the scenarios.
 */
function judgeScenario(s, opts) {
  const b = s.bench;
  const name = s.scenario;
  const { samples, warmups, significance, effectRatio, loadAverageFactor, interleaved, rawSamplesRetained } = opts;

  // The validity rules first: a comparison that is not interleaved, or whose raw
  // samples were thrown away, cannot be re-derived and is not a verdict.
  if (interleaved && b.interleaved !== true) {
    return { skip: `${name}: the arms were not interleaved in randomized order — a sequential A-then-B run measures the machine's drift, not the change` };
  }

  const hasArms = Array.isArray(b.control) && Array.isArray(b.test);
  if (!hasArms) return judgeSummary(name, b, opts);

  if (typeof samples === "number" && (b.control.length < samples || b.test.length < samples)) {
    return { skip: `${name}: ${b.control.length}/${b.test.length} samples per arm, below the ${samples} this project requires — too few samples false-fire on unchanged code` };
  }
  if (typeof warmups === "number" && typeof b.warmups === "number" && b.warmups < warmups) {
    return { skip: `${name}: ${b.warmups} warmup iterations, below the ${warmups} this project requires — an unwarmed arm measures the JIT, not the code` };
  }

  // A busy machine has no verdict. Reporting one would be fabrication, and failing
  // would punish the developer for someone else's cron job.
  const busy = machineBusy({ loadAverage: b.loadAverage, cores: b.cores, factor: loadAverageFactor });
  if (busy.busy) return { skip: `${name}: ${busy.reason}` };

  const res = compareSamples(b.control, b.test, { alpha: significance, minRatio: effectRatio });
  if (res.verdict === "no-data") return { skip: `${name}: ${res.reason}` };
  if (!res.fired) return { compared: true, finding: null };
  return {
    compared: true,
    finding: `${name}: median ratio ${res.ratio.toFixed(3)} at p=${res.p.toPrecision(3)} (alpha ${significance}, effect ${effectRatio}) — a regression, with CV ${(res.cv * 100).toFixed(1)}%`,
  };
}

/**
 * A scenario that reports only a summary (`controlMedian`/`testMedian`/`p`/`ratio`)
 * is a claim, not evidence — unless the project has decided it will accept
 * summaries, which is exactly what `valid.rawSamplesRetained: false` means. Without
 * that rule the summary is refused; with it, the summary is judged. Either way the
 * parameter decides, which is the whole point of it being a parameter.
 */
function judgeSummary(name, b, { significance, effectRatio, rawSamplesRetained }) {
  if (rawSamplesRetained) {
    return { skip: `${name}: raw samples were not retained — a verdict that cannot be re-derived cannot be audited` };
  }
  const summary = b.summary;
  if (!summary || typeof summary.p !== "number" || typeof summary.ratio !== "number") {
    return { skip: `${name}: no raw samples and no summary — there is nothing to compare` };
  }
  if (summary.p < significance && summary.ratio > effectRatio) {
    return {
      compared: true,
      finding: `${name}: summary-only comparison, median ratio ${summary.ratio.toFixed(3)} at p=${summary.p.toPrecision(3)} — a regression (raw samples were not retained, and this project accepts summaries)`,
    };
  }
  return { compared: true, finding: null };
}

/**
 * @param {object[]} scenarios  recorded evidence
 * @param {object} opts  resolved parameter values
 */
export function benchGate(scenarios, optsIn = {}) {
  const gate = "bench";
  // The two validity rules default to ON: a caller that says nothing gets the safe
  // comparison, not the permissive one. (They were destructuring defaults before the
  // split, and losing them silently turned both rules off.)
  const opts = { interleaved: true, rawSamplesRetained: true, ...optsIn };
  const judged = scenarios.filter((s) => s.bench && typeof s.bench === "object");
  if (!judged.length) return noEvidence(gate, "bench");

  const findings = [];
  const skipped = [];
  let compared = 0;
  for (const s of judged) {
    const r = judgeScenario(s, opts);
    if (r.skip) {
      skipped.push(r.skip);
      continue;
    }
    compared++;
    if (r.finding) findings.push(r.finding);
  }

  const scanned = scannedIsPass(compared, { scannedZeroIsPass: opts.scannedZeroIsPass });
  if (!scanned.pass) {
    return perfVerdict({
      gate,
      verdict: "skipped",
      scanned: compared,
      reasons: [`${judged.length} benchmark scenario(s) recorded, 0 produced a comparable verdict`, ...skipped, scanned.reason],
    });
  }
  return perfVerdict({
    gate,
    verdict: findings.length ? "fail" : "pass",
    scanned: compared,
    findings,
    reasons: findings.length
      ? skipped
      : [`${compared} comparison(s) clear at alpha ${opts.significance} and effect ${opts.effectRatio}`, ...skipped],
  });
}
