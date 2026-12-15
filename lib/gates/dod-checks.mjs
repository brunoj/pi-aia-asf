/**
 * What the Definition of Done may conclude from what the harness observed.
 *
 * The delivery report used to carry a static table: eight items printed
 * `✓ verified by the harness` from a hardcoded `verified: true`, whatever the
 * ledger held. An empty session and a finished one rendered the same ticks — so
 * the report was a decoration, and it was the exact failure `report.mjs`'s own
 * doc comment forbids ("the report does not convert an absence into a green
 * tick"). A tick nobody computed is worse than no tick: it reads as coverage.
 *
 * So every item carries a check, and a check answers with one of four states:
 *
 *   verified        evidence exists, and it says the item holds
 *   unobserved      the item applies but nothing was measured
 *   not-applicable  the item does not apply to this run, with the reason
 *   attested        no producer exists in this install; the agent's word is all there is
 *
 * `attested` is not a failure and is not a pass. It is the honest name for an
 * item ASF cannot check, and it is why the report can be trusted about the ones
 * it can.
 */

import { coversProject } from "./ledger-facts.mjs";
import { greenFullRun } from "./suite-runs.mjs";
import { detectBareNumericClaim } from "./measurement.mjs";
import { checkDrift, renderDrift } from "./drift.mjs";
// `checkPerfEvidence` lives in `perf-dod.mjs`: this module is already at the file
// limit ASF enforces on everyone else, and the perf item is a self-contained fold
// over the perf gates.
export { checkPerfEvidence } from "./perf-dod.mjs";
import { securityGate } from "./acceptance.mjs";
import { verifyCitations } from "../review.mjs";

import { VERIFIED, UNOBSERVED, NOT_APPLICABLE, ATTESTED, verified, unobserved, notApplicable, attested } from "./dod-states.mjs";

// Re-exported so a caller that imported the states from here keeps working.
export { VERIFIED, UNOBSERVED, NOT_APPLICABLE, ATTESTED };

function entriesOf(ledger) {
  return ledger && Array.isArray(ledger.entries) ? ledger.entries : [];
}

/** The entries of one kind that speak for this project. */
function mine(ledger, root, kind) {
  return entriesOf(ledger).filter((e) => e.kind === kind && coversProject(e.root, root));
}

/** The newest entry of a kind, or null. */
function newest(ledger, root, kind) {
  const list = mine(ledger, root, kind);
  return list.length ? list[list.length - 1] : null;
}

/**
 * Evidence about code that has since changed is evidence about the old code.
 * `at` is an ISO string on ledger entries and a millisecond number on the
 * in-memory suite rows, so both are parsed rather than compared.
 */
function stale(entry, lastMutationAt) {
  if (!entry || !lastMutationAt) return false;
  const at = entry.at ? Date.parse(String(entry.at)) || Number(entry.at) || 0 : 0;
  return at > 0 && at < Number(lastMutationAt);
}

/**
 * Full suite green, judged the way the push gate judges it.
 *
 * `lastObservableMutationAt` is the clock that matters: a change no test can
 * observe does not make a green suite stale. When it is absent (0 — a reload, or a
 * caller that does not track it) the full clock is used instead, so the fallback
 * is the conservative answer rather than a false green.
 */
export function checkTests({ ledger, root, lastMutationAt = 0, lastObservableMutationAt = 0 } = {}) {
  const runs = mine(ledger, root, "suite-run");
  const g = greenFullRun(runs, lastObservableMutationAt || lastMutationAt);
  if (!g.ok) return unobserved(g.why);
  return verified(`the last full suite run exited 0${g.run.command ? ` (${g.run.command})` : ""}`);
}

/** Browser evidence: a verification after the last change, or a structured n/a. */
export function checkBrowser({ ledger, root, webTouched = false, lastMutationAt = 0 } = {}) {
  if (!webTouched) return notApplicable("this run touched no web surface");
  const fresh = mine(ledger, root, "browser-verify").filter((e) => !stale(e, lastMutationAt));
  if (fresh.length) return verified(`${fresh.length} browser verification(s) recorded after the last source change`);
  const na = mine(ledger, root, "browser-na").length;
  if (na) return verified(`${na} structured n/a recorded — no interface was touched`);
  return unobserved("a web surface was touched but no verification was recorded after the last source change");
}

