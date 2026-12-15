/**
 * The completion gate (P41) — no "done" without evidence, and **no stops**.
 *
 * What remains here after the guard took the verifiable obligations is what a
 * spec **cannot** express: a spec says what the deliverable must have, not what
 * actually happened in this session.
 *
 * **The stop policy (PO, 2026-11-05).** The loop runs unmolested. This gate never
 * halts a run and never asks a human anything except when the input is genuinely
 * unobtainable: plan approval, an irreversible action with no safe path, a
 * credential ASF cannot get, or a deliverable-shaping either/or that cannot be
 * inferred from the artifacts. Everything else is a steer.
 *
 * **And a fifth thing that is NOT a halt (PO, 2026-11-09): someone else has not
 * replied.** After the guard shipped, an agent left a claimed ticket In Progress,
 * neither resolved nor parked, and explained it was waiting and had not parked
 * because it had been told not to ask anything. Four named halts with no rule for
 * "the other side is slow" does not produce persistence — it produces a run that
 * closes on a paragraph. Tracked work left dangling is therefore a gap like any
 * other, steered until it has one of the three dispositions in `tracked.mjs`.
 *
 * **What replaced the cap.** The old rule was `MAX_CONTINUATIONS = 2`, then the
 * gate declined to ask again. A fixed cap is the wrong instrument under "no
 * stops": two is far too few for an honest implement → test → fix → verify loop,
 * and any number is too many for a spin. The invariant that actually matters is
 * **an identical steer is never issued twice** — a spin is by definition repeated
 * identical work, so bounding *repetition* removes the pathology (1,400
 * unvalidated mutating calls and 843 minutes of loops in the traces) without ever
 * stopping work that is progressing.
 *
 * **No waiting inside the handler.** The guard documents a real production hang
 * where waiting inside a settle handler for the resumed run's own settle event
 * blocked the handler from ever returning. So this module decides; index.ts acts;
 * neither awaits a resumed run.
 */

import { sessionFacts } from "./ledger.mjs";
// Gap classification lives in its own module (0.21.11); re-exported so `settle.mjs`
// stays the one import a caller needs.
export { agentClosable, splitGaps, classifyPark, steerFingerprint } from "./gaps.mjs";
import { agentClosable, splitGaps, classifyPark, steerFingerprint, CHECK_ONLY } from "./gaps.mjs";
import { danglingGaps } from "./tracked.mjs";

/**
 * A REPORTING number only — never a stop, and not referenced by any decision.
 * It is kept so tooling that prints "steer N" has a number to name.
 *
 * The bounds that DO exist are `REPEAT_LIMIT` (the same gap asked again) and
 * `MAX_RUN_STEERS` (the run in total); both escalate to a PO park rather than
 * ending the run, so a real gap is never dropped — it stops being re-asked into
 * a wall and goes to a human instead.
 */
export const MAX_STEERS = 12;

/**
 * The only four things that may park a run. Anything not matched here is the
 * agent's to solve, and it gets steered rather than escalated.
 */
function validationGap(ledger, { sourceMutated, testRunRecorded }) {
  if (!sourceMutated || testRunRecorded) return [];
  const hasOnlyChecks = (ledger.entries || []).some(
    (e) => e.kind === "suite-run" && CHECK_ONLY.test(String(e.command || "")),
  );
  return [
    hasOnlyChecks
      ? "source changed but only a lint/typecheck ran — run the tests (a check does not close this)"
      : "source changed this run but no passing test run was recorded (run the tests that cover the change)",
  ];
}

/** A spec marked met during this run must say what it delivers and where. */
function traceGap(untracedMet) {
  if (!untracedMet.length) return [];
  const shown = untracedMet.slice(0, 6).join(", ");
  const more = untracedMet.length > 6 ? ` +${untracedMet.length - 6}` : "";
  return [`spec(s) marked met this run without a trace (outcome + codePath): ${shown}${more} — add it with update_spec_status trace`];
}

/**
 * A REAL gap is never a stop. The 2026-11-07 loop was unwarranted (it steered
 * over a pi slash command the agent has no tool for) — the cure is to remove
 * unclosable and repeated-no-reason steers, NOT to cap warranted work. So this
 * gate keeps asking for as long as the gap is real: it re-raises the same gap
 * with an escalating count instead of settling, and it never claims an upper
 * bound it does not have.
 */
/**
 * How many identical steers are tolerated before the gate escalates.
 *
 * Three. The number is not politeness — it is the point where "keep working"
 * has demonstrably stopped producing work. A real run was steered at the same
 * health gap 2,349 times because `blockDecision` detected the repeat and used
 * it only to rephrase the message, while the one exit that fitted (a park, for
 * a demand that is not this run's to satisfy) was unreachable: the park
 * patterns match the gap text, and the gap text is ASF's own wording.
 */
export const REPEAT_LIMIT = 3;

