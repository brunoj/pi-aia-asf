/**
 * What a gap IS: whether the agent can close it, and whether two gap sets are the
 * same question.
 *
 * Split out of `settle.mjs` (0.21.11): classifying a gap and deciding what to do
 * about it are different questions, and together they outgrew the file limit ASF
 * enforces on everyone else. Re-exported from `settle.mjs`, so no caller changed.
 */

const PARK_PATTERNS = [
  { re: /plan approval|gate 5|approve the plan/i, reason: "plan-approval", question: "Approve the plan so the run can proceed?" },
  { re: /credential|api key|secret|token|permission denied|unauthorised|unauthorized|access denied/i, reason: "unobtainable-credential", question: "ASF cannot obtain a credential or permission this run needs — can you supply it?" },
  { re: /irreversible|force-?push|drop (the )?(table|database|data)|delete (the )?(branch|release) with unmerged/i, reason: "irreversible-action", question: "The only remaining step is irreversible with no safe path — do you authorise it?" },
  { re: /cannot be inferred|either\/or|choose between|which (of the )?(two|options)/i, reason: "deliverable-shaping-choice", question: "A choice that changes the deliverable's shape cannot be inferred from the artifacts — which option?" },
];

/** A lint or a typecheck is not a test run; the floor must not be closable by one. */
export const CHECK_ONLY = /\b(eslint|tsc|typecheck|lint|prettier|biome|check)\b/;

/**
 * Gaps an autonomous agent CANNOT close, because closing them means a human
 * typing something ASF has no tool for (a slash command, a click, a key).
 *
 * This is the 2026-11-07 loop: the gate demanded "/asf health", which is a pi
 * slash command. The agent has no tool that records a health verdict, so it
 * could never clear the gap, and every settle asked again — an autonomous loop
 * steered forever at a wall. A gap of that shape is a REPORTING item, never a
 * blocker: the delivery report says it is unverified, and the run settles.
 *
 * Anything the agent CAN do (run tests, run the asf_health tool, verify in the
 * browser, add a trace) stays a blocker. When you add a gate, it must have an
 * agent-side action; if it does not, it belongs here.
 */
const HUMAN_ONLY = /\/asf\s+\w+|type\s+\/|ask the (po|user|human)|needs? (your|the po's?) (input|approval|key)/i;

/** Can the agent close this gap itself? */
export function agentClosable(gap) {
  return !HUMAN_ONLY.test(String(gap || ""));
}

/**
 * Split gaps into what may BLOCK and what is only REPORTED. Every caller that
 * builds a missing list goes through this, so a gate cannot quietly start
 * blocking on something the agent has no hands for.
 */
export function splitGaps(gaps = []) {
  const blocking = [];
  const reported = [];
  for (const g of gaps) (agentClosable(g) ? blocking : reported).push(g);
  return { blocking, reported };
}

export function classifyPark(missing = []) {
  for (const m of missing) {
    for (const p of PARK_PATTERNS) {
      if (p.re.test(m)) return { reason: p.reason, question: p.question, item: m };
    }
  }
  return null;
}

/** Stable identity of a steer: the exact set of gaps it asks about. */
export function steerFingerprint(missing = []) {
  return [...missing].map((m) => String(m).replace(/\s+/g, " ").trim()).sort().join("|");
}

/**
 * Decide whether the session may settle.
 *
 * @param {object} ledger     the evidence ledger
 * @param {object} opts
 * @param {'small'|'standard'|'major'} [opts.scale]
 * @param {boolean} [opts.webTouched]
 * @param {number} [opts.continuationsSoFar]   steers issued so far (legacy name, kept)
 * @param {string[]} [opts.seenSteers]         fingerprints already issued
 * @param {boolean} [opts.sourceMutated]       this run changed source
 * @param {boolean} [opts.testRunRecorded]     a real test run was recorded
 * @param {string[]} [opts.reportFields]
 * @param {string[]} [opts.untracedMet]       ids of specs marked met IN THIS RUN without outcome+codePath
 */
/** The floor for an active run: source changed ⇒ a *test* run, not a check. */
