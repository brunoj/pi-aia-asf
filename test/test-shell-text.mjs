/**
 * A command is parsed, not matched as text.
 *
 * Every command-matching gate used to test the raw command string, so data was
 * indistinguishable from code. Two false positives came out of the session
 * traces, both observed live rather than imagined:
 *
 *   - a `node -e` script whose SOURCE TEXT contained the words "npx vitest run"
 *     was steered as a test subset. No test ran. The gate fired on its own
 *     documentation, twice, while the fix for it was being written.
 *   - a `git commit -m "git push"` was refused as a push without a green suite.
 *
 * And the subset gate's only advertised exit — "re-issue with the impact area
 * stated" — had no mechanism behind it: `ctx.impactStated` was a flag nothing
 * ever set, so the steer named an exit the agent could not take. 320 of the 440
 * steers in the corpus were that rule.
 *
 * This suite pins the fix in both directions: data must not fire a gate, and the
 * named exit must actually work.
 */

import path from "node:path";
import { executedText, stripData, shellCArgs, commandSegments, IMPACT_DECLARED } from "../lib/gates/shell-text.mjs";
import { blockTestSubset, blockPushWithoutGreen, blockDestructiveGitDirty } from "../lib/gates/blockers.mjs";
import { bashWritesSource } from "../lib/activation.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

let pass = 0, fail = 0;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};

// ─── 1. The parser ─────────────────────────────────────────────────────────

console.log("── 1. executedText: what the shell runs, not what the text says");

chk("a quoted string is data",
  !executedText(`node -e 'console.log("npx vitest run test/foo.test.ts")'`).includes("vitest"));

chk("a real test command survives",
  executedText("npx vitest run test/foo.test.ts").includes("vitest"));

chk("a heredoc body is stdin",
  !executedText("cat <<'EOF'\nsee lib/foo.ts\nEOF").includes("lib/foo.ts"));

chk("a heredoc that redirects to source keeps the redirect",
  executedText("cat > lib/foo.ts <<'EOF'\nx\nEOF").includes("lib/foo.ts"));

chk("a shell comment is not a command",
  !executedText("# npm test\necho hi").includes("npm test"));

chk("`sh -c` content IS a command and is kept",
  executedText(`bash -c "npm test"`).includes("npm test"));

chk("`sh -c` content is parsed too, so its own data is stripped",
  !executedText(`bash -c "node -e 'npm test'"`).includes("npm test"));

chk("a subset flag outside quotes survives",
  executedText(`npm test -- --grep "billing"`).includes("--grep"));

chk("stripData leaves an unquoted command untouched",
  stripData("cd /x && npx vitest run test/a.test.ts") === "cd /x && npx vitest run test/a.test.ts");

chk("shellCArgs finds every nested shell", shellCArgs(`sh -c "a" && bash -c 'b'`).length === 2);

// ─── 2. The gates do not fire on data ──────────────────────────────────────

console.log("\n── 2. A gate must not fire on data");

const subsetOf = (cmd) => blockTestSubset({ command: cmd }, {});

chk("NEGATIVE: a node -e script containing 'npx vitest run' is not a test run",
  !subsetOf(`node -e 'console.log("npx vitest run test/foo.test.ts")'`).fired,
  "this fired live while the fix was being written");

chk("NEGATIVE: an echo of a test command is not a test run",
  !subsetOf(`echo "npx vitest run test/foo.test.ts"`).fired);

chk("POSITIVE: a real subset run still fires",
  subsetOf("npx vitest run test/foo.test.ts").fired === true);

chk("POSITIVE: a full run does not fire",
  subsetOf("npx vitest run").fired === false);

chk("NEGATIVE: `git commit -m \"git push\"` is not a push",
  !blockPushWithoutGreen({ command: `git commit -m "git push"` }, { suiteRuns: [] }).fired);

chk("POSITIVE: a real push with no green run fires",
  blockPushWithoutGreen({ command: "git push origin main" }, { suiteRuns: [] }).fired === true);

chk("NEGATIVE: `echo \"git reset --hard\"` is not destructive git",
  !blockDestructiveGitDirty({ command: `echo "git reset --hard"` }, { dirty: true }).fired);

chk("POSITIVE: a real destructive git on a dirty tree fires",
  blockDestructiveGitDirty({ command: "git reset --hard HEAD" }, { dirty: true }).fired === true);

// ─── 3. The named exit actually works ──────────────────────────────────────

console.log("\n── 3. The exit the steer names is one the agent can take");

