/**
 * What the completion gate may conclude from the ledger.
 *
 * Split out of `ledger.mjs` (0.21.11): the store validates and holds entries, and
 * this decides what they mean for a run. They change for different reasons, and
 * together they outgrew the file limit ASF enforces on everyone else.
 */

import { STORE_LEVELS } from "../code-health/rules.mjs";
import { failuresInheritedFromBaseline } from "./suite-runs.mjs";

// ─── What the completion gate may conclude ─────────────────────────────────

/**
 * The four session facts P41 checks. A spec says what the deliverable must
 * have; only the harness knows what actually happened this session.
 */
// No scale means small (PO policy) — at this layer too, so a caller that forgets to
// pass one gets the floor rather than a ceremony nobody chose.
/**
 * Does a suite run recorded at `entryRoot` speak for the project at `root`?
 *
 * Containment counts both ways: a suite run from a parent that covers the project
 * (a monorepo root, a session started above the checkout) really did run it, and a
 * run inside the project is obviously its own. Two sibling checkouts are not each
 * other — and that is the case the per-process ledger used to blur.
 */
export function coversProject(entryRoot, root) {
  if (!root || !entryRoot) return true;
  const a = String(entryRoot).replace(/\/+$/, "");
  const b = String(root).replace(/\/+$/, "");
  if (!a || !b) return true;
  return a === b || a.startsWith(b + "/") || b.startsWith(a + "/");
}

/**
 * What the health gate's latest verdict means for THIS run.
 *
 * Split out of `sessionFacts` in 0.21.8. The function had grown into the whole
 * completion gate and tripped the very metrics the gate reports — and the function a
 * run leans on to decide whether it may finish should be the easiest one in the file
 * to read. Behaviour, wording and ordering are unchanged; the tests that pin each
 * message are the proof.
 */
function healthFacts(health, { scale, root, missing, reported, lastMutationAt = 0 }) {
  const healthCovers = health ? coversProject(health.root, root) : true;
  // A verdict is about the code it measured. The suite gate already refuses a green
  // that predates the newest source change; the health gate did not, so measuring
  // health and then editing closed the run on a verdict about code that no longer
  // exists. Staleness is checked before the verdict branches: a stale `fail` is not
  // this run's violation to fix, it is this run's measurement to take again.
  if (healthStale(health, healthCovers, lastMutationAt)) {
    missing.push(
      "the code health gate's verdict predates this run's last source change — call the asf_health tool again; " +
        "a verdict about code that has since changed is not a verdict about this code",
    );
    return healthCovers;
  }
  healthScopeGap(health, { scale, root, healthCovers, missing });
  healthVerdictGap(health, { healthCovers, missing, reported });
  return healthCovers;
}

/** Was this verdict recorded before the run's newest source change? */
function healthStale(health, healthCovers, lastMutationAt) {
  if (!health || !healthCovers || !lastMutationAt) return false;
  const at = health.at ? Date.parse(String(health.at)) : 0;
  return at > 0 && at < lastMutationAt;
}

/**
 * `/asf health` is a delivery-time check for standard/major runs. An auto-opened small
 * run carries the floor (a real test run, see settle.mjs), not the full delivery
 * ceremony — otherwise every one-file fix is steered toward a health audit nobody
 * asked for.
 *
 * A verdict is only about the tree it measured. The ledger is one per process, so a
 * session that touched two checkouts could carry one's verdict as the other's health
 * fact — and the 2,349-steer loop was exactly that: a `fail` produced by measuring
 * `$HOME`, demanded of a run about one small package. An unlabelled verdict is never
 * held against the run, so a missing label cannot manufacture a gap.
 */
function healthScopeGap(health, { scale, root, healthCovers, missing }) {
  if (scale === "small") return;
  if (!health) {
    missing.push("the code health gate has not been run this session — call the asf_health tool (its verdict is recorded, not claimed)");
  } else if (!healthCovers) {
    missing.push(
      `the code health gate measured "${health.root}", not this project ("${root}") — call asf_health here; ` +
        `a verdict from another tree says nothing about this one, and its violations are not this run's to fix`,
    );
  } else if (health.verdict === "unknown") {
    missing.push("the code health gate ran but produced no verdict — call the asf_health tool again; a run without a verdict is not a pass");
  }
}

/**
 * Prime directive: code that no longer meets the health standard is refactored, not
 * reported. A recorded `fail` is a measured violation, so it blocks at EVERY scale (an
 * agent that chose to measure must not be able to finish on a red it just recorded) —
 * and it is closable: refactor, then call asf_health again; the LATEST verdict rules.
 *
 * Two exits were missing and produced a 2,349-steer loop (2026-11-11):
 *  - a project that set `gate.mode: "warn"` asked not to be blocked by this gate. That
 *    policy is honoured — but the verdict still says fail, so the report cannot claim
 *    the code is healthy.
 *  - "not-measured" (disabled, or no metric could run) is neither a pass nor a
 *    violation. It is reported, never blocked, and never drawn as a tick.
 */