/** The health gate's newest verdict for this project. */
export function checkHealth({ ledger, root, lastMutationAt = 0 } = {}) {
  const h = newest(ledger, root, "health-run");
  if (!h) return unobserved("the code health gate was never run this session");
  if (stale(h, lastMutationAt)) return unobserved("the health verdict predates the last source change — re-measure");
  if (h.verdict === "pass") return verified(`health passed (${h.scanned ?? 0} metric(s) measured)`);
  if (h.verdict === "not-measured" || h.verdict === "unknown") {
    return unobserved(`the health gate could not measure (${h.verdict}) — a gate that did not run is not a pass`);
  }
  return unobserved(`the health verdict was ${h.verdict}`);
}

/**
 * The model metric is produced by the health gate, so its evidence is the health
 * run's own record of which metrics were skipped.
 */
export function checkModel({ ledger, root, lastMutationAt = 0 } = {}) {
  const h = newest(ledger, root, "health-run");
  if (!h) return unobserved("the model metric is produced by the health gate, which was never run");
  if (stale(h, lastMutationAt)) return unobserved("the health verdict predates the last source change — re-measure");
  const skipped = Array.isArray(h.skippedMetrics) ? h.skippedMetrics : [];
  if (skipped.includes("modelFindings")) {
    return notApplicable("the health gate found no persistence files, so the model metric did not apply");
  }
  return verified("the health gate measured the model metric for this project");
}

/**
 * Performance claims in the task's own specs.
 *
 * `detectBareNumericClaim` is the producer: a spec that says `p95 < 2s` and
 * nothing about load, samples, environment or lab/field is the pattern the
 * measurement contract exists to catch. A task with no numeric claim is
 * not-applicable, never a pass.
 */
export function checkPerfContract({ specs = [] } = {}) {
  const claims = [];
  for (const s of specs) {
    const found = detectBareNumericClaim(String(s?.requirement || ""));
    if (found) claims.push({ spec: s.id, ...found });
  }
  if (!claims.length) return notApplicable("no numeric performance claim appears in this task's specs");
  const incomplete = claims.filter((c) => c.missing.length);
  if (!incomplete.length) return verified(`${claims.length} numeric claim(s) carry a complete measurement contract`);
  const first = incomplete[0];
  return unobserved(
    `${incomplete.length} of ${claims.length} numeric claim(s) are incomplete — ${first.spec} says "${first.matched}" ` +
      `and names no ${first.missing.join(", ")}`,
  );
}

/**
 * Documentation drift: the claims the task's own artifacts make about the code.
 *
 * A scan that found no claims is not a clean scan, and `renderDrift` says so.
 */
export function checkDocs({ artifacts = [], root, fs } = {}) {
  if (!artifacts.length) return notApplicable("this task wrote no artifact that names code");
  const result = checkDrift({ artifacts, repoRoot: root, fs });
  if (result.status === "clean") return verified(renderDrift(result));
  if (result.status === "drift") return unobserved(renderDrift(result));
  return unobserved(renderDrift(result));
}

/** Security findings, judged by the acceptance rules when any were recorded. */
export function checkSecurity({ findings = [], acceptances = [], followUps = [] } = {}) {
  if (!findings.length) {
    return attested(
      "ASF has no security scanner and no findings list for this task — a recorded acceptance is validated, " +
        "but nothing enumerates the findings it would close",
    );
  }
  const gate = securityGate({ findings, acceptances, followUps });
  if (gate.ok) return verified(`${findings.length} finding(s), none open`);
  return unobserved(gate.open.join("; "));
}




/**
 * The shipped artifact was installed clean-room.
 *
 * `clean-room` is recorded by the release pipeline itself, so this is a real
 * producer: a `pass` covering this project is evidence, a `fail` is a finding,
 * and no entry at all means the pipeline was not run — which is not a pass.
 */
export function checkArtifact({ ledger, root } = {}) {
  // A verified release is the STRONGER fact: it names the version the registry served,
  // so a reviewer can check that package.json, the tag and the npm release agree
  // (07-release). A bare clean-room pass says only "something installed".
  const release = mine(ledger, root, "release");
  const shipped = release.length ? release[release.length - 1] : null;
  if (shipped && shipped.verified === true) {
    return verified(`${shipped.package}@${shipped.version}${shipped.tag ? ` (tag ${shipped.tag})` : ""} was published and verified from the registry`);
  }
  if (shipped && shipped.verified === false) {
    return unobserved(`the release ran but the published artifact was NOT verified for ${shipped.package}@${shipped.version} — something was published that nobody installed`);
  }
  const entries = mine(ledger, root, "clean-room");
  if (!entries.length) {
    return unobserved("the release pipeline was not run this session — the shipped artifact was never installed clean-room");
  }
  const latest = entries[entries.length - 1];
  if (latest.result === "pass") return verified(`${latest.package} installed clean-room from the registry`);
  return unobserved(`the release pipeline ran and FAILED for ${latest.package} — the shipped thing is unverified`);
}

