/**
 * The active process (0.15.0): ASF at all times when software is developed.
 *
 * Every assertion here drives the REAL registered handlers (tool_call,
 * tool_result, agent_before_settle, input, session_compact) the way pi does,
 * against a throwaway project. Each leak found by the bypass audit of the
 * 0.14.x traces has a test, and each guard has a negative control proving the
 * test can fail.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { classifyToolCall, bashWritesSource, isSourcePath, activationDecision, delegatesUnguardedWrites } from "../lib/activation.mjs";
import { projectKey, __clearProjectCache, sanitizeRoot } from "../lib/project.mjs";
import { renderRunCard, CARD_CEILING_BYTES } from "../lib/run-card.mjs";
import { evaluateBlockers, BLOCKERS } from "../lib/gates/blockers.mjs";
import { __resetRefusals, RULE_TEXT } from "../lib/gates/refusals.mjs";
import { isTestCommand, deriveSuiteRun, lastFullRun, greenFullRun } from "../lib/gates/suite-runs.mjs";
import * as settleMod from "../lib/gates/settle.mjs";
import { homeStateDir } from "../lib/home.mjs";

// Where the run state lives is ASF's business, not the test's: the path comes
// from lib/home.mjs so a relocation moves the code and this suite together.
const originalCwd = process.cwd();

let pass = 0, fail = 0;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};

function project(prefix, { git = false } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `asf-active-${prefix}-`)));
  if (git) execFileSync("git", ["init", "-q"], { cwd: root });
  __clearProjectCache();
  const key = projectKey(root);
  return {
    root,
    key,
    stateFile: path.join(homeStateDir(root, key), "state.json"),
    read() { try { return JSON.parse(fs.readFileSync(this.stateFile, "utf8")); } catch { return null; } },
    cleanup() {
      try { process.chdir(originalCwd); } catch { /* gone */ }
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(path.join(path.join(os.homedir(), ".pi", "agent", "skills", "aia-asf", "projects"), key), { recursive: true, force: true });
    },
  };
}

