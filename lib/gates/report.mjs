/**
 * The delivery report (P35) — assembled from artefacts, not from prose.
 *
 * The DoD checklist already exists and is already good; what it lacks is any
 * connection to evidence. So the report keeps the checklist and adds three
 * sections that are **rendered from what the harness observed**: the evidence
 * ledger, the gate verdicts, and the authority state with its friction.
 *
 * Two rules govern the rendering:
 *
 *   - **`scanned: 0` is never a pass.** A check that examined nothing says so.
 *   - **A gap stays visible as a gap.** The report does not convert an absence
 *     into a green tick; the honest alternative to a tick that means nothing is
 *     a line that says it was not verified.
 *
 * The second rule used to be prose only: `DOD_ITEMS` carried a hardcoded
 * `verified: true` on eight items, so an empty session rendered the same eight
 * ticks as a finished one. Every item now carries a check (`dod-checks.mjs`) and
 * the tick is computed from the ledger. An item with no producer in this install
 * renders `⚑ attested` with the reason, which is the honest name for "ASF cannot
 * check this" — not a pass, and not a failure.
 */

import { renderLedger } from "./ledger.mjs";
import { renderAuthority } from "./authority.mjs";
import { renderCompletionGate } from "./settle.mjs";
import { renderAcceptance } from "./acceptance.mjs";
import { VERIFIED, UNOBSERVED, NOT_APPLICABLE, ATTESTED } from "./dod-states.mjs";
import { checkBuild, checkRegression, checkTriggers, checkObservable, checkSurface, checkE2e, checkSecrets, checkAnswered } from "./dod-attested.mjs";
import {
  checkTests,
  checkArtifact,
  checkBrowser,
  checkSpecs,
  checkTrace,
  checkHealth,
  checkModel,
  checkSecurity,
  checkPerfContract,
  checkDocs,
  checkReview,
} from "./dod-checks.mjs";
import { checkPerfEvidence } from "./perf-dod.mjs";

/**
 * The Definition of Done, with each item's enforcement class, the gate that
 * enforces it, and the check that decides its state.
 *
 * `klass` is the *ceiling* on what the item can ever be: `S` items are
 * self-attested by design and never render a tick, whatever a check returns.
 *
 * `kind` is what actually stops a run, and it used to be a lie: ten items named a
 * gate (`clean-room-release`, `trace-gate`, `independent-reviewer-gate`, …) that
 * exists nowhere in the code. A report that says "enforced by X" when X is a name
 * nobody implemented is a report that overstates what the harness does. The three
 * honest kinds are:
 *
 *   rule    a write-time blocker refuses the action; `enforcedBy` is its rule name
 *   settle  the completion gate refuses to close the run; `gapRe` matches the gap
 *   none    nothing blocks — the check reports a state and the item is attested
 *
 * `test-gates.mjs` asserts every `rule` name exists in the gate source and every
 * `settle` item's `gapRe` matches a gap the gate actually produces.
 */