/**
 * How many steers one run may be issued in total, whatever the gaps are.
 *
 * The ladder above catches the same gap asked again. It cannot catch a gap set
 * that keeps changing — the fingerprint is the whole missing set, and with a
 * dozen kinds of gap the subsets run into the thousands, so a run can be steered
 * indefinitely without ever repeating a fingerprint. The block path has no other
 * bound (the 24-continuation cap guards the guidance path only), which is the
 * general form of the hole that produced 2,349 steers. A run still open after
 * this many asks is not short of information; it needs a human decision.
 */
export const MAX_RUN_STEERS = 40;

/**
 * A parked decision: the run stops burning turns, and the PO's answer decides the
 * rest. Parking is not closing — the gaps are carried into the question verbatim so
 * the human sees exactly what the gate kept asking.
 */
function parked(ctx, { reason, question, report }) {
  return { block: false, ...ctx, park: { reason, question, item: ctx.missing[0] }, report };
}

/** The text a steer carries: what is missing, and how many times it has been asked. */
function continuationText({ missing, attempt, repeat, seen }) {
  const lead = repeat
    ? `ASF completion gate: still open after ${attempt - 1} previous steer(s) (steer ${attempt}). Missing:`
    : `ASF completion gate: this run cannot be declared done yet (steer ${attempt}). Missing:`;
  const tail = repeat
    ? `This is the ${ordinal(seen + 1)} identical ask; at ${REPEAT_LIMIT + 1} it is parked for the PO instead of re-asked. `
    : "";
  // The wording is load-bearing and pinned by tests: it tells the agent what the
  // gate will and will not do, so it does not read the steer as an order to keep
  // working forever.
  return `${lead}\n- ${missing.join("\n- ")}\n\nAddress exactly these and finish. Nothing here stops you, and no amount of real work is `
    + `too much — what does not continue forever is the ASK: the same gap asked ${REPEAT_LIMIT + 1} times is `
    + `parked for the PO rather than re-issued, and a run steered ${MAX_RUN_STEERS} times is escalated the `
    + `same way. ${tail}If a gap is genuinely not this run's to close, say so in your `
    + `delivery report — ASF does not need you to be right about it, it needs the report to say what was not verified.`;
}

const ordinal = (n) => `${n}${n === 1 ? "st" : n === 2 ? "nd" : n === 3 ? "rd" : "th"}`;

/** The two questions a park can ask. Both give the PO the gaps verbatim. */
const budgetQuestion = (missing, attempt) =>
  `This run has been steered ${attempt - 1} times and still does not close, so ASF is out of things it can ` +
  "decide here. Ask the PO to settle it: complete the remaining gaps, waive them for this run, or carry them " +
  `as a ticket.\n- ${missing.join("\n- ")}`;

const repeatQuestion = (missing, seen) =>
  `The same ${missing.length} gap(s) have been asked ${seen} times without progress — ASF cannot tell whether ` +
  "this is work this run should do or debt it inherited. Ask the PO which it is: fix it in this run, waive it " +
  `for this run, or open a ticket for it. ASF will not ask a fourth time.\n- ${missing.join("\n- ")}`;

function blockDecision({ missing, reported, fingerprint, continuationsSoFar, seenSteers, steerCounts }) {
  const attempt = continuationsSoFar + 1;
  const repeat = seenSteers.includes(fingerprint);
  const seen = Number((steerCounts && steerCounts[fingerprint]) || 0);
  const ctx = { missing, reported, fingerprint, steer: attempt };
  // The coarse bound first: a run steered this many times has not closed on its
  // own, whether or not any single ask repeated.
  if (attempt > MAX_RUN_STEERS) {
    return parked(ctx, {
      reason: "steer-budget-exhausted",
      question: budgetQuestion(missing, attempt),
      report: `completion gate: parked after ${attempt - 1} steers — the run is not closing on its own: ${missing.join("; ")}`,
    });
  }
  // The ladder. A gap asked once is a task; the same gap asked a fourth time is
  // a wall, and the honest move is to escalate it to the human rather than
  // re-issue it forever. Parking is not closing: the run stops burning turns and
  // the PO's answer decides the rest.
  if (repeat && seen + 1 > REPEAT_LIMIT) {
    return parked(ctx, {
      reason: "work-outside-run-scope",
      question: repeatQuestion(missing, seen),
      report: `completion gate: parked for the PO after ${seen} identical steers — ${missing.join("; ")}`,
    });
  }
  return {
    block: true,
    ...ctx,
    continuation: continuationText({ missing, attempt, repeat, seen }),
    report: null,
  };
}

