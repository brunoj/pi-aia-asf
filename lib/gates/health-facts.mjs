/**
 * What the health gate's latest verdict means for THIS run.
 *
 * Split out of `ledger-facts.mjs` (0.24.12): the debt rule grew the health branch
 * past the file limit ASF enforces on everyone else, and the health question —
 * "is this verdict about this code, and is the violation this run's?" — is one
 * concern that reads better on its own.
 *
 * The rule it carries, and the reason it exists:
 *
 *   Absolute health is the goal. But a violation the baseline already recorded is
 *   DEBT: reported, never blocking. Only a metric that got worse than the baseline
 *   is this run's regression. Without that split a project with inherited debt can
 *   never close a run — every ticket inherits all of it, is steered to refactor
 *   code it never touched, and loops until it parks. Measured on 2026-12-15: a
 *   Betamaxx run open ten days, 12 failing metrics, ~1,144 violations, three
 *   identical steers, for tickets that touched two files.
 *
 * ADR-0019 — a health violation the baseline already recorded is reported debt, never
 * a blocker; only a metric worse than the baseline blocks, and the ratchet never rises.
 */

import { coversProject } from "./project-scope.mjs";

/**
 * The health facts for a run: staleness, scope, then the verdict.
 *
 * Split out of `sessionFacts` in 0.21.8. The function had grown into the whole
 * completion gate and tripped the very metrics the gate reports — and the function a
 * run leans on to decide whether it may finish should be the easiest one in the file
 * to read. Behaviour, wording and ordering are unchanged; the tests that pin each
 * message are the proof.
 */
export function healthFacts(health, { scale, root, missing, reported, lastMutationAt = 0 }) {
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
 *
 * A third exit is the debt split (2026-12-15): a `fail` over violations the baseline
 * already recorded is inherited debt, not this run's regression. It is reported in
 * full — the code is still NOT healthy — but it does not block, because blocking on
 * it makes the run unclosable and that is the loop, not the enforcement.
 */
function healthVerdictGap(health, { healthCovers, missing, reported }) {
  if (!health || !healthCovers) return;
  if (health.verdict === "fail") {
    // `blocking` absent means the entry predates the split — fail CLOSED, because an
    // unmeasured split is not evidence that nothing regressed.
    const blocking = Number.isFinite(health.blocking) ? Number(health.blocking) : null;
    const debt = Number.isFinite(health.debt) ? Number(health.debt) : 0;
    if (blocking === 0) {
      reported.push(
        `the code health gate measured ${debt} metric(s) failing on violations the baseline already recorded — ` +
          `pre-existing debt, not this run's regression, so it does not block; the code is NOT healthy and the debt is reported`,
      );
    } else if (health.mode === "warn") {
      reported.push(`the code health gate measured violations (verdict: fail) — the project set gate.mode: "warn", so this is reported and not blocked; the code is NOT healthy`);
    } else {
      const which = blocking === null
        ? "the code health gate measured violations (verdict: fail)"
        : `the code health gate measured ${blocking} metric(s) worse than the recorded baseline`;
      missing.push(`${which} — refactor the flagged code, then call the asf_health tool again; a failing verdict is not a pass`);
    }
  }
  if (health.verdict === "not-measured") {
    reported.push("the code health gate did not measure anything (disabled, or no metric could run) — reported as unverified, never as a pass");
  }
}