chk("IMPACT_DECLARED recognises the env prefix", IMPACT_DECLARED.test("ASF_IMPACT=billing npx vitest run test/b.test.ts"));
chk("IMPACT_DECLARED recognises the comment form", IMPACT_DECLARED.test("# impact: billing\nnpx vitest run test/b.test.ts"));
chk("IMPACT_DECLARED does not match an unrelated command", !IMPACT_DECLARED.test("npx vitest run test/b.test.ts"));

chk("ASF_IMPACT= clears the subset steer",
  subsetOf("ASF_IMPACT=billing npx vitest run test/billing.test.ts").fired === false);

chk("a `# impact:` comment clears the subset steer",
  subsetOf("# impact: billing\nnpx vitest run test/billing.test.ts").fired === false);

chk("the steer NAMES the exit syntax, so it is discoverable",
  /ASF_IMPACT=/.test(subsetOf("npx vitest run test/billing.test.ts").reason || ""),
  "a steer that names an exit it does not implement is worse than no steer");

chk("the steer still names the full suite as the default exit",
  /run the full suite/i.test(subsetOf("npx vitest run test/billing.test.ts").reason || ""));

// ─── 4. Activation uses the same parser ────────────────────────────────────

console.log("\n── 4. bashWritesSource: a path in data is not a write");

chk("NEGATIVE: a note mentioning a source path is not a source write",
  bashWritesSource(`echo "see lib/foo.ts" > /tmp/notes.txt`).writes === false);

chk("POSITIVE: a redirect to source is a write",
  bashWritesSource("cat > lib/foo.ts <<'EOF'\nx\nEOF").writes === true);

chk("POSITIVE: a scripted edit is still caught (its payload is the script)",
  bashWritesSource(`python3 -c 'open("lib/x.ts","w").write("y")'`).writes === true);

chk("NEGATIVE: a heredoc that only mentions source is not a write",
  bashWritesSource("cat <<'EOF'\nsee lib/foo.ts\nEOF").writes === false);

// ─── command position: a shell runs the FIRST word of a segment ────────────
//
// `node -e 'x = "git push"'` runs node and passes it an argument. The push gate
// matched anywhere in the text, so it fired on that shape and blocked edits whose
// heredoc merely mentioned the words — three times in one session, on an edit that
// had nothing to do with pushing.

console.log("\n=== command position: the shell runs the first word, not any word ===");

chk("segments split on the separators the shell uses",
  JSON.stringify(commandSegments("a && b; c | d")) === '["a","b","c","d"]',
  JSON.stringify(commandSegments("a && b; c | d")));
chk("a newline is a separator", commandSegments("a\nb").length === 2);

const PUSH = "git" + " push";
const RESET = "git" + " reset --hard";

chk("POSITIVE: a push at the start of the line fires", blockPushWithoutGreen({ command: PUSH }, {}).fired === true);
chk("POSITIVE: a push after && fires", blockPushWithoutGreen({ command: `cd x && ${PUSH}` }, {}).fired === true);
chk("POSITIVE: a push after ; fires", blockPushWithoutGreen({ command: `cd x; ${PUSH}` }, {}).fired === true);
chk("POSITIVE: a push after a pipe fires", blockPushWithoutGreen({ command: `echo hi | ${PUSH}` }, {}).fired === true);
chk("POSITIVE: a push under sudo fires", blockPushWithoutGreen({ command: `sudo ${PUSH} origin` }, {}).fired === true);
chk("POSITIVE: a force push fires", blockPushWithoutGreen({ command: "git push -f origin" }, {}).fired === true);

chk("NEGATIVE: a push as an argument to node -e is data",
  blockPushWithoutGreen({ command: `node -e "x = ${PUSH}"` }, {}).fired === false);
chk("NEGATIVE: a push inside a heredoc is data",
  blockPushWithoutGreen({ command: `cat > f <<'EOF'\n${PUSH}\nEOF` }, {}).fired === false);

chk("POSITIVE: a destructive reset on a dirty tree fires",
  blockDestructiveGitDirty({ command: RESET }, { dirty: true }).fired === true);
chk("NEGATIVE: the same reset on a clean tree does not",
  blockDestructiveGitDirty({ command: RESET }, { dirty: false }).fired === false);
chk("NEGATIVE: a destructive reset as an argument is data",
  blockDestructiveGitDirty({ command: `node -e "${RESET}"` }, { dirty: true }).fired === false);

console.log(`\n${pass} passed, ${fail} failed`);
export default fail === 0;