/** Every MUST spec is met (or explicitly retired). */
export function checkSpecs({ specs = [] } = {}) {
  const must = specs.filter((s) => String(s?.priority || "") === "must");
  if (!must.length) return notApplicable("this task captured no MUST spec");
  const open = must.filter((s) => s.status !== "met" && s.status !== "obsolete");
  if (!open.length) return verified(`${must.length} MUST spec(s) met or retired`);
  const ids = open.slice(0, 3).map((s) => s.id || "(unnamed)").join(", ");
  const more = open.length > 3 ? ` +${open.length - 3}` : "";
  return unobserved(`${open.length} of ${must.length} MUST spec(s) are not met: ${ids}${more}`);
}

/**
 * Every met spec carries a trace that resolves against the project.
 *
 * The resolution itself lives in `lib/extension/specs.ts` (it reads the spec store
 * and the filesystem), so the caller passes the ids it could not trace. A gate
 * module that reached into the store would be a second implementation of the same
 * rule, and two implementations of one rule drift.
 */
export function checkTrace({ specs = [], untracedMet = [] } = {}) {
  if (!Array.isArray(untracedMet)) return unobserved("the trace check was given no list to judge");
  // "No met specs" is not "every met spec is traced" — an empty list is the shape
  // that makes a guard look green while it examined nothing.
  const met = (Array.isArray(specs) ? specs : []).filter((s) => s && s.status === "met");
  if (!met.length) return notApplicable("no spec was marked met this task, so there is no trace to check");
  if (!untracedMet.length) return verified(`every one of ${met.length} met spec(s) has a trace that resolves`);
  const ids = untracedMet.slice(0, 3).join(", ");
  const more = untracedMet.length > 3 ? ` +${untracedMet.length - 3}` : "";
  return unobserved(`${untracedMet.length} met spec(s) have no trace that resolves: ${ids}${more}`);
}






/**
 * The independent reviewer gate (P19) — large work only.
 *
 * `lib/review.mjs` existed and nothing invoked it: the skill told the agent to treat a
 * reviewer whose citations do not resolve as `not run`, and the code that decides that
 * was reachable from no path. A rule about trustworthiness that lives only in markdown
 * is a rule an agent can satisfy by nodding — which is the module's own argument,
 * applied to the module.
 *
 * The report is read from `.asf/review.md` (the skill's "written to files and named by
 * path"). A missing report on large work is `unobserved`, never a pass: "no findings"
 * and "nobody looked" are different results.
 */
export function checkReview({ scale = "small", root, fs: fsImpl } = {}) {
  if (scale !== "large") return notApplicable("the independent reviewer gate is large-work only");
  if (!root) return unobserved("no project root was given, so the review report cannot be located");
  const file = `${String(root).replace(/\/+$/, "")}/.asf/review.md`;
  let text;
  try {
    text = (fsImpl || { readFileSync: () => undefined }).readFileSync(file, "utf8");
  } catch {
    text = undefined;
  }
  if (typeof text !== "string" || !text.trim()) {
    return unobserved("large work requires an independent review and no report was written at .asf/review.md");
  }
  const findings = parseReviewFindings(text);
  const check = verifyCitations({ findings, repoRoot: root, fs: fsImpl });
  if (check.status === "not run") {
    return unobserved(`the review report's citations do not resolve — ${check.rejected.length} of ${findings.length} rejected; a report that cites what it did not read is fabricated compliance`);
  }
  if (check.status === "no-findings-submitted") {
    return unobserved("the review report names no finding and no scope — agreement without saying what was checked is not a review");
  }
  return verified(`the review report's ${check.accepted.length} citation(s) resolve against the project`);
}

/** Split a review report into findings the citation checker can judge. */
function parseReviewFindings(text) {
  const out = [];
  for (const block of String(text).split(/^###\s+/m).slice(1)) {
    const head = /^(.+?)\s+—\s+(Blocker|Major|Nit)\s*$/m.exec(block);
    if (!head) continue;
    const scope = /\*\*Scope:\*\*\s*`?([^`\n]+?)`?\s*$/m.exec(block);
    out.push({ finding: head[1].trim(), severity: head[2], scope: scope ? scope[1].trim() : "" });
  }
  return out;
}
