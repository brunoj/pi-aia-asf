/**
 * Evidence ledger (P42) — claims become artefacts.
 *
 * Today "I ran the full suite" and "I did not run the full suite" are two
 * sentences with no observable difference, so a completion gate has nothing to
 * check against. This module is the thing that makes P41's checks possible.
 *
 * **The rule that decides whether any of this is worth anything: entries are
 * written by the extension, derived from observed tool traffic, and there is no
 * model-callable way to append one.** If the agent could append an entry it
 * would append a convenient one, and the ledger would be theatre. The agent's
 * account of itself is testimony; what the extension watched happen is evidence.
 *
 * Entries are durable and excluded from model context (pi's documented use for
 * `appendEntry`), so this costs no prompt budget — which matters given how
 * dense ASF's instructions already are.
 *
 * Where a value cannot be observed without guessing, it is `unknown`, never 0
 * and never inferred: a check that examined nothing reports scanned: 0 and is
 * not a pass.
 */


/** Entry kinds the ledger accepts. Anything else is rejected at append time. */
export const ENTRY_KINDS = [
  "suite-run",
  "health-run",
  "browser-verify",
  "browser-na",
  "clean-room",
  "spec-transition",
  "gate-verdict",
  "gate-block",
  // The state of the branch BEFORE this run touched it — what makes a red suite
  // distinguishable from a regression. Recorded by the asf_baseline tool, which
  // runs the suite itself in a detached worktree; never claimed in prose.
  "baseline-run",
  // The ship itself. A release is a TERMINAL fact: the run's deliverable is the
  // published artifact, so a verified release is the evidence that the deliverable
  // exists. Recorded by the observer from the pipeline's own output — never claimed.
  //
  // ADR-0004 — a run with no recorded scale is judged `small`, and the default can only
  // narrow, never widen. A release entry is EVIDENCE, not a scale: recording one does
  // not raise the floor for any run, and a small run that shipped is still judged small.
  "release",
];

/**
 * Validate an entry's shape. An entry with the wrong shape is not evidence of
 * anything, and a gate that gates on shape cannot accept a prose claim.
 */
/** Per-kind validators: a table, so a new kind is a row and not a new branch. */
const VALIDATORS = {
  "suite-run": (e) => {
    if (typeof e.command !== "string" || !e.command.trim()) return "suite-run requires command";
    if (typeof e.exitCode !== "number") return "suite-run requires exitCode (number)";
    if (typeof e.durationMs !== "number") return "suite-run requires durationMs (number)";
    if (!("testCount" in e)) return "suite-run requires testCount (number, or 'unknown')";
    if (e.testCount !== "unknown" && typeof e.testCount !== "number")
      return "suite-run testCount must be a number or the string 'unknown'";
    // Optional, but recorded by the observer: the ledger is one per process, so an
    // entry that does not say where it ran cannot be told apart from a suite that
    // ran in some other checkout.
    if (e.root !== undefined && typeof e.root !== "string") return "suite-run root must be a string";
    return null;
  },
  "health-run": (e) => {
    if (!["small", "standard", "major"].includes(e.level)) return "health-run requires level (small|standard|major)";
    // `unknown` is what a measurement that threw records, and `not-measured` is
    // what a disabled or unrunnable gate records. Both were rejected here, which
    // left the gate's own "ran but produced no verdict" branch unreachable.
    if (!["pass", "warn", "fail", "unknown", "not-measured"].includes(e.verdict))
      return "health-run requires verdict (pass|warn|fail|unknown|not-measured)";
    if (typeof e.scanned !== "number") return "health-run requires scanned (number)";
    if (e.mode !== undefined && !["warn", "block"].includes(e.mode)) return "health-run mode must be warn|block";
    // Debt vs regression. Optional because an entry recorded before this rule has
    // no split, and an absent split must fail CLOSED: `healthVerdictGap` blocks
    // when `blocking` is not explicitly 0, so an old entry keeps blocking rather
    // than being read as debt it never measured.
    if (e.blocking !== undefined && (typeof e.blocking !== "number" || e.blocking < 0))
      return "health-run blocking must be a non-negative number";
    if (e.debt !== undefined && (typeof e.debt !== "number" || e.debt < 0))
      return "health-run debt must be a non-negative number";
    if (e.root !== undefined && typeof e.root !== "string") return "health-run root must be a string";
    return null;
  },
  "baseline-run": (e) => {
    if (typeof e.command !== "string" || !e.command.trim()) return "baseline-run requires command (the suite command measured at the base)";
    if (typeof e.exitCode !== "number") return "baseline-run requires exitCode (number)";
    if (!Array.isArray(e.failing)) return "baseline-run requires failing (array of failing test names)";
    if (e.scope !== "full") return "baseline-run must be a full-suite measurement (scope: full)";
    if (typeof e.head !== "string" || !e.head.trim()) return "baseline-run requires head (the commit the baseline was measured at)";
    if (e.root !== undefined && typeof e.root !== "string") return "baseline-run root must be a string";
    return null;
  },
  "browser-verify": (e) =>
    need(e, "page") || need(e, "action") || need(e, "assertion") || rootShape(e, "browser-verify"),
  "browser-na": (e) => need(e, "reason") || rootShape(e, "browser-na"),
  "clean-room": (e) =>
    need(e, "package") ||
    (["pass", "fail"].includes(e.result) ? null : "clean-room requires result (pass|fail)") ||
    rootShape(e, "clean-room"),
  "release": (e) => {
    if (need(e, "package")) return need(e, "package");
    // 07-release: "the version in package.json, the git tag, and the npm release must
    // match". The entry records the version the registry SERVED, so a mismatch is
    // visible rather than assumed away.
    if (need(e, "version")) return need(e, "version");
    if (typeof e.verified !== "boolean") return "release requires verified (boolean)";
    if (e.tag !== undefined && (typeof e.tag !== "string" || !e.tag.trim())) return "release tag must be a non-empty string when present";
    if (e.suiteRan !== undefined && typeof e.suiteRan !== "boolean") return "release suiteRan must be a boolean";
    return rootShape(e, "release");
  },
  "spec-transition": (e) => need(e, "specId") || need(e, "status") || need(e, "evidence"),
  "gate-verdict": (e) => {
    if (need(e, "gate")) return need(e, "gate");
    if (typeof e.fired !== "boolean") return "gate-verdict requires fired (boolean)";
    if (typeof e.scanned !== "number") return "gate-verdict requires scanned (number)";
    return null;
  },
  "gate-block": (e) => need(e, "gate") || need(e, "rule") || need(e, "reason"),
};

