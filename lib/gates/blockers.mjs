/**
 * `tool_call` blockers (P40) — the objectively blockable, and nothing else.
 *
 * A rule that is decidable from the tool input plus session state should be
 * enforced at the moment of the action, not minutes later by the agent's own
 * reflection. Four qualify. Anything that needs judgement stays a finding,
 * because a gate that guesses is worse than no gate — it trains everyone to
 * route around gates.
 *
 * **Autonomy rule (normative for every ASF gate).** ASF is an autonomous loop;
 * a gate must not become a round-trip to a human. `block: true, reason` returns
 * the reason **to the model**, so blocking is agent-facing feedback — no gate
 * here calls any UI to seek approval. The load-bearing corollary: **every
 * blocker has an autonomous exit the agent can take itself.** A blocker whose
 * only exit is a human decision is misdesigned and belongs in the report, not
 * in the path.
 *
 * **Fail-safe is stated per rule, never inherited.** pi's semantics are that a
 * crashing `tool_call` handler blocks the tool. That is right for the secret
 * rule and wrong for the convenience rules, so `failSafe` is explicit below.
 */

// The green-run rule lives with the ledger that records the runs, so the exit
// floors and the recorder cannot drift apart.
import { greenFullRun } from "./suite-runs.mjs";
import { refusalStage, RULE_TEXT } from "./refusals.mjs";
// Match what the shell RUNS, not the text of the command. A quoted string is
// data: `node -e '... "npx vitest run" ...'` runs node, not a test.
import { executedText, commandSegments, IMPACT_DECLARED } from "./shell-text.mjs";
// Proportionality for subsets: a subset that covers every changed file is the
// right run, not a shortcut. Without this the gate fired 655 times in one session.
import { blockTestSubset, blockCompoundTestExit } from "./subset-gate.mjs";

// Re-exported so the gate keeps one public name: it moved file, not API.
export { blockTestSubset, blockCompoundTestExit };

// ─── (a) secret written to a tracked path ──────────────────────────────────
//
// No self-service bypass: the autonomous exit (do not write the secret) costs
// the agent nothing and weakens nothing.