function healthVerdictGap(health, { healthCovers, missing, reported }) {
  if (!health || !healthCovers) return;
  if (health.verdict === "fail") {
    if (health.mode === "warn") {
      reported.push(`the code health gate measured violations (verdict: fail) — the project set gate.mode: "warn", so this is reported and not blocked; the code is NOT healthy`);
    } else {
      missing.push("the code health gate measured violations (verdict: fail) — refactor the flagged code, then call the asf_health tool again; a failing verdict is not a pass");
    }
  }
  if (health.verdict === "not-measured") {
    reported.push("the code health gate did not measure anything (disabled, or no metric could run) — reported as unverified, never as a pass");
  }
}

/**
 * What the suite runs in the ledger mean for THIS run.
 *
 * Which checkout a suite actually ran in matters: the ledger is one per process, so a
 * session that touched two projects could close one's completion gate with the other's
 * green suite. An unlabelled entry is never held against the run — a missing label
 * must not manufacture a gap the agent cannot answer.
 */
function suiteFacts(ledger, { scale, root, missing, reported }) {
  const fullRunsAll = ledger.entries.filter((e) => e.kind === "suite-run" && e.scope === "full");
  const fullRuns = fullRunsAll.filter((e) => coversProject(e.root, root));
  if (scale === "small") return fullRuns;

  if (fullRuns.length === 0 && fullRunsAll.length > 0) {
    missing.push(
      `the full test suite was run, but not for this project — the last full run was recorded in ` +
        `"${fullRunsAll[fullRunsAll.length - 1].root}" while this run is about "${root}"; run the suite here`,
    );
    return fullRuns;
  }
  if (fullRuns.length === 0) {
    missing.push("the full test suite was not run this session (a subset is not a full run; state the impact area if a subset is genuinely intended)");
    return fullRuns;
  }
  const last = fullRuns[fullRuns.length - 1];
  if (last.exitCode === 0) return fullRuns;

  // The LAST full run, not "did any full run ever pass": a session that went
  // green and then finished red is a red session, and a gate that read the
  // earlier green would certify it as verified. (A later SUBSET run does not
  // count here — only a full run can speak for the suite.)
  //
  // A suite that was ALREADY red when the run started is a different fact
  // from a run that broke it. The old rule asked only "did the full suite
  // exit 0 this session", so on a legacy project the gap could not be closed
  // without fixing someone else's failures or claiming a green that never
  // happened — the same unreachable shape as the health loop. Inheritance is
  // checked against a baseline ASF measured itself, test-name by test-name.
  // The baseline must describe THIS tree. A baseline measured in another checkout
  // says nothing about these failures, and accepting it would let one project's
  // pre-existing debt excuse another project's regression.
  const baseline = ledger.latest("baseline-run");
  const baselineCovers = baseline ? coversProject(baseline.root, root) : true;
  const inherited = baselineCovers
    ? failuresInheritedFromBaseline(last, baseline)
    : { ok: false, why: `the recorded baseline measured ${baseline.root}, not ${root ?? "this project"}` };
  if (inherited.ok) {
    reported.push(`the full suite is red at ${inherited.count} failure(s) inherited from the recorded baseline${inherited.head ? ` (${inherited.head})` : ""} — no new failure was introduced; this is pre-existing debt, not this run's regression`);
  } else {
    missing.push(`the full test suite ran but never exited 0 this session${inherited.why ? ` (${inherited.why})` : ""}`);
  }
  return fullRuns;
}

/** A web surface that was touched owes a verification, or an honest n/a. */
function browserFacts(ledger, { webTouched, missing, root, lastMutationAt = 0 }) {
  if (!webTouched) return;
  // Scoped like every other measurement: a verification recorded in another
  // checkout is not a verification of this one.
  const entries = (ledger.entries || []).filter((e) => e.kind === "browser-verify" || e.kind === "browser-na");
  const covering = entries.filter((e) => coversProject(e.root, root));
  // Same rule as the suite and the health gate: evidence about a page that has since
  // changed is evidence about the old page. An `n/a` is a statement about the run, not
  // a measurement of a page, so it does not go stale.
  const fresh = covering.filter((e) => {
    if (e.kind !== "browser-verify" || !lastMutationAt) return true;
    const at = e.at ? Date.parse(String(e.at)) : 0;
    return !(at > 0 && at < lastMutationAt);
  });
  if (fresh.length === 0 && covering.length > 0) {
    missing.push("the browser verification predates this run's last source change — verify the page again; the page you checked is not the page you shipped");
    return;
  }
  if (covering.length === 0) {
    if (entries.length > 0) {
      const where = entries.map((e) => e.root).filter(Boolean);
      missing.push(
        `a web surface is touched but the browser evidence was recorded for ${where.length ? where.join(", ") : "another tree"}, not ${root ?? "this project"} — verify this one, or record a structured n/a with a reason`,
      );
    } else {
      missing.push("a web surface is touched but no browser verification was recorded — verify it, or record a structured n/a with a reason");
    }
  }
}