/** Every gap this run still has — assembled in one place, split once. */
function collectGaps(ledger, opts) {
  const facts = sessionFacts(ledger, { scale: opts.scale, webTouched: opts.webTouched, root: opts.root, lastMutationAt: opts.lastMutationAt, storeTouched: opts.storeTouched });
  // Splitting earlier was a bug: gaps pushed after the split skipped the
  // human-only filter and could block on something the agent has no hands for.
  const gaps = [
    ...facts.missing,
    // A verified release whose own output showed a test run IS the suite evidence: the
    // pipeline ran the suite and then shipped, and demanding a second run AFTER the ship
    // is the loop this fixes. A release that showed no test evidence does not get this,
    // so a pipeline that ships untested still owes the suite.
    // ADR-0004: the release answers the suite question and nothing else — it does not
    // widen the small default. ADR-0012: shipping a version says nothing about whether
    // the queries have a covering index, so the store rule stands untouched.
    ...validationGap(ledger, { ...opts, testRunRecorded: opts.testRunRecorded || facts.release.suiteRan }),
    ...traceGap(opts.untracedMet),
    // "Waiting" is not a disposition: tracked work left neither resolved nor
    // parked is a stop wearing a status report, and it is steered like one. The
    // channel is passed so the steer NAMES the park tool and the item: with a
    // ticket claimed, a question typed into the CLI blocks the session on someone
    // who is not watching it, and "park it where a reviewer sees it" is a
    // description the agent has to interpret rather than an action it can take.
    ...danglingGaps(opts.tracked, opts.channel),
    // The decision floor arrives pre-computed: which accepted decision governs
    // the files this run touched, and whether it was cited, read or superseded.
    // Reading the register is the caller's job; this function only weighs facts.
    // Push the GAP TEXT — every other gap here is a string, and pushing the object
    // rendered as "- [object Object]" in the steer: a gap the agent can close, but
    // cannot read, is a gap it cannot close.
    ...(opts.decisionGaps || []).map((g) => String(g.gap || "")).filter(Boolean),
  ];
  // Facts the report must carry but that must never block: a gate the project
  // switched off, a gate with no tools to run, a suite that was already red.
  // They are gaps in what was VERIFIED, not tasks this run skipped.
  return { gaps, reported: facts.reported || [] };
}

export function decideSettlement(ledger, opts = {}) {
  const { webTouched = false, continuationsSoFar = 0, seenSteers = [], steerCounts = {}, root = null } = opts;
  // ADR-0004: a run with no recorded scale is judged `small`, and the default can
  // only narrow, never widen. An explicit `standard`/`major` still arrives through
  // `opts.scale` and overrides this; an unset one stays small, so an auto-opened run
  // is never held to a floor nobody chose.
  // `reportFields` used to be an option here and no caller ever passed it, so the
  // gate it fed ("the delivery report cannot be rendered") could never fire. The
  // report now renders whatever evidence exists and says what is missing, so the
  // gate's premise is gone with it — a gate that is always true is not a gate.
  const { gaps, reported: carried } = collectGaps(ledger, { scale: "small", webTouched, untracedMet: [], ...opts });

  const split = splitGaps(gaps);
  const missing = split.blocking;
  const reportedOnly = [...split.reported, ...carried];

  if (missing.length === 0) {
    return {
      block: false,
      missing: [],
      reported: reportedOnly,
      report: reportedOnly.length
        ? `completion gate: ${reportedOnly.length} gap(s) need a human action ASF cannot take — reported as unverified, not blocking: ${reportedOnly.join("; ")}`
        : null,
      fingerprint: "",
      steer: continuationsSoFar,
    };
  }

  const fingerprint = steerFingerprint(missing);

  // The only legitimate park: something ASF cannot supply. Everything else is
  // the agent's to do, and it gets pushed back to work rather than escalated.
  const park = classifyPark(missing);
  if (park) {
    return {
      block: false,
      missing,
      reported: reportedOnly,
      park,
      fingerprint,
      steer: continuationsSoFar,
      report: `completion gate: parked for the PO — ${park.reason}: ${park.question}`,
    };
  }

  return blockDecision({ missing, reported: reportedOnly, fingerprint, continuationsSoFar, seenSteers, steerCounts });
}

/**
 * Render the completion-gate section for the delivery report. Gaps stay visible
 * as gaps — the honest alternative to a green tick that means nothing.
 */
export function renderCompletionGate(decision) {
  const lines = ["## Completion gate"];
  // `null` means the gate never ran this session. That is not the same as "it ran and
  // found nothing": the old code read a missing decision as `missing: []` and printed
  // "all session facts recorded: health verdict, full-suite green run, browser
  // verification" for a session that had recorded none of them. A report that claims
  // the gate passed when the gate never ran is the exact failure the report exists to
  // prevent.
  if (decision === null || decision === undefined) {
    lines.push("- the completion gate has not run this session — nothing was checked, so nothing is verified");
    return lines.join("\n");
  }
  const reported = decision.reported || [];
  if (!decision.missing || !decision.missing.length) {
    lines.push(reported.length
      ? `- ${reported.length} gap(s) need a human action ASF has no tool for — reported, not blocking:` + reported.map((g) => `\n  - ${g} (not verified)`).join("")
      : "- all session facts recorded: health verdict, full-suite green run, browser verification or structured n/a, delivery-report sections");
    return lines.join("\n");
  }
  const why = decision.park ? ` (parked for the PO: ${decision.park.reason})` : "";
  lines.push(`- ${decision.missing.length} evidence gap(s)${why}:`);
  for (const m of decision.missing) lines.push(`  - ${m}`);
  for (const r of reported) lines.push(`  - ${r} (needs a human action; reported, not blocking)`);
  lines.push("- these are **not verified**; the delivery report must not present them as done");
  return lines.join("\n");
}