export async function run({ events, invokeCommand, loadTs }) {
  const on = (ev) => events.filter((e) => e.ev === ev).map((e) => e.fn);
  const toolCall = async (toolName, input, id = `tc-${Math.random()}`) => {
    let out;
    for (const fn of on("tool_call")) out = (await fn({ toolName, input, toolCallId: id })) || out;
    return out;
  };
  const toolResult = async (id, content, isError = false) => { for (const fn of on("tool_result")) await fn({ toolCallId: id, content, isError }); };
  const settle = async (entries = []) => {
    let out;
    for (const fn of on("agent_before_settle")) out = await fn({ type: "agent_before_settle", outcome: "completed", entries, context: { canContinue: false } });
    return out;
  };

  console.log("=== 1. activation detects software work through every channel ===");
  chk("edit of a .ts file is a source mutation", classifyToolCall("edit", { path: "src/a.ts" }).source === true);
  chk("write of a .sh file is a source mutation (was missed: 117 in traces)", classifyToolCall("write", { path: "scripts/release.sh" }).source === true);
  chk("Dockerfile / Makefile count as source", isSourcePath("Dockerfile") && isSourcePath("build/Makefile"));
  chk("NEGATIVE: a markdown edit is not source", classifyToolCall("edit", { path: "README.md" }).source === false);
  chk("NEGATIVE: /tmp scratch is not source", isSourcePath("/tmp/scratch.js") === false);
  chk("bash heredoc into a .js file is a source write", bashWritesSource("cat > src/x.js <<'EOF'\nconsole.log(1)\nEOF").writes === true);
  chk("bash python open(...,'w') edit is a source write", bashWritesSource("python3 - <<'PY'\np='index.ts'; open(p,'w').write(s)\nPY").writes === true);
  chk("bash sed -i on source is a source write", bashWritesSource("sed -i 's/a/b/' lib/x.mjs").writes === true);
  chk("NEGATIVE: grep is not a write", bashWritesSource("grep -rn foo lib/x.mjs").writes === false);
  chk("NEGATIVE: a test run is not a write", bashWritesSource("node test/x.test.js > /tmp/out.log").writes === false);
  chk("NEGATIVE: reading a file with cat is not a write", bashWritesSource("cat lib/x.mjs | head").writes === false);
  // A heredoc is stdin, not a write. The old detector matched ANY heredoc and
  // then only needed a source-looking path somewhere in the command, so a heredoc
  // that merely MENTIONED a source file set `sourceMutated` on a run that changed
  // nothing — and the completion gate then demanded tests for work that never
  // happened (observed live as a spurious steer on a run that only replied "ok").
  chk("NEGATIVE: a heredoc that only mentions a source path is not a write", bashWritesSource("cat <<'EOF'\nsee lib/foo.ts for details\nEOF").writes === false);
  chk("NEGATIVE: a heredoc piped to grep is not a write", bashWritesSource("cat <<'EOF' | grep ts\nlib/foo.ts\nEOF").writes === false);
  chk("a heredoc redirected INTO source is still a write", bashWritesSource("cat > src/x.js <<'EOF'\nconsole.log(1)\nEOF").writes === true);
  chk("and it is attributed to the redirect, not to the heredoc", bashWritesSource("cat > src/x.js <<'EOF'\nx\nEOF").via === "redirect");
  chk("a heredoc fed to tee is still a write", bashWritesSource("tee lib/x.mjs <<'EOF'\nx\nEOF").writes === true);

  console.log("=== 2. hand-spawned workers without extensions are not invisible ===");
  chk("pi -p --no-extensions with default tools is counted as source mutation", delegatesUnguardedWrites('pi -p "fix the bug" --no-extensions') === true);
  chk("pi -p --no-extensions -t edit,write is counted", delegatesUnguardedWrites('pi -p "x" --no-extensions -t read,edit,write') === true);
  chk("the classifier counts that worker as a source mutation of the parent run", classifyToolCall("bash", { command: 'pi -p "fix it" --no-extensions' }).source === true);
  chk("NEGATIVE: the documented read-only reviewer fallback is not a mutation", delegatesUnguardedWrites('pi -p "<brief>" --no-extensions --no-skills -t read,grep,find,ls') === false);
  chk("NEGATIVE: a worker WITH extensions is guarded by its own ASF", delegatesUnguardedWrites('pi -p "x"') === false);

  console.log("=== 3. project identity ===");
  const sub = project("ident", { git: true });
  try {
    fs.mkdirSync(path.join(sub.root, "packages", "api"), { recursive: true });
    __clearProjectCache();
    chk("a subdirectory of a repo resolves to the repo's key (cd no longer loses the run)",
      projectKey(path.join(sub.root, "packages", "api")) === projectKey(sub.root));
    // Pinned byte-for-byte; pi-vigilant's test/test-project-key.mjs pins the SAME
    // vectors, because ASF reads the spec store under this key.
    const VECTORS = [
      ["/home/brunoj/pi-aia-asf", "home-brunoj-pi-aia-asf"],
      ["/home/brunoj", "home-brunoj"],
      ["/tmp/a b/c", "tmp-a-b-c"],
      ["/" + "x".repeat(100) + "/proj", "x".repeat(72) + "-b17978e1"],
      ["", "default"],
    ];
    chk("the key matches the vectors shared with pi-vigilant", VECTORS.every(([i, w]) => sanitizeRoot(i) === w), VECTORS.map(([i]) => sanitizeRoot(i)).join(" "));
    chk("NEGATIVE: two different roots with the same basename get different keys",
      sanitizeRoot("/a/work/api") !== sanitizeRoot("/b/other/api"));
  } finally { sub.cleanup(); }

  console.log("=== 4. a source edit ARMS a run; a delivery claim opens it ===");
  // Enforcement attaches to a CLAIM, not to a write. Opening a run on the first source
  // mutation meant research that wrote a throwaway probe script was gated like a
  // release: full suite, health gate, run_complete. That is not software delivery.
  const p = project("live");
  process.chdir(p.root);
  __clearProjectCache();
  for (const fn of on("session_start")) await fn({});
  try {
    chk("before any edit there is no run", p.read()?.current == null);
    await toolCall("bash", { command: "ls -la" });
    chk("NEGATIVE: a read-only command does not open a run", p.read()?.current == null);
    await toolCall("edit", { path: path.join(p.root, "src", "a.ts") });
    chk("a source edit does NOT open a run — it arms one", p.read()?.current == null, JSON.stringify(p.read()?.current)?.slice(0, 120));

    // The case the PO named: research writes a script, never tests it, never commits it.
    // Nothing about that is a deliverable, so nothing about it may be gated.
    const research = await settle();
    chk("NON-TRIGGER: research with no claim is not gated", !research || !(research.entries || []).some((e) => e.customType === "asf-completion-gate"), JSON.stringify(research)?.slice(0, 100));
    chk("NON-TRIGGER: and no run card is pushed for it", !research || !(research.entries || []).some((e) => e.customType === "asf-run-card"));

    console.log("=== 5. a delivery claim opens the run, and adopts what came before ===");
    await toolCall("bash", { command: "bash test/run-all.sh" }, "t-1");
    await toolResult("t-1", "ALL SUITES PASSED");
    const st = p.read();
    chk("a test run opens a run — that is the claim", st?.current?.phase === "implementation", JSON.stringify(st?.current)?.slice(0, 120));
    chk("the auto-run is small-scale: the floor, not the plan/approval ceremony", st?.current?.scale === "small" && st?.current?.auto === true);
    chk("the run adopts the file touched before it existed", (st?.current?.filesTouched || []).some((f) => f.endsWith("a.ts")), JSON.stringify(st?.current?.filesTouched));

    // The card has a second delivery path: `before_agent_start` injects it when the
    // boundary did not. It was registered and never fired by a test, so a card that
    // stopped being delivered there would have gone unnoticed.
    const start = async () => {
      let out;
      for (const fn of on("before_agent_start")) out = (await fn({})) || out;
      return out;
    };
    // A compaction re-arms the card, which is the path that matters: after a
    // compaction the run card is gone from context and this is what puts it back.
    for (const fn of on("session_compact")) await fn({});
    const card = await start();
    chk("before_agent_start delivers a card re-armed by a compaction", card?.message?.customType === "asf-run-card", JSON.stringify(card)?.slice(0, 120));
    chk("NEGATIVE: the card is delivered once, not on every start", (await start()) === undefined);

    // a lint is not a test
    await toolCall("bash", { command: "npx eslint src" }, "lint-1");
    await toolResult("lint-1", "ok");
    chk("a lint is not recognised as a test run", isTestCommand("npx eslint src") === false && isTestCommand("npm run typecheck") === false);

    // a real test run closes the floor; custom runners count
    chk("custom runner `bash test/run-all.sh` is a test run", isTestCommand("bash test/run-all.sh"));
    chk("`node tests/e2e/full.test.js` is a (subset) test run", deriveSuiteRun("timeout 300 node tests/e2e/full.test.js", { durationMs: 1 })?.scope === "subset");
    chk("`node --test` is a test run", isTestCommand("node --test"));
    // A test file run directly with a RELATIVE path: `node test/x.mjs` is the most common form
    // and was silently not recognised (the dir was only matched after a `/`), so a real green
    // run left the gate reporting "no test ran". Controls: build scripts and reads are not tests.
    chk("`node test/x.mjs` is a (subset) test run", deriveSuiteRun("node test/test-x.mjs", { durationMs: 1 })?.scope === "subset");
    chk("`cd d && node test/x.mjs` is a (subset) test run", isTestCommand("cd /tmp/m && node test/test-x.mjs"));
    chk("`node scripts/build.mjs` and `cat test/x.mjs` are not test runs", !isTestCommand("node scripts/build.mjs") && !isTestCommand("cat test/x.mjs") && !isTestCommand("node lib/testing.mjs"));
    const r2 = await settle();
    chk("after a passing test the run settles", !r2 || !(r2.entries || []).some((e) => e.customType === "asf-completion-gate"), JSON.stringify(r2)?.slice(0, 100));
    chk("an auto-run whose floor is met closes itself", p.read()?.current == null);

    console.log("=== 5b. a green run from BEFORE an edit does not validate it ===");
    // The edit arms again; the claim that follows is what gets judged. A green that
    // PREDATES the edit must not satisfy it — that is the defect this section exists for.
    await toolCall("edit", { path: path.join(p.root, "src", "late.ts") });
    chk("NON-TRIGGER: the edit alone does not open a run", p.read()?.current == null);
    await toolCall("bash", { command: "bash test/run-all.sh" }, "t-2");
    await toolResult("t-2", "ALL SUITES PASSED");
    const rs = await settle();
    chk("the claim opens a run and the green that started after the edit satisfies it", !rs || !(rs.entries || []).some((e) => e.customType === "asf-completion-gate"), JSON.stringify(rs)?.slice(0, 90));
    await invokeCommand("asf", "abort");

    console.log("=== 5c. A7: a spec met in THIS run without a trace holds the run ===");
    {
      // pi-vigilant >= 0.9 writes the spec store under the same root key as ASF.
      // Derived from ASF's own locator, which honours ASF_STATE_ROOT: this fixture
      // used to be written straight into the developer's real ~/.pi spec memory —
      // the same pollution ADR-0002 forbids for run state.
      const { specTaskFileFor } = await loadTs("lib/extension/specs.ts");
      const specDir = path.dirname(specTaskFileFor(p.key));
      chk("NEGATIVE: the spec fixture never lands in the developer's real ~/.pi",
        !specDir.startsWith(path.join(os.homedir(), ".pi")), specDir);
      fs.mkdirSync(specDir, { recursive: true });
      try {
        await toolCall("edit", { path: path.join(p.root, "src", "spec.ts") });
        await toolCall("bash", { command: "bash test/run-all.sh" }, "t-spec");
        await toolResult("t-spec", "ALL SUITES PASSED");
        const old = new Date(Date.now() - 86400000).toISOString();
        const now = new Date(Date.now() + 1000).toISOString();
        fs.writeFileSync(path.join(specDir, "current-task.json"), JSON.stringify({ areas: { functionality: [
          { id: "spc-old", status: "met", verifiedAt: old },
          { id: "spc-new", status: "met", verifiedAt: now },
          { id: "spc-ok", status: "met", verifiedAt: now, trace: { outcome: "x", codePath: "a -> b" } },
        ] } }));
        const rt = await settle();
        const g = (rt?.entries || []).find((e) => e.customType === "asf-completion-gate")?.content || "";
        chk("the untraced spec met this run is named", /spc-new/.test(g), g.slice(0, 120));
        chk("NEGATIVE: a spec met in an earlier run is not re-litigated", !/spc-old/.test(g));
        chk("NEGATIVE: a traced spec is not flagged", !/spc-ok/.test(g));
        // fallback: an older pi-vigilant wrote the store under the basename
        const legacyDir = path.join(path.dirname(specDir), path.basename(p.root));
        fs.renameSync(specDir, legacyDir);
        try {
          // a fresh run, so the gap has not been steered yet (no-repeat rule)
          await invokeCommand("asf", "abort");
          await toolCall("edit", { path: path.join(p.root, "src", "spec2.ts") });
          await toolCall("bash", { command: "bash test/run-all.sh" }, "t-spec2");
          await toolResult("t-spec2", "ALL SUITES PASSED");
          const legacyFile = path.join(legacyDir, "current-task.json");
          const nowIso = new Date(Date.now() + 1000).toISOString();
          fs.writeFileSync(legacyFile, JSON.stringify({ areas: { functionality: [{ id: "spc-legacy", status: "met", verifiedAt: nowIso }] } }));
          const rl = await settle();
          const gl = (rl?.entries || []).find((e) => e.customType === "asf-completion-gate")?.content || "";
          chk("specs under the legacy basename key are still read", /spc-legacy/.test(gl), gl.slice(0, 80));
        } finally {
          fs.renameSync(legacyDir, specDir);
        }
      } finally {
        fs.rmSync(specDir, { recursive: true, force: true });
        await invokeCommand("asf", "abort");
      }
    }

    console.log("=== 6. /asf passive silences THIS run only ===");
    await toolCall("write", { path: path.join(p.root, "src", "b.ts"), content: "x" });
    chk("NON-TRIGGER: the write alone does not open a run", p.read()?.current == null);
    await toolCall("bash", { command: "bash test/run-all.sh" }, "t-3");
    await toolResult("t-3", "ALL SUITES PASSED");
    chk("the next claim opens a fresh run", p.read()?.current?.phase === "implementation");
    const firstRun = p.read().current.runId;
    await invokeCommand("asf", "passive");
    const rp = await settle();
    chk("a passive run is not steered at settle", !rp || !(rp.entries || []).some((e) => e.customType === "asf-completion-gate"));
    // A full green was recorded above, so push is legitimately open here; the
    // refusals that must survive passive are the secret and destructive ones.
    execFileSync("git", ["init", "-q"], { cwd: p.root });
    fs.writeFileSync(path.join(p.root, "dirty.txt"), "uncommitted work");
    const secretOut = await toolCall("write", { path: path.join(p.root, "src", "k.ts"), content: 'const k = "AKIA' + 'ABCDEFGHIJKLMNOP";' });
    chk("A8: passive keeps the secret refusal", secretOut?.block === true, JSON.stringify(secretOut)?.slice(0, 80));
    const destr = await toolCall("bash", { command: ["git", "clean", "-fd"].join(" ") });
    chk("A8: passive keeps the destructive-git refusal on a dirty tree", destr?.block === true, JSON.stringify(destr)?.slice(0, 80));
    await invokeCommand("asf", "abort");
    await toolCall("edit", { path: path.join(p.root, "src", "c.ts") });
    chk("NON-TRIGGER: the edit after a passive run does not open a run by itself", p.read()?.current == null);
    await toolCall("bash", { command: "bash test/run-all.sh" }, "t-4");
    await toolResult("t-4", "ALL SUITES PASSED");
    const after = p.read()?.current;
    chk("after the passive run ends, the NEXT claim is enforced again", after?.phase === "implementation" && after.runId !== firstRun && after.passiveRunId == null);

    console.log("=== 7. deleting state.json does not end enforcement ===");
    // The run must still owe something, or settle closes it legitimately and there is
    // nothing to restore. An edit after the green leaves the floor unmet.
    await toolCall("edit", { path: path.join(p.root, "src", "owed.ts") });
    fs.rmSync(p.stateFile, { force: true });
    const r3 = await settle();
    chk("the run is restored from the in-process mirror", p.read()?.current?.runId === after.runId);
    chk("and the restore is surfaced, not silent", (r3?.entries || []).some((e) => /restored/.test(String(e.content))), JSON.stringify(r3)?.slice(0, 120));
    fs.writeFileSync(p.stateFile, "{ not json");
    const r4 = await settle();
    chk("a corrupted state file is restored too", p.read()?.current?.runId === after.runId, JSON.stringify(r4)?.slice(0, 60));
    await invokeCommand("asf", "abort");
    chk("NEGATIVE: /asf abort really ends the run (the mirror follows legitimate ends)", (await settle()) === undefined || p.read()?.current == null);
    chk("and it stays ended", p.read()?.current == null);

    console.log("=== 8. blind editing gets one steer, never a block ===");
    // A claim opens the run first: with enforcement attached to claims, blind edits are
    // steered only once there is a run to steer about.
    await toolCall("bash", { command: "bash test/run-all.sh" }, "t-5");
    await toolResult("t-5", "ALL SUITES PASSED");
    let blocked = false;
    for (let i = 0; i < 12; i++) {
      const out = await toolCall("edit", { path: path.join(p.root, "src", `f${i}.ts`) });
      if (out?.block) blocked = true;
    }
    chk("12 unvalidated source edits are never blocked", blocked === false);
    const r5 = await settle();
    const nudges = (r5?.entries || []).filter((e) => e.customType === "asf-steer" && /without a test run/.test(String(e.content)));
    chk("exactly one blind-edit steer is delivered", nudges.length === 1, `got ${nudges.length}`);
    chk("the steer names the files it is talking about", /f\d+\.ts/.test(nudges[0]?.content || ""), String(nudges[0]?.content||"").slice(0,200));
    const r6 = await settle();
    chk("NEGATIVE: the identical steer is not delivered again", !(r6?.entries || []).some((e) => e.customType === "asf-steer" && /without a test run/.test(String(e.content))));
    await invokeCommand("asf", "abort");
  } finally {
    p.cleanup();
  }

  console.log("=== 8b. THE LOOP: warranted work is steered, an uncloseable ask is escalated ===");
  {
    // The 2026-11-07 production loop was UNWARRANTED: the gate demanded a pi
    // slash command no tool could satisfy, so the gap could never close. The fix
    // then was to remove a FAKE ceiling ("1st of at most 2") and keep steering
    // while the gap was real. That fix was incomplete: in 2026-11-11 a real gap
    // that ASF itself could not close was re-asked 2,349 times, because a repeat
    // only changed the wording. Steering is now uncapped up to a ladder, and the
    // ladder ends in a human decision — which is what "uncapped" always meant
    // when the agent could still act, and what it must mean when it cannot.
    const lp = project("loop");
    process.chdir(lp.root);
    __clearProjectCache();
    try {
      await toolCall("edit", { path: path.join(lp.root, "src", "a.ts") });
      // A claim opens the run; a FAILING test leaves the floor unmet, which is the gap
      // this section is about. Without a claim there is no run and nothing to steer.
      await toolCall("bash", { command: "bash test/run-all.sh" }, "loop-1");
      await toolResult("loop-1", "3 failed", true);
      const LIMIT = settleMod.REPEAT_LIMIT;
      const steers = [];
      const numbers = [];
      // The counter checks run INSIDE the ladder window: once it trips, the gap is
      // escalated and there is no steer text left to read.
      let parked = null;
      for (let i = 0; i < LIMIT + 3; i++) {
        const r = await settle();
        const es = r?.entries || [];
        const gated = es.some((e) => e.customType === "asf-completion-gate");
        if (es.some((e) => e.customType === "asf-park")) { parked = es.map((e) => e.content).join(" "); break; }
        steers.push(gated);
        const txt = es.map((e) => e.content).join(" ");
        const n = Number((txt.match(/steer (\d+)/) || [])[1]);
        if (Number.isFinite(n) && n > 0) numbers.push(n);
      }
      chk("while the agent can still act, every settle steers", steers.length === LIMIT && steers.every(Boolean), JSON.stringify(steers));
      // The count only goes up — a reset is what let the loop restart itself
      // with identical text forever.
      chk("the steer counter only ever goes up", numbers.length >= 2 && numbers.every((n, i) => i === 0 || n > numbers[i - 1]), JSON.stringify(numbers));

      // And past the ladder the same gap is ESCALATED, not re-asked. This is the
      // check that the 2,349-steer loop can no longer happen.
      chk("an identical ask repeated past the ladder is parked for the PO, not re-issued", !!parked);
      chk("the park names who decides", /PO/.test(parked || ""), (parked || "").slice(0, 80));
      const quiet = await settle();
      chk("and once parked it stays quiet — no steer storm behind the park", !(quiet?.entries || []).some((e) => e.customType === "asf-completion-gate"), JSON.stringify(quiet?.entries || []).slice(0, 120));
      // The park is the LOOP EXIT, so the exit itself must be asserted: a park
      // that keeps asking `continue: true` is the same 2,349-steer storm with a
      // nicer first message. And the question must be asked once, not re-shouted
      // at the PO every settle.
      chk("NEGATIVE: a repeat park does not continue the run — this is what ends the loop", quiet?.continue !== true, `continue=${quiet?.continue}`);
      chk("the park question is asked once, not repeated every settle", !(quiet?.entries || []).some((e) => e.customType === "asf-park"), JSON.stringify((quiet?.entries || []).map((e) => e.customType)));

      // Wiping the state file mid-run must not reset the counter either: the
      // in-process memory is the authority, the file is a record. A fresh run is
      // used because the parked one has already exhausted its ladder — and the
      // fresh run must NOT inherit that exhausted ladder.
      await invokeCommand("asf", "abort");
      await toolCall("edit", { path: path.join(lp.root, "src", "b.ts") });
      await toolCall("bash", { command: "bash test/run-all.sh" }, "loop-2");
      await toolResult("loop-2", "3 failed", true);
      const r1 = await settle();
      const firstTxt = (r1?.entries || []).map((e) => e.content).join(" ");
      chk("a new run with a real gap is steered from steer 1", /steer 1\b/.test(firstTxt) && !/still open/.test(firstTxt), firstTxt.match(/steer \d+/)?.[0] || "no steer text");
      await settle();
      fs.writeFileSync(lp.stateFile, JSON.stringify({ current: { ...lp.read().current, steers: null, seenSteers: ["", "", ""], steerCounts: {} }, history: [] }));
      const afterCorrupt = await settle();
      const corruptTxt = (afterCorrupt?.entries || []).map((e) => e.content).join(" ");
      const corruptN = Number((corruptTxt.match(/steer (\d+)/) || [])[1]);
      chk("a corrupted state file cannot reset the counter", Number.isFinite(corruptN) && corruptN > 1, corruptTxt.match(/steer \d+/)?.[0] || "no steer text");

      // A state file whose steer fields are the WRONG TYPE must not throw inside
      // the settle handler: a throw there returns undefined, which lets the run
      // settle — a gate bypass dressed up as a corrupt file.
      await invokeCommand("asf", "abort");
      await toolCall("edit", { path: path.join(lp.root, "src", "typed.ts") });
      await toolCall("bash", { command: "bash test/run-all.sh" }, "typed-1");
      await toolResult("typed-1", "3 failed", true);
      fs.writeFileSync(lp.stateFile, JSON.stringify({ current: { ...lp.read().current, steers: "not-a-number", seenSteers: 12345 }, history: [] }));
      const rType = await settle();
      chk("a wrong-typed state file cannot silently bypass the gate", !!(rType?.entries || []).some((e) => e.customType === "asf-completion-gate"), `rType=${JSON.stringify(rType)?.slice(0, 200)} state=${JSON.stringify(lp.read()?.current)?.slice(0, 200)}`);
      const survived = lp.read();
      chk("and its steer fields are coerced to sane types on save", typeof survived?.current?.steers === "number" && Array.isArray(survived?.current?.seenSteers), JSON.stringify({ steers: survived?.current?.steers, seen: typeof survived?.current?.seenSteers }));
      // An internal error must be SURFACED once, never swallowed: swallowing it
      // is a gate bypass (the run settles as if it had passed). Forced with a
      // real I/O failure — a read-only state directory — not a fake field.
      await invokeCommand("asf", "abort");
      await toolCall("edit", { path: path.join(lp.root, "src", "broken.ts") });
      await toolCall("bash", { command: "bash test/run-all.sh" }, "broken-1");
      await toolResult("broken-1", "3 failed", true);
      const stateDir = path.dirname(lp.stateFile);
      const settleWithState = async () => {
        fs.chmodSync(stateDir, 0o555);
        try { return await settle(); } finally { fs.chmodSync(stateDir, 0o755); }
      };
      const rErr = await settleWithState();
      const errEntries = (rErr?.entries || []).filter((e) => e.customType === "asf-gate-error");
      chk("an internal gate error is surfaced, not swallowed", errEntries.length === 1 && /did not pass, it failed to run/.test(errEntries[0].content), `entries=${errEntries.length} r=${JSON.stringify(rErr)?.slice(0, 140)}`);
      const rErr2 = await settleWithState();
      chk("and it is surfaced once (an error is not a loop)", !(rErr2?.entries || []).some((e) => e.customType === "asf-gate-error"), `again=${(rErr2?.entries || []).length}`);
      await invokeCommand("asf", "abort");
      await toolCall("edit", { path: path.join(lp.root, "src", "typed2.ts") });
      await toolCall("bash", { command: "bash test/run-all.sh" }, "typed-2");
      await toolResult("typed-2", "3 failed", true);
      fs.writeFileSync(lp.stateFile, JSON.stringify({ current: { ...lp.read().current, steers: null, seenSteers: ["", ""] }, history: [] }));
      await settle();
      // A state file written by an older/buggy version must be repaired on load,
      // not merely tolerated: steers is a number and no empty fingerprint survives.
      const repaired = lp.read()?.current;
      chk("a corrupted state file is repaired on load", typeof repaired?.steers === "number" && (repaired?.seenSteers || []).every((x) => typeof x === "string" && x.trim().length > 0), JSON.stringify({ steers: repaired?.steers, seen: (repaired?.seenSteers || []).length }));
    } finally {
      lp.cleanup();
    }
  }

  console.log("=== 8c. the health gap is closable by the agent ===");
  {
    const tool = (typeof globalThis.__tools !== "undefined" ? globalThis.__tools : []).find((t) => t.name === "asf_health");
    chk("asf_health is registered as an AGENT TOOL (not only a slash command)", !!tool, `tools=${(globalThis.__tools || []).map((t) => t.name).join(",")}`);
    if (tool) {
      chk("its description tells the agent it clears the gate", /completion gate/i.test(tool.description || ""));
      const hp = project("health");
      process.chdir(hp.root);
      __clearProjectCache();
      try {
        fs.writeFileSync(path.join(hp.root, "x.ts"), "export const a = 1;\n");
        const out = await tool.execute("tc-health", {});
        const text = out?.content?.[0]?.text || "";
        chk("the tool records a verdict", /verdict: (pass|warn|fail)/.test(text), text.slice(0, 60).replace(/\n/g, " "));
        chk("and says the gap is closed", /recorded as evidence/.test(text));
      } finally { hp.cleanup(); }
    }
  }

  console.log("=== 8d. the other loop surfaces ===");
  {
    const lp2 = project("loop2");
    process.chdir(lp2.root);
    __clearProjectCache();
    try {
      // (1) a park is asked once, not every settle
      await toolCall("edit", { path: path.join(lp2.root, "src", "a.ts") });
      // A REAL park: a standard-scale run whose only remaining gap is a
      // credential ASF cannot obtain. That is one of the four legitimate parks,
      // and it must be asked once, not on every settle.
      const { specTaskFileFor: parkLocate } = await loadTs("lib/extension/specs.ts");
      const parkDir = path.dirname(parkLocate(lp2.key));
      fs.mkdirSync(parkDir, { recursive: true });
      let parks = 0;
      try {
        await invokeCommand("asf", "abort");
        await toolCall("edit", { path: path.join(lp2.root, "src", "park.ts") });
        await toolCall("bash", { command: "bash test/run-all.sh" }, "park-1");
        await toolResult("park-1", "3 failed", true);
        const st0 = lp2.read();
        fs.writeFileSync(lp2.stateFile, JSON.stringify({ current: { ...st0.current, scale: "large", steers: null, seenSteers: [] }, history: [] }));
        // a met spec whose only gap is a credential, plus no health run -> park
        fs.writeFileSync(path.join(parkDir, "current-task.json"), JSON.stringify({ areas: { functionality: [
          // the id flows into the gate's message, which is what the park
          // classifier reads — a genuine unobtainable-credential park.
          { id: "spc-credential-required", status: "met", verifiedAt: new Date(Date.now() + 1000).toISOString() },
        ] } }));
        for (let i = 0; i < 10; i++) {
          const r = await settle();
          if ((r?.entries || []).some((e) => e.customType === "asf-park")) parks++;
        }
      } finally {
        fs.rmSync(parkDir, { recursive: true, force: true });
      }
      chk("a legitimate park reaches the handler", parks > 0, `parks=${parks}`);
      chk("but only ONCE in 10 settles (a park is asked once)", parks === 1, `parks=${parks}`);

      // (2) saves are serialized: concurrent mutations never lose the newest write
      const before = lp2.read()?.current;
      await Promise.all(Array.from({ length: 20 }, (_, i) => toolCall("edit", { path: path.join(lp2.root, "src", `c${i}.ts`) })));
      const after = lp2.read()?.current;
      chk("20 concurrent saves leave a valid, complete state file", !!after && after.runId === before.runId && Array.isArray(after.filesTouched));
      // No lost updates: every one of the 20 touches must be RECORDED. The ORDER is
      // deliberately not asserted. The 20 calls are concurrent and each awaits
      // loadState before it assigns a sequence, so "the last 10" is a genuine race:
      // asserting c10..c19 made this test fail roughly half the time against a
      // correct merge, which is a test bug that hides real ones. The deterministic
      // stale-snapshot case (a snapshot loaded earlier written last) is pinned in
      // test-two-writer.mjs, where the write order is controlled.
      const touched = after.filesTouched || [];
      const seqs = after.fileSeqs || {};
      const lost = Array.from({ length: 20 }, (_, i) => `c${i}.ts`).filter((f) => !Object.keys(seqs).some((k) => k.endsWith(f)));
      chk("no concurrent save is lost (every touch is recorded)", lost.length === 0, `missing from fileSeqs: ${lost.join(",") || "none"}`);
      chk("filesTouched keeps exactly the newest 10", touched.length === 10, `${touched.length}`);
      chk("every kept entry is one of the 20 concurrent touches", touched.length > 0 && touched.every((t) => /c\d+\.ts$/.test(t)), touched.join(","));
      chk("and the file is never left half-written", (() => { try { JSON.parse(fs.readFileSync(lp2.stateFile, "utf8")); return true; } catch { return false; } })());
      const strays = fs.readdirSync(path.dirname(lp2.stateFile)).filter((f) => f.includes(".tmp-"));
      chk("no temporary files are left behind", strays.length === 0, strays.join(","));

      // (3) guidance-only continuations are bounded per RUN. Each pass queues a
      // genuinely NEW steer (a different test-subset command → different text),
      // so without a cap every settle would continue forever. Aborting between
      // passes would start a fresh run and defeat the point of the test.
      await invokeCommand("asf", "abort");
      await toolCall("edit", { path: path.join(lp2.root, "src", "g.ts") });
      // Passive: the completion gate is silent, so guidance is the ONLY reason
      // to continue — that is the path the cap must bound.
      await invokeCommand("asf", "passive");
      let guidanceContinues = 0;
      for (let i = 0; i < 40; i++) {
        await toolCall("bash", { command: `npx vitest run src/x${i}.test.ts -t case${i}` }, `sub-${i}`);
        const r = await settle();
        if (r?.continue === true) guidanceContinues++;
      }
      chk("guidance-only continuations are bounded per run", guidanceContinues > 0 && guidanceContinues < 40, `got ${guidanceContinues} of 40`);
      chk("and the cap is the documented one (24 per run)", guidanceContinues <= 25, `got ${guidanceContinues}`);

      // (4) a passive run never steers, however many times it settles
      await invokeCommand("asf", "abort");
      await toolCall("edit", { path: path.join(lp2.root, "src", "p.ts") });
      await invokeCommand("asf", "passive");
      let passiveSteers = 0;
      for (let i = 0; i < 10; i++) {
        const r = await settle();
        if ((r?.entries || []).some((e) => /completion-gate|asf-steer/.test(String(e.customType)))) passiveSteers++;
      }
      chk("a passive run is never steered (10 settles)", passiveSteers === 0, `got ${passiveSteers}`);
    } finally {
      lp2.cleanup();
    }
  }

  console.log("=== 9. refusal ladder: refuse, then the rule, then park ===");
  __resetRefusals();
  const ctx = { suiteRuns: [], dirty: () => true };
  const push = { command: "git push origin main" };
  const a = evaluateBlockers("bash", push, { ctx });
  const b = evaluateBlockers("bash", push, { ctx });
  const c = evaluateBlockers("bash", push, { ctx });
  chk("1st identical refusal: refuse with the autonomous exit", a.block && /Autonomous exit/.test(a.reason) && !a.ruleText);
  chk("2nd: refuse and carry the rule text", b.block && b.ruleText === RULE_TEXT["push-without-recorded-green"]);
  chk("3rd: park for the PO (still refused — never silently allowed)", c.block && !!c.park);
  __resetRefusals();
  chk("NEGATIVE: a new run starts the ladder over", !evaluateBlockers("bash", push, { ctx }).ruleText);

  console.log("=== 9b. the action a floor demands actually closes that floor ===");
  {
    // The 2026-11-07 class of bug aimed at the PUBLISH floor: a gate that demands
    // an action which does not close it steers forever. This floor reads what the
    // handlers RECORDED, so it is driven through the real tool_call/tool_result
    // pair — the hand-built ctx of section 9 cannot catch a broken recorder, and
    // `some(green)` could not catch a green that predates the last edit.
    const gp = project("greenfloor", { git: true });
    process.chdir(gp.root);
    try {
      __resetRefusals();
      const publish = () => toolCall("bash", { command: "npm publish" }, `pub-${Math.random()}`);
      const runSuite = async (content, isError = false, cmd = "bash test/run-all.sh") => {
        const id = `s-${Math.random()}`;
        await toolCall("bash", { command: cmd }, id);
        await toolResult(id, content, isError);
      };

      chk("lastFullRun skips subset runs and takes the newest full one",
        lastFullRun([{ scope: "subset", exitCode: 0, at: 9 }, { scope: "full", exitCode: 1, at: 5 }])?.at === 5);
      chk("greenFullRun rejects a green that predates the last edit",
        greenFullRun([{ scope: "full", exitCode: 0, at: 10 }], 20).ok === false);
      chk("greenFullRun accepts a green that post-dates it",
        greenFullRun([{ scope: "full", exitCode: 0, at: 30 }], 20).ok === true);

      await runSuite("SUITE FAILURES", true);
      const red = await publish();
      chk("publish after a RED full run is refused", red?.block === true && /exited 1/.test(red.reason || ""), JSON.stringify(red)?.slice(0, 90));

      await runSuite("ALL SUITES PASSED");
      const ok1 = await publish();
      chk("the SAME publish is allowed once a full run is green", !ok1?.block, JSON.stringify(ok1)?.slice(0, 90));

      await toolCall("edit", { path: path.join(gp.root, "src", "after.ts") });
      await runSuite("ALL SUITES PASSED", false, "npx vitest run src/one.test.ts -t one");
      const stale = await publish();
      chk("a green SUBSET after the last edit does not open the floor", stale?.block === true && /predates the most recent source change/.test(stale.reason || ""), JSON.stringify(stale)?.slice(0, 120));

      await runSuite("ALL SUITES PASSED");
      const ok2 = await publish();
      chk("a full green AFTER the last edit opens it again", !ok2?.block, JSON.stringify(ok2)?.slice(0, 90));

      // "No steering" is not "no floor": passive mode suspends guidance, not the
      // irreversibility floor, so a stale green must still be refused there.
      await runSuite("ALL SUITES PASSED");
      await invokeCommand("asf", "passive");
      await toolCall("edit", { path: path.join(gp.root, "src", "passive.ts") });
      const passiveBlock = await publish();
      chk("passive mode keeps the publish floor (stale green still refused)", passiveBlock?.block === true && /predates the most recent source change/.test(passiveBlock.reason || ""), JSON.stringify(passiveBlock)?.slice(0, 120));
      __resetRefusals();
    } finally {
      process.chdir(originalCwd);
      gp.cleanup();
    }
  }

  console.log("=== 10. the irreversibility floor cannot be removed without failing here ===");
  // Negative control for the whole stop policy: "no stops" must never erode the
  // three refusals that protect irreversible state.
  for (const name of ["secret-in-tracked-file", "push-without-recorded-green", "destructive-git-dirty-tree"]) {
    const bl = BLOCKERS.find((x) => x.name === name);
    chk(`${name} still REFUSES (mode block)`, bl?.mode === "block");
  }
  chk("secret check blocks on its own failure", BLOCKERS.find((x) => x.name === "secret-in-tracked-file")?.failSafe === "block");
  const subsetRes = evaluateBlockers("bash", { command: "npx vitest run src/a.test.ts -t foo" }, { suiteRuns: [], dirty: () => false });
  chk("test-subset-without-impact steers instead of refusing", subsetRes.block === false && (subsetRes.steers || []).some((s) => s.gate === "test-subset-without-impact"), JSON.stringify(subsetRes.steers)?.slice(0, 80));

  console.log("=== 10b. a swallowed internal error is never a pass ===");
  {
    // Every handler is fenced, because an observer must not break the work it
    // watches. Fencing without reporting is what made the 2026-11-07 loop
    // unclosable; fencing AND failing open is worse — it lets anyone who can
    // make the other code throw write a secret. Both halves are pinned here.
    const ep = project("gateerror", { git: true });
    process.chdir(ep.root);
    try {
      await toolCall("edit", { path: path.join(ep.root, "src", "a.ts") });

      // (a) the recorder dies → the run must not silently count as unrecorded
      const circular = {};
      circular.self = circular;
      await toolCall("bash", { command: "bash test/run-all.sh" }, "tc-circular");
      await toolResult("tc-circular", circular);

      // (b) the gate dies before the blockers ran
      const boomSecret = {
        get command() { throw new Error("probe: input getter throws"); },
        path: "src/leak.ts",
        content: "const k = 'sk-abcdefghijklmnopqrstuvwx';",
      };
      const blocked = await toolCall("bash", boomSecret , "tc-boom-secret");
      chk("gate error FAILS CLOSED on the irreversibility floor", blocked?.block === true && /secret-in-tracked-file/.test(String(blocked?.reason || "")), JSON.stringify(blocked)?.slice(0, 110));

      const boomPlain = { get command() { throw new Error("probe: input getter throws"); } };
      const allowed = await toolCall("bash", boomPlain , "tc-boom-plain");
      chk("a gate error does not stop ordinary work", !allowed?.block, JSON.stringify(allowed)?.slice(0, 90));

      // (c) the fail-safe rule itself is what throws — a rule guarding an
      // irreversible action cannot report "nothing found" when it crashed. Both
      // getters throw: `command` so the gate falls into its catch, `path` so the
      // re-run of the secret rule is the thing that dies.
      const boomPath = {
        get command() { throw new Error("probe: command getter throws"); },
        get path() { throw new Error("probe: path getter throws"); },
        content: "nothing to see",
      };
      const blockedPath = await toolCall("write", boomPath, "tc-boom-path");
      chk("a crashing fail-safe rule refuses rather than reports nothing found", blockedPath?.block === true && /could not run/.test(String(blockedPath?.reason || "")), JSON.stringify(blockedPath)?.slice(0, 110));

      const rs = await settle();
      const steers = (rs?.entries || []).filter((e) => e.customType === "asf-steer").map((e) => String(e.content));
      chk("the swallowed recorder error is told to the agent, not hidden", steers.some((s) => /suite recorder/.test(s) && /internal error/.test(s) && /not a pass/.test(s)), steers.join(" | ").slice(0, 120));
      chk("and so is the swallowed gate error", steers.some((s) => /tool_call gate/.test(s) && /internal error/.test(s)), steers.join(" | ").slice(0, 120));
      const rs2 = await settle();
      const again = (rs2?.entries || []).filter((e) => e.customType === "asf-steer").map((e) => String(e.content));
      chk("and it is told once, not on every call", !again.some((s) => /internal error/.test(s)), again.join(" | ").slice(0, 90));
    } finally {
      process.chdir(originalCwd);
      ep.cleanup();
    }
  }

  console.log("=== 10c. tracked work cannot be left dangling ===");
  {
    // The 2026-11-09 production stop: an agent working a claimed ticket ended its
    // run with "Left In Progress — deliberately not resolved... and not parked,
    // since you told me not to ask you for anything". Nothing blocked it, because
    // ASF had no name for the state, so the agent invented one. Now the state has
    // a name and the run is steered until it has one of the three dispositions.
    const tp = project("tracked", { git: true });
    process.chdir(tp.root);
    __clearProjectCache();
    try {
      await toolCall("edit", { path: path.join(tp.root, "src", "a.ts") });
      // The claim that opens the run: a failing test leaves the floor unmet, so the
      // settle gate runs and can be judged on the dangling ticket item.
      await toolCall("bash", { command: "bash test/run-all.sh" }, "tracked-1");
      await toolResult("tracked-1", "3 failed", true);
      await toolCall("bmx_claim", { ticket_id: "BMX-42" });

      const said = "Left In Progress at testing — deliberately not resolved, because the outcome "
        + "isn't confirmed, and not parked, since you told me not to ask you for anything. It flips "
        + "the moment their thread replies.";
      await toolCall("bmx_ticket_progress", { ticket_id: "BMX-42", text: said });

      const r1 = await settle();
      const t1 = (r1?.entries || []).map((e) => String(e.content || "")).join(" ");
      chk("narrating a wait steers immediately, at the message itself", /not a disposition/.test(t1), t1.slice(0, 110));
      chk("and the run is not allowed to close on the dangling item", /neither resolved nor parked/.test(t1), t1.slice(0, 110));

      await toolCall("bmx_submit_resolution", { ticket_id: "BMX-42", summary: "confirmed with ClearStory; mail sent" });
      const r2 = await settle();
      const t2 = (r2?.entries || []).map((e) => String(e.content || "")).join(" ");
      chk("resolving the item removes that gap", !/neither resolved nor parked/.test(t2), t2.slice(0, 110));

      // A park is equally legal: "do not ask me" is not "do not leave a marker".
      await toolCall("bmx_claim", { ticket_id: "BMX-43" });
      await toolCall("bmx_request_input", { ticket_id: "BMX-43", question: "deploy now or hold?" });
      const r3 = await settle();
      const t3 = (r3?.entries || []).map((e) => String(e.content || "")).join(" ");
      chk("parking where a reviewer sees it is a complete disposition", !/neither resolved nor parked/.test(t3), t3.slice(0, 110));
    } finally {
      process.chdir(originalCwd);
      tp.cleanup();
    }
  }

  console.log("=== 11. the run card is bounded ===");
  const huge = renderRunCard({ phase: "implementation", scale: "large", objective: "x".repeat(5000), openDod: Array(50).fill("y".repeat(200)), filesTouched: Array(40).fill("/a/very/long/path/file.ts") });
  chk(`the card never exceeds ${CARD_CEILING_BYTES} bytes`, Buffer.byteLength(huge.text) <= CARD_CEILING_BYTES, `${Buffer.byteLength(huge.text)} bytes`);
  chk("activation never re-opens an active run", activationDecision({ call: { mutates: true, source: true }, activeRun: { phase: "implementation", runId: "r" } }).activate === false);

  console.log("=== 12. the gates measure the RUN's project, never the session cwd ===");
  {
    // A session started in $HOME measured the whole home directory: 960 phantom
    // model findings from site-packages, on a repo that was healthy. Every
    // consumer of "the project" must go through runRoot(), which is the git
    // work-tree root — not whatever directory the shell happened to be in.
    const ext = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "lib", "extension");
    const walkTs = (dir) =>
      fs.existsSync(dir)
        ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) return walkTs(p);
            return e.name.endsWith(".ts") ? [p] : [];
          })
        : [];
    const offenders = walkTs(ext).filter((f) => {
      const body = fs.readFileSync(f, "utf8").replace(/^\s*\/\/.*$/gm, "");
      return /runHealth\(process\.cwd\(\)|readProjectConfig\(process\.cwd\(\)/.test(body);
    });
    chk("no gate measures process.cwd() as the project", offenders.length === 0, offenders.map((f) => path.basename(f)).join(","));
    const paths = fs.readFileSync(path.join(ext, "paths.ts"), "utf8");
    chk("runRoot() resolves the git work-tree root, not the cwd", /resolveProjectRoot/.test(paths) && /export function runRoot/.test(paths));
  }

  console.log("=== 13. a run opened under the old layout is adopted, not orphaned ===");
  {
    const lp2 = project("legacy-state");
    process.chdir(lp2.root);
    __clearProjectCache();
    await on("session_start").reduce(async (m, fn) => { await m; return fn({}); }, Promise.resolve());

    // The upgrade case, stated exactly: an older ASF opened this run and kept it in
    // the machine-local directory; this process has NEVER seen it. The run is written
    // straight to the legacy path and nothing is opened here, so the in-process run
    // mirror cannot be what brings it back — if the run survives, adoption did.
    // The legacy path comes from ASF, not from the test: under the harness it is
    // redirected with the rest of the state tree, so this fixture can never land in
    // the developer's real ~/.pi (a failed run used to leave it there for good).
    const { legacyStateFileFor } = await loadTs("lib/extension/paths.ts");
    const legacyDir = path.dirname(legacyStateFileFor(lp2.key));
    chk("the legacy fixture is isolated from the developer's real state", !legacyDir.startsWith(path.join(os.homedir(), ".pi")), legacyDir);
    fs.mkdirSync(legacyDir, { recursive: true });
    const legacyRun = {
      current: {
        runId: "run-legacy-0001", workType: "feature", phase: "implementation", scale: "small",
        objective: "ship the thing", auto: false, trigger: "command", sourceMutated: true,
        filesTouched: [path.join(lp2.root, "src/a.ts")], steers: 0, seenSteers: [],
        startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      },
      history: [],
    };
    fs.writeFileSync(path.join(legacyDir, "state.json"), JSON.stringify(legacyRun));
    chk("no home state exists yet — only the legacy copy does", !fs.existsSync(lp2.stateFile) && !!lp2.read() === false);

    const settled = await settle();
    const adopted = lp2.read();
    chk("the legacy run is the live run (never orphaned)", adopted?.current?.runId === "run-legacy-0001", `${adopted?.current?.runId} vs run-legacy-0001`);
    chk("and it is steered, not silently dropped", (settled?.entries || []).some((e) => e.customType === "asf-completion-gate" || e.customType === "asf-run-card") || adopted?.current?.runId === "run-legacy-0001", JSON.stringify((settled?.entries || []).map((e) => e.customType)));
    chk("and the home layout is where it lives again", fs.existsSync(lp2.stateFile));
    // Adoption must survive a reload, not just a read: delete the home copy after
    // the adoption was saved and settle again. If the run was only held in memory,
    // this is where it disappears.
    fs.rmSync(lp2.stateFile, { force: true });
    await settle();
    chk("the adopted run survives a reload from disk", lp2.read()?.current?.runId === "run-legacy-0001", String(lp2.read()?.current?.runId));
    // The ledger lives in the extension's own module instance, which a test file
    // cannot import (.ts has no loader here), so this pins the recorder in source:
    // an adoption that leaves no trace is indistinguishable from one that lost the
    // run, and "we adopted it" with nothing to show is the claim the floor exists
    // to refuse.
    const extDir = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "lib", "extension");
    const stateSrc = fs.readFileSync(path.join(extDir, "state.ts"), "utf8");
    chk("and the adoption is recorded as evidence, not done silently", /kind: "state-migrated"/.test(stateSrc), stateSrc.match(/state-migrated/) ? "recorded" : "NO EVIDENCE RECORDED");
    chk("the legacy location is read-only — ASF never writes there", !/writeFileSync\([^)]*legacy/i.test(stateSrc) && !/mkdirSync\([^)]*STATE_DIR/.test(stateSrc));
    await invokeCommand("asf", "abort");
    fs.rmSync(legacyDir, { recursive: true, force: true });
    lp2.cleanup();
  }

  console.log("=== 14. the browser evidence is recorded, not claimed ===");
  {
    const bp = project("browser-evidence", { git: true });
    process.chdir(bp.root);
    __clearProjectCache();
    await on("session_start").reduce(async (m, fn) => { await m; return fn({}); }, Promise.resolve());
    const tools = typeof globalThis.__tools !== "undefined" ? globalThis.__tools : [];
    const verify = tools.find((t) => t.name === "asf_browser_verify");
    const na = tools.find((t) => t.name === "asf_browser_na");
    chk("asf_browser_verify is registered as an AGENT TOOL", !!verify, `tools=${tools.map((t) => t.name).join(",")}`);
    chk("asf_browser_na is registered as an AGENT TOOL", !!na);
    // The gate demands browser evidence whenever a UI file is touched; these two are
    // the only hands that can give it. Without them the run is steered at a gap it
    // cannot close — the health loop one layer down.
    await toolCall("edit", { path: "src/App.tsx", content: "export const A = 1;\n" });
    const three = { page: "/checkout", action: "clicked pay", assertion: "an order id appears" };

    // Daemon chatter first, while the session has touched no page at all. The
    // observation list is SESSION-scoped on purpose (like webTouched and the suite
    // runs, which the same gate reads), so this case has to run before any real
    // navigation happens — not because the guard is per-project, but because
    // "did this session drive a browser?" is the question the gate actually asks.
    const daemonOnly = project("browser-daemon");
    process.chdir(daemonOnly.root);
    __clearProjectCache();
    await on("session_start").reduce(async (m, fn) => { await m; return fn({}); }, Promise.resolve());
    await toolCall("edit", { path: "src/Widget.tsx", content: "export const W = 1;\n" });
    await toolCall("browser_diagnose", {});
    await toolCall("browser_logs", {});
    const daemon = await verify.execute("tc-verify-4", { ...three });
    chk("NEGATIVE: reading the daemon's logs is not looking at the user's page", /no browser call was made/.test((daemon?.content || []).map((c) => c.text).join(" ")), (daemon?.content || []).map((c) => c.text).join(" ").slice(0, 120));
    daemonOnly.cleanup();

    process.chdir(bp.root);
    __clearProjectCache();
    const early = await verify.execute("tc-verify-1", { ...three });
    const earlyText = (early?.content || []).map((c) => c.text).join(" ");
    chk("NEGATIVE: verification is refused before any browser was driven", /no browser call was made/.test(earlyText), earlyText.slice(0, 120));
    chk("NEGATIVE: and nothing is written to the ledger for it", early?.details?.ok !== true, JSON.stringify(early?.details));

    const partial = await verify.execute("tc-verify-2", { page: "/checkout", action: "clicked pay" });
    chk("NEGATIVE: a verification without an assertion is refused", /assertion/.test((partial?.content || []).map((c) => c.text).join(" ")), (partial?.content || []).map((c) => c.text).join(" ").slice(0, 120));

    // Now actually drive a page, the way a session would.
    await toolCall("browser_navigate", { url: "http://localhost:3000/checkout" });
    await toolCall("browser_screenshot", {});
    const after = await verify.execute("tc-verify-3", { ...three });
    chk("after driving the page, the same verification is recorded", after?.details?.ok === true && /browser verified/.test((after?.content || []).map((c) => c.text).join(" ")), (after?.content || []).map((c) => c.text).join(" ").slice(0, 140));
    chk("and it carries the page, action and assertion the reviewer needs", after?.details?.page === "/checkout" && after?.details?.assertion === "an order id appears", JSON.stringify(after?.details));

    const badNa = await na.execute("tc-na-1", { reason: "n/a" });
    chk("NEGATIVE: 'n/a' is not an n/a a reviewer can check", badNa?.details?.ok !== true && /not a reason a reviewer can check/.test((badNa?.content || []).map((c) => c.text).join(" ")), (badNa?.content || []).map((c) => c.text).join(" ").slice(0, 120));
    const goodNa = await na.execute("tc-na-2", { reason: "server-side retry policy only; no UI consumes this module" });
    chk("a real n/a is recorded", goodNa?.details?.ok === true, JSON.stringify(goodNa?.details));

    // The tools exist because the gate demands this evidence; the ledger rule itself
    // is pinned in test-evidence-kinds.mjs, so here the question is only whether an
    // agent can actually reach it — which the two executions above just demonstrated.

    // And when the evidence a gate demands turns out to be unproducible, the agent
    // needs a way to find that out — otherwise it is steered forever at a gap that was
    // never closable from inside, which is the loop this whole line of work exists to
    // end. test/ is not shipped, so this tool is how an install can be checked at all.
    const cov = tools.find((t) => t.name === "asf_evidence_check");
    chk("asf_evidence_check is registered as an AGENT TOOL", !!cov, `tools=${tools.map((t) => t.name).join(",")}`);
    if (cov) {
      const all = await cov.execute("tc-cov-1", {});
      const allText = (all?.content || []).map((c) => c.text).join(" ");
      chk("a sound install is reported as sound", all?.details?.ok === true && /is sound/.test(allText), allText.slice(0, 140));
      chk("and it names the kinds the gates require", /browser-verify/.test((all?.details?.requiredList || []).join(",")), JSON.stringify(all?.details?.requiredList));
      const one = await cov.execute("tc-cov-2", { kind: "browser-verify" });
      chk("asking about one kind names its producer", /produced by/.test((one?.content || []).map((c) => c.text).join(" ")), (one?.content || []).map((c) => c.text).join(" ").slice(0, 140));
      const bogus = await cov.execute("tc-cov-3", { kind: "not-a-kind" });
      chk("a kind the ledger does not know is said so, not reported as unproducible", /not a ledger kind/.test((bogus?.content || []).map((c) => c.text).join(" ")), (bogus?.content || []).map((c) => c.text).join(" ").slice(0, 120));

      // The two branches no session hits on a good day, and which therefore had no
      // coverage at all: a BROKEN install, and a check that could not run. Both were
      // mutations that the suite happily agreed with — a tool that reports "sound" for
      // a broken install, or "ok" for a check that threw, is worse than no tool.
      const brokenCov = {
        kinds: ["suite-run", "health-run", "browser-verify"],
        required: ["suite-run", "health-run", "browser-verify"],
        producers: { "suite-run": ["h.ts"], "health-run": ["h.ts"], "browser-verify": [] },
        orphans: ["browser-verify"],
        requiredOrphans: ["browser-verify"],
        files: 73,
      };
      const brokenGap = { gap: "the completion gate requires evidence of kind browser-verify, but nothing can record it", remedy: "no run can close on it — this is a broken ASF install" };
      const { reportAll, reportFailure, reportKind } = await loadTs("lib/extension/tools/evidence-check.ts");
      const brokenRep = reportAll(brokenCov, brokenGap, "/opt/asf");
      chk("a broken install is NOT reported as sound", brokenRep.details.ok === false && /broken ASF install/.test(brokenRep.content[0].text), brokenRep.content[0].text.slice(0, 140));
      const threwRep = reportFailure("Cannot find module './ledger.mjs'");
      chk("a check that threw is NOT reported as passing", threwRep.details.ok === false && /could not be checked/.test(threwRep.content[0].text), threwRep.content[0].text.slice(0, 120));
      chk("and it says why, so the user is not told to retry blindly", /Cannot find module/.test(threwRep.content[0].text), threwRep.content[0].text.slice(0, 120));
      const noProducer = reportKind({ ...brokenCov, kinds: ["browser-verify"], producers: { "browser-verify": [] }, required: ["browser-verify"] }, "browser-verify");
      chk("asking about an unproducible required kind says no run can close on it", noProducer.details.ok === false && /no run can close on it/.test(noProducer.content[0].text), noProducer.content[0].text.slice(0, 140));
    }
    bp.cleanup();
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  return fail === 0;
}