export const DOD_ITEMS = [
  { id: "build", text: "Typecheck/build passes", klass: "M", kind: "none", enforcedBy: "none", check: checkBuild },
  { id: "tests", text: "Full test suite green (not a subset) — the gate; Rule 19 never relaxes this checkbox", klass: "H", kind: "rule", enforcedBy: "push-without-recorded-green", check: checkTests },
  { id: "regression", text: "Regression test added for every bug fixed this cycle", klass: "M", kind: "rule", enforcedBy: "test-subset-without-impact", check: checkRegression },
  { id: "triggers", text: "Triggers AND non-triggers tested for conditional behaviour", klass: "M", kind: "none", enforcedBy: "none", check: checkTriggers },
  { id: "artifact", text: "Shipped artifact inspected and clean-room installed", klass: "M", kind: "settle", enforcedBy: "the release-failure gap", gapRe: /release pipeline ran and failed/, check: checkArtifact },
  { id: "observable", text: "Observable end state verified as a user would experience it", klass: "M", kind: "none", enforcedBy: "none", check: checkObservable },
  { id: "browser", text: "Every interface the change TOUCHES exercised through a real browser during the build (06b Rule 9) — page + action + assertion named; n/a with reason if none", klass: "M", kind: "settle", enforcedBy: "the browser gap", gapRe: /no browser verification was recorded|browser verification predates/, check: checkBrowser },
  { id: "specs", text: "Every MUST spec 'met' with concrete evidence", klass: "M", kind: "settle", enforcedBy: "the validation gap", gapRe: /no passing test run was recorded|only a lint\/typecheck ran/, check: checkSpecs },
  { id: "trace", text: "Spec-to-code traceability: every met spec has outcome → codePath → test", klass: "M", kind: "settle", enforcedBy: "the trace gap", gapRe: /without a trace/, check: checkTrace },
  { id: "code-health", text: "Code Health Gate measured and passed — or reported NOT MEASURED with the reason", klass: "M", kind: "settle", enforcedBy: "the health gap", gapRe: /code health gate/, check: checkHealth },
  { id: "secrets", text: "No secret committed to a tracked file", klass: "H", kind: "rule", enforcedBy: "secret-in-tracked-file", check: checkSecrets },
  { id: "model", text: "Model (06j): every relationship the change touches has a written ownership declaration; store writes have invariant + non-effect tests (06g §3); /asf health model level passes or its findings are accepted with a reason; n/a with reason if no persistence touched", klass: "M", kind: "settle", enforcedBy: "the store gap", gapRe: /touched store code/, check: checkModel },
  { id: "security", text: "Every applicable ASVS 5.0 chapter checked; High findings closed or human-accepted", klass: "M", kind: "none", enforcedBy: "none", check: checkSecurity },
  { id: "perf", text: "Every numeric performance claim carries its measurement contract", klass: "M", kind: "none", enforcedBy: "none", check: checkPerfContract },
  { id: "perf-evidence", text: "Recorded performance evidence passes the gates that read the parameters (query budget, plan scan, load linearity, benchmark, tier budget, declared target)", klass: "M", kind: "none", enforcedBy: "none", check: checkPerfEvidence },
  { id: "surface", text: "Every delivered feature is consumed by a surface (UI or API) — nothing dead", klass: "M", kind: "none", enforcedBy: "none", check: checkSurface },
  { id: "e2e", text: "Feature specs have an end-to-end behavioural test through the real entry point", klass: "M", kind: "none", enforcedBy: "none", check: checkE2e },
  { id: "review", text: "Large work: an independent reviewer ran and every citation in its report resolves (P19)", klass: "M", kind: "none", enforcedBy: "none", check: checkReview },
  { id: "docs", text: "Documents that describe changed behaviour moved with the code", klass: "S", kind: "none", enforcedBy: "none", check: checkDocs },
  { id: "honest", text: "Skipped/inconclusive checks reported explicitly", klass: "S", kind: "none", enforcedBy: "this report", check: checkAnswered },
];

const KLASS_LABEL = {
  H: "hard — cannot be declared done without satisfying it",
  M: "mechanical verdict, produced only if the check is run",
  S: "self-attested — an expectation, never a blocker",
};

const MARK = {
  [VERIFIED]: "✓",
  [UNOBSERVED]: "?",
  [NOT_APPLICABLE]: "–",
  [ATTESTED]: "⚑",
};

const STATE_LABEL = {
  [VERIFIED]: "verified by the harness",
  [UNOBSERVED]: "not observed",
  [NOT_APPLICABLE]: "not applicable",
  [ATTESTED]: "attested — no producer in this install",
};

/**
 * Decide one item's state.
 *
 * The check ALWAYS runs, including for `klass: "S"` items. Skipping it there was
 * the same bug one layer down: `docs-current` is self-attested, so the early
 * return meant `checkDocs` — and the whole drift module behind it — was never
 * invoked by anything, while the report still showed the item. A finding the
 * check produces (a stale claim in the task's own artifact) is worth showing even
 * for an item that can never tick.
 *
 * The class is the ceiling on the RESULT, not a reason to skip the work:
 *   - a self-attested item never renders `verified`, whatever the check says;
 *   - a real finding (`unobserved`) still renders as a finding.
 */