/**
 * A release ASF watched fail is not a release.
 *
 * `clean-room` was recorded and rendered but never judged, so a failed artifact
 * install sat in the report as a line while the run could still close — the gate
 * showed the failure without acting on it. Only an OBSERVED result is judged: a run
 * that never released has no clean-room entry, and that is not a gap.
 */
function cleanRoomFacts(ledger, { missing, reported, root }) {
  const entries = (ledger.entries || []).filter((e) => e.kind === "clean-room");
  if (entries.length === 0) return;
  const latest = entries[entries.length - 1];
  if (latest.result !== "fail") return;
  // Attribution is required to BLOCK. An entry with no root cannot be told apart
  // from a release in another checkout, and the ledger is one per process — so it
  // is reported as an unattributed failure rather than charged to this run.
  if (typeof latest.root !== "string" || !latest.root.trim()) {
    reported.push(`a release was observed failing for ${latest.package} (\`${latest.command}\`) but the entry does not say which tree it ran in — not charged to this run, and not a pass`);
    return;
  }
  if (!coversProject(latest.root, root)) return;
  {
    missing.push(
      `the release pipeline ran and failed for ${latest.package} (\`${latest.command}\`) — the artifact was not installed cleanly, so the shipped thing is unverified; fix the release and run it again`,
    );
  }
}

export function sessionFacts(ledger, { scale = "small", webTouched = false, root = null, lastMutationAt = 0, storeTouched = false } = {}) {
  const missing = [];
  // Things the delivery report must say but that must not block a run: a gate
  // the project turned off, a gate whose tools are missing, a suite that was
  // already red when the run started. They are never recorded as passes — the
  // report carries them as gaps in what was verified.
  const reported = [];
  const health = ledger.latest("health-run");
  healthFacts(health, { scale, root, missing, reported, lastMutationAt });
  storeFacts(ledger, { storeTouched, root, missing });
  const fullRuns = suiteFacts(ledger, { scale, root, missing, reported });
  browserFacts(ledger, { webTouched, missing, root, lastMutationAt });
  cleanRoomFacts(ledger, { missing, reported, root });
  return { missing, reported, health, fullRuns };
}

/**
 * A store edit owes a store measurement, at every scale.
 *
 * ADR-0011: a store edit owes a store measurement at every scale. ADR-0001: this
 * fact is weighed by evaluateRun, the single judge of run completion. ADR-0006:
 * the gap routes the agent to a tool it can call, never to a CLI question.
 *
 * Scale decides how much ceremony a run carries, and it used to decide whether a
 * store was examined at all: a project that only ever ran auto/small runs closed
 * 18 of them on a green suite, with its data model and its indexes never looked
 * at. A one-line change to a query is still a change to a query, so the question
 * is not how big the run is — it is whether the run touched the thing that can
 * saturate a database.
 *
 * The gap is closable: call asf_health, and the model and index-coverage levels
 * run because the project has a store. A level that was skipped is a gap too —
 * "the store was not examined" is not the same as "the store was fine".
 */
function storeFacts(ledger, { storeTouched, root, missing }) {
  if (!storeTouched) return;
  const health = ledger.latest("health-run");
  const covers = health ? coversProject(health.root, root) : false;
  if (!health || !covers) {
    missing.push(
      "this run touched store code, so the code health gate must measure it — call asf_health; " +
        "the model and index-coverage levels are what a store edit owes, and neither is a pass when it did not run",
    );
    return;
  }
  const skipped = Array.isArray(health.skippedMetrics) ? health.skippedMetrics : [];
  // Every store level, not the two the gate used to know about. A level that was
  // added to the metric registry and not to this list is a level a run can skip.
  for (const key of STORE_LEVELS) {
    if (skipped.includes(key)) {
      missing.push(
        `this run touched store code but the health gate skipped "${key}" — the store was not examined; ` +
          `declare the store (a store-shaped path, or the driver in package.json) and call asf_health again`,
      );
    }
  }
}