const SECRET_PATTERNS = [
  { name: "private key block", re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { name: "AWS access key id", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "AWS secret access key assignment", re: /\baws_secret_access_key\b\s*[:=]\s*["'][A-Za-z0-9/+=]{40}["']/i },
  { name: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: "OpenAI-style key", re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/ },
  { name: "GitHub token", re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { name: "Slack token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: "Stripe key", re: /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{20,}\b/ },
  { name: "JWT", re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
];

/** Paths that are never "tracked" for this purpose. */
const SECRET_EXEMPT = /(^|\/)(\.env(\.[^/]+)?|\.gitignore|\.git\/|node_modules\/|.*\.example$|.*\.sample$|test\/fixtures\/|.*\.md$)/;

export function blockSecretWrite(input, ctx = {}) {
  const path = str(input, ["path", "filePath", "file_path", "file"]);
  const content = str(input, ["content", "newText", "new_string", "text"]);
  if (!path || content == null) return { fired: false, scanned: 0 };

  const tracked = ctx.trackedPaths ? ctx.trackedPaths(path) : !SECRET_EXEMPT.test(path);
  if (!tracked) return { fired: false, scanned: 1, detail: `exempt path ${path}` };

  for (const p of SECRET_PATTERNS) {
    if (p.re.test(content)) {
      return {
        fired: true,
        scanned: 1,
        rule: "secret-in-tracked-file",
        reason:
          `refusing to write what looks like a ${p.name} into "${path}". ` +
          `Autonomous exit: read it from the environment or a git-ignored .env, ` +
          `or add the path to .gitignore and write it there. This blocker has no ` +
          `bypass, because not writing the secret is always available to you.`,
      };
    }
  }
  return { fired: false, scanned: 1 };
}

// ─── (c) push/publish with no recorded full-suite green ─────────────────────

// Command position only. A shell runs the FIRST word of a segment, so `git push`
// as an argument to `node -e` is data, not an action — and the gate fired on that
// shape repeatedly, blocking edits whose heredoc merely mentioned the words.
// `sudo`/`env`/`time` are the wrappers that still run what follows them.
const PUSH_CMD = /^(?:sudo\s+|env\s+|time\s+)*(?:git\s+push|(?:npm|pnpm|yarn)\s+publish|npx\s+semantic-release|gh\s+release\s+create)\b/;

/** Does any segment of this command line start with a push/publish? */
function isPushCommand(executed) {
  return commandSegments(executed).some((segment) => PUSH_CMD.test(segment));
}

export function blockPushWithoutGreen(input, ctx = {}) {
  const command = str(input, ["command"]);
  if (!command) return { fired: false, scanned: 0 };
  const executed = executedText(command);
  if (!isPushCommand(executed)) return { fired: false, scanned: 0 };
  // A dry run is read off the command, which is the only place it can appear:
  // `ctx.dryRun` was a hook no caller ever passed, so it was a second answer to
  // a question the command already answers.
  if (/--dry-run\b/.test(executed)) return { fired: false, scanned: 1, detail: "dry run" };

  // The LAST full run, green, and started after the last source change. A green
  // that any earlier run left behind is not evidence about the code being pushed.
  const green = greenFullRun(ctx.suiteRuns, ctx.lastMutationAt);
  if (green.ok) return { fired: false, scanned: 1, detail: "last full suite run green, after the last edit" };

  return {
    fired: true,
    scanned: 1,
    rule: "push-without-recorded-green",
    reason:
      `refusing to push/publish: ${green.why}. ` +
      `Autonomous exit: run the full suite, and once it exits 0 this is unblocked. ` +
      `The gate never moves — the suite does.`,
  };
}

// ─── (d) destructive git with a dirty tree ──────────────────────────────────

// Command position only, for the same reason as PUSH_CMD: `git reset --hard` inside
// a quoted argument is text, and a gate that cannot tell text from an action blocks
// the wrong thing.
const DESTRUCTIVE_GIT = /^(?:sudo\s+|env\s+|time\s+)*git\s+(reset\s+--hard|clean\s+-[a-zA-Z]*f[a-zA-Z]*|checkout\s+--\s|restore\s+--source|stash\s+(drop|clear)|push\s+(-f|--force))\b/;

export function blockDestructiveGitDirty(input, ctx = {}) {
  const command = str(input, ["command"]);
  if (!command) return { fired: false, scanned: 0 };
  const executed = executedText(command);
  if (!commandSegments(executed).some((segment) => DESTRUCTIVE_GIT.test(segment))) {
    return { fired: false, scanned: 0 };
  }
  if (/\bgit\s+clean\s+-n\b|--dry-run\b/.test(executed)) return { fired: false, scanned: 1, detail: "dry run" };
  if (!ctx.dirty) return { fired: false, scanned: 1, detail: "tree is clean" };

  return {
    fired: true,
    scanned: 1,
    rule: "destructive-git-dirty-tree",
    reason:
      `refusing a destructive git command while the working tree is dirty — it would discard uncommitted work. ` +
      `Autonomous exit: commit the work, or stash it with a message, then re-run.`,
  };
}

// ─── Registry ──────────────────────────────────────────────────────────────

/**
 * The four blockers. `failSafe` says what happens when the blocker itself
 * throws: `block` for the secret rule (a broken secret check must not let a
 * secret through), `allow` for the three convenience rules (a broken convenience
 * check must not stop the loop — and it reports itself rather than passing
 * silently).
 */
export const BLOCKERS = [
  { name: "secret-in-tracked-file", run: blockSecretWrite, failSafe: "block", switch: "gate.block.secret", criticality: "high", bypassable: false, mode: "block" },
  // Steer, never refuse: it blocked 71 times in 18 days, 64 of them repeats of
  // the same gate in one session, and the completion floor already requires a
  // test before the run can be called done. Refusing was pure friction.
  { name: "test-subset-without-impact", run: blockTestSubset, failSafe: "allow", switch: "gate.block.testSubset", criticality: "low", bypassable: true, mode: "steer" },
  { name: "test-exit-from-trailing-step", run: blockCompoundTestExit, failSafe: "allow", switch: "gate.block.compoundTestExit", criticality: "high", bypassable: true, mode: "steer" },
  { name: "push-without-recorded-green", run: blockPushWithoutGreen, failSafe: "allow", switch: "gate.block.pushGate", criticality: "high", bypassable: true, mode: "block" },
  { name: "destructive-git-dirty-tree", run: blockDestructiveGitDirty, failSafe: "allow", switch: "gate.block.destructiveGit", criticality: "medium", bypassable: true, mode: "block" },
];

/**
 * The floor that must not fail open.
 *
 * A fenced handler that returns "allow" on its own internal error hands anyone
 * who can make the *other* code throw a way past the irreversibility floor — the
 * secret rule would be disabled by a bug in a config read. So when the gate
 * could not run, the rules whose `failSafe` is `block` are re-run from the raw
 * tool input alone, with no context to fail on; and if even one of those throws,
 * that is a refusal, not a pass.
 */
export function failSafeBlock(input) {
  for (const b of BLOCKERS) {
    if (b.failSafe !== "block") continue;
    let res;
    try {
      res = b.run(input, {});
    } catch {
      res = { fired: true, reason: `${b.name} could not run, and it guards an irreversible action.` };
    }
    if (res?.fired) return { block: true, reason: `${b.name}: ${res.reason || "refused"}` };
  }
  return undefined;
}

function str(input, keys) {
  if (!input || typeof input !== "object") return null;
  for (const k of keys) {
    const v = input[k];
    if (typeof v === "string" && v.length) return v;
  }
  return null;
}

/**
 * Run the enabled blockers over one tool call.
 *
 * Returns `{ block: true, reason }` in pi's shape, or `null` to allow. Every
 * result — fired or not — is returned in `verdicts` so the ledger can record
 * what was actually examined.
 */
/** A blocker whose own check threw: block-by-design rules hold, the rest degrade. */
function failedCheck(b, err) {
  return { gate: b.name, fired: b.failSafe === "block", scanned: 0, error: err };
}

/** One fired blocker → the refusal decision the caller acts on. */
function refusal(b, v, { verdicts, steers }) {
  const fingerprint = `${b.name}|${String(v.reason || "").slice(0, 160)}`;
  const stage = refusalStage(b.name, v.reason || "");
  if (stage >= 3) {
    return {
      block: true,
      park: {
        reason: `repeated-refusal:${b.name}`,
        question: `The same refusal (${b.name}) has fired ${stage} times in this session and the agent keeps returning to it — do you authorise the action, or direct a different approach?`,
        item: v.reason,
      },
      reason: `${b.name}: refused for the ${stage}th identical time — parked for the PO rather than refused again.`,
      rule: b.name,
      refusalStage: stage,
      verdicts,
      steers,
    };
  }
  return {
    block: true,
    reason: `${b.name}: ${v.reason}`,
    rule: b.name,
    ruleText: stage >= 2 ? RULE_TEXT[b.name] : null,
    refusalStage: stage,
    fingerprint,
    verdicts,
    steers,
  };
}

/** Run one blocker; returns the verdict, or the decision that ends the loop. */
function runBlocker(b, input, { ctx, toolName, acc } = {}) {
  let v;
  try {
    v = b.run(input, { ...ctx, toolName });
  } catch (e) {
    const err = (e && e.message) || String(e);
    acc.verdicts.push(failedCheck(b, err));
    if (b.failSafe === "block") {
      return {
        block: true,
        reason: `${b.name}: the check itself failed (${err}) and this rule blocks on failure by design — a secret check that cannot run is not a pass. Fix the check or record a structured n/a.`,
        verdicts: acc.verdicts,
      };
    }
    return null; // degrade to allow, reported
  }
  acc.verdicts.push({ gate: b.name, ...v });
  if (!v.fired) return null;
  // A steer-mode gate never refuses: it records the guidance and lets the call
  // through. The completion floor is what makes the work happen.
  if (b.mode === "steer" || v.steerOnly) {
    acc.steers.push({ gate: b.name, reason: v.reason });
    return null;
  }
  return refusal(b, v, acc);
}

export function evaluateBlockers(toolName, input, { ctx = {}, enabled = {} } = {}) {
  const acc = { verdicts: [], steers: [] };
  for (const b of BLOCKERS) {
    if (enabled[b.switch] === false) {
      acc.verdicts.push({ gate: b.name, fired: false, scanned: 0, skipped: "disabled" });
      continue;
    }
    const decision = runBlocker(b, input, { ctx, toolName, acc });
    if (decision) return decision;
  }
  return { block: false, verdicts: acc.verdicts, steers: acc.steers };
}