export function itemState(item, input) {
  let verdict;
  try {
    const r = item.check(input) || {};
    verdict = { state: r.state || UNOBSERVED, why: r.why || "the check returned no reason" };
  } catch (err) {
    // A check that throws is not a pass. It is also not the report's job to crash
    // the command: the item is reported unobserved with the failure named.
    verdict = { state: UNOBSERVED, why: `the check failed: ${err && err.message ? err.message : String(err)}` };
  }
  if (item.klass !== "S") return verdict;
  if (verdict.state === VERIFIED) {
    return { state: ATTESTED, why: `self-attested by design — the check found nothing wrong (${verdict.why})` };
  }
  return verdict;
}

/**
 * Render the full delivery report.
 *
 * @param {{ledger: object, authority: object, gateStats: object, completion: object,
 *          root?: string, specs?: object[], artifacts?: object[], fs?: object,
 *          webTouched?: boolean, lastMutationAt?: number,
 *          findings?: object[], securityAcceptances?: object[], followUps?: object[],
 *          perfAcceptances?: object[], measurements?: string[], notes?: string[]}} input
 */
export function renderDeliveryReport(input) {
  const {
    ledger,
    authority,
    gateStats = {},
    completion = { missing: [] },
    perfAcceptances = [],
    securityAcceptances = [],
    measurements = [],
    notes = [],
  } = input || {};

  const sections = [];

  sections.push("# Delivery report");
  sections.push(renderDod(input || {}));
  sections.push(renderLedger(ledger));
  sections.push(renderAuthority(authority, gateStats));
  sections.push(renderCompletionGate(completion));

  if (measurements.length) {
    const lines = ["## Performance claims"];
    for (const m of measurements) lines.push(`- ${m}`);
    sections.push(lines.join("\n"));
  }

  if (perfAcceptances.length || securityAcceptances.length) {
    const lines = ["## Acceptances"];
    for (const a of perfAcceptances) lines.push(`- ${renderAcceptance("perf", a)}`);
    for (const a of securityAcceptances) lines.push(`- ${renderAcceptance("security", a)}`);
    sections.push(lines.join("\n"));
  }

  if (notes.length) {
    const lines = ["## Notes"];
    for (const n of notes) lines.push(`- ${n}`);
    sections.push(lines.join("\n"));
  }

  return sections.join("\n\n");
}

/** The DoD section: one line per item, its state computed from evidence. */
export function renderDod(input = {}) {
  const lines = ["## Definition of Done"];
  const counts = { [VERIFIED]: 0, [UNOBSERVED]: 0, [NOT_APPLICABLE]: 0, [ATTESTED]: 0 };
  for (const item of DOD_ITEMS) {
    const { state, why } = itemState(item, input);
    counts[state] = (counts[state] || 0) + 1;
    lines.push(`- ${MARK[state] || "?"} **${item.text}** — _${KLASS_LABEL[item.klass]}_`);
    lines.push(`      ${STATE_LABEL[state] || state}: ${why}`);
    lines.push(`      enforced by: ${item.enforcedBy}`);
  }
  lines.push("");
  lines.push(
    `_${counts[VERIFIED]} verified · ${counts[UNOBSERVED]} not observed · ${counts[NOT_APPLICABLE]} not applicable · ` +
      `${counts[ATTESTED]} attested (no producer). A tick is only ever computed from recorded evidence._`,
  );
  return lines.join("\n");
}

/**
 * The QA checklist `/asf verify` emits. It carries the same classes so the
 * agent cannot present a self-attested item as a verified one.
 */
export function renderChecklist() {
  const lines = ["# ASF QA checklist", ""];
  for (const item of DOD_ITEMS) {
    lines.push(`- [ ] ${item.text}`);
    lines.push(`      class ${item.klass} (${KLASS_LABEL[item.klass]}); enforced by ${item.enforcedBy}`);
  }
  return lines.join("\n");
}