/** An optional root must be a string when present — a number here is a bug, not a tree. */
function rootShape(entry, kind) {
  return entry.root !== undefined && typeof entry.root !== "string" ? `${kind} root must be a string` : null;
}

function need(entry, k, t = "string") {
  if (typeof entry[k] !== t || (t === "string" && !entry[k].trim())) return `${entry.kind} requires "${k}" (${t})`;
  return null;
}

export function validateEntry(entry) {
  if (!entry || typeof entry !== "object") return "entry is not an object";
  if (!ENTRY_KINDS.includes(entry.kind)) return `unknown entry kind "${entry.kind}"`;
  const validate = VALIDATORS[entry.kind];
  if (!validate) return `unhandled entry kind "${entry.kind}"`;
  return validate(entry);
}

/**
 * Kinds that are STATE, not history: one entry per key, updated in place.
 *
 * A verdict answers "what does this gate say now", so every earlier copy of the
 * same gate's verdict is dead weight — and the ledger is scanned linearly by
 * `latest()` on every settle. History kinds (suite runs, health runs, baselines)
 * are deliberately absent: those are facts about distinct moments, and the
 * completion gate reads more than the last one.
 */
const STATEFUL = {
  "gate-verdict": (e) => String(e.gate || ""),
};

/**
 * Replace a stateful entry in place, or return false when there is none.
 *
 * A verdict answers "what does this gate say now", so the ones it replaces carry
 * nothing the gate reads. Keeping them was the ledger growing without bound on
 * state — 88,638 identical `gate-verdict` entries in one session, each scanned by
 * `latest()` in turn. The count is the only part of the history worth keeping.
 */
function replaceStateful(entries, entry) {
  const keyOf = STATEFUL[entry.kind];
  if (!keyOf) return false;
  const key = keyOf(entry);
  const i = entries.findIndex((e) => e.kind === entry.kind && keyOf(e) === key);
  if (i < 0) return false;
  entry.fires = (Number(entries[i].fires) || 1) + 1;
  entries[i] = entry;
  return true;
}

/**
 * The ledger itself. In-memory per session, persisted through `pi.appendEntry`
 * by the caller (index.ts) — this module is pure so it can be tested without a
 * host.
 */
export function createLedger() {
  /** @type {Array<object>} */
  const entries = [];
  /** @type {Array<string>} */
  const rejected = [];

  return {
    entries,
    rejected,
    /**
     * Append an entry. Invalid entries are REJECTED AND RECORDED, never
     * silently dropped: a ledger that quietly loses entries is worse than one
     * that refuses loudly, because the completion gate would then report an
     * absence as if it were a fact.
     */
    append(candidate, { at = new Date().toISOString() } = {}) {
      const problem = validateEntry(candidate);
      if (problem) {
        rejected.push(`${problem}`);
        return { ok: false, error: problem };
      }
      const entry = { ...candidate, at };
      if (replaceStateful(entries, entry)) return { ok: true, entry, replaced: true };
      entries.push(entry);
      return { ok: true, entry };
    },
    has(kind, predicate) {
      return entries.some((e) => e.kind === kind && (!predicate || predicate(e)));
    },
    count(kind) {
      return entries.filter((e) => e.kind === kind).length;
    },
    latest(kind) {
      for (let i = entries.length - 1; i >= 0; i--) if (entries[i].kind === kind) return entries[i];
      return null;
    },
  };
}

// The facts and the renderer live in their own modules (0.21.11) so each stays
// under the file limit ASF enforces on everyone else. Re-exported here so the
// ledger remains the one import a caller needs, and no caller had to change.
export { sessionFacts, coversProject } from "./ledger-facts.mjs";
export { renderLedger } from "./ledger-render.mjs";
