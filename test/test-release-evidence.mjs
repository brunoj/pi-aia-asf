/**
 * A release is a TERMINAL evidence kind.
 *
 * The failure this pins: shipping produced no evidence ASF could read. `npm run release`
 * is not a test command, so it recorded no `suite-run`; the only release-shaped entry
 * (`clean-room`) could BLOCK on failure but never satisfy anything on success. A run
 * whose whole deliverable was "publish version X" therefore had no way to say so, and the
 * completion gate kept demanding the evidence the release had already produced — while
 * the deploy's own files (P3) invalidated what it did produce. Measured on 2026-12-15: a
 * Betamaxx run open ten days, ten files touched, zero of them source.
 *
 * 06g: every test names the risk it derives from, has a trigger and a non-trigger, is
 * deterministic (no clock, no network, no ordering), and asserts what must NOT change.
 */

import { isReleaseCommand, deriveRelease } from "../lib/gates/release-evidence.mjs";
import { validateEntry, ENTRY_KINDS } from "../lib/gates/ledger.mjs";
import { releaseFacts, latestRelease } from "../lib/gates/release-facts.mjs";
import { sessionFacts } from "../lib/gates/ledger-facts.mjs";
import { decideSettlement } from "../lib/gates/settle.mjs";
import { checkArtifact } from "../lib/gates/dod-checks.mjs";
import { VERIFIED, UNOBSERVED } from "../lib/gates/dod-states.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { projectKey, __clearProjectCache } from "../lib/project.mjs";
import { homeStateDir } from "../lib/home.mjs";

let pass = 0;
let fail = 0;
const chk = (name, cond, detail = "") => {
  if (cond) {
    console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`);
    pass++;
  } else {
    console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`);
    fail++;
  }
};

/** A ledger stub: the facts readers only need `entries` and `latest`. */
function ledgerOf(entries = []) {
  return {
    entries,
    latest(kind) {
      const list = entries.filter((e) => e.kind === kind);
      return list.length ? list[list.length - 1] : null;
    },
  };
}

/** The real release pipeline's output, verbatim from a 0.26.0 run. */
const RELEASE_OUT = [
  // `npm test` runs inside the release pipeline, so its output is part of the release's
  // output. This is the observation `suiteRan` reads — never an assumption.
  "32 passed, 0 failed",
  "ALL SUITES PASSED",
  "── gate: publish landed ─────────────────────────────────────",
  "✅ Released 0.25.0 → v0.26.0",
  "   Tag:   v0.26.0",
  "   npm:   npm:pi-aia-asf@v0.26.0",
  "PUBLISHED ARTIFACT VERIFIED: pi-aia-asf@0.26.0 installs from the registry and the installed extension loads",
].join("\n");

const originalCwd = process.cwd();

function project(prefix) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `asf-release-${prefix}-`)));
  execFileSync("git", ["init", "-q"], { cwd: root });
  __clearProjectCache();
  const key = projectKey(root);
  return {
    root,
    key,
    stateFile: path.join(homeStateDir(root, key), "state.json"),
    read() {
      try {
        return JSON.parse(fs.readFileSync(this.stateFile, "utf8"));
      } catch {
        return null;
      }
    },
    cleanup() {
      try {
        process.chdir(originalCwd);
      } catch {
        /* gone */
      }
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

export async function run({ events, invokeCommand }) {
  // ── 1. What counts as a release command ───────────────────────────────────────
  // Risk: the observer misses a project's own release invocation, so the ship records
  // nothing and the run cannot close on it.

  console.log("=== 1. release commands, in the shapes projects run them ===");
  {
    chk("TRIGGER: npm run release", isReleaseCommand("npm run release patch"));
    chk("TRIGGER: a bare npm run release", isReleaseCommand("npm run release"));
    chk("TRIGGER: pnpm release", isReleaseCommand("pnpm run release"));
    chk("TRIGGER: the release script directly", isReleaseCommand("bash scripts/release.sh minor"));
    chk("NON-TRIGGER: npm test is not a release", !isReleaseCommand("npm test"));
    chk("NON-TRIGGER: a test runner is not a release", !isReleaseCommand("bash test/run-all.sh"));
    chk("NON-TRIGGER: npm run check is not a release", !isReleaseCommand("npm run check"));
    chk("NON-TRIGGER: a command mentioning release in prose is not one", !isReleaseCommand("echo 'npm run release'"));
    chk("NON-TRIGGER: non-string input is not a release", !isReleaseCommand(null));
  }

  // ── 2. What the release shipped ───────────────────────────────────────────────
  // Risk: the entry records a version nobody can check, or claims a ship that did not
  // verify. Both make the entry evidence of nothing while the gate accepts it as proof.

  console.log("=== 2. the entry records what the pipeline printed ===");
  {
    const ok = deriveRelease("npm run release minor", { exitCode: 0, output: RELEASE_OUT, root: "/proj" });
    chk("TRIGGER: a verified release is read", ok !== null, JSON.stringify(ok));
    chk("it names the package the registry served", ok?.package === "pi-aia-asf", ok?.package);
    chk("it names the version the registry served", ok?.version === "0.26.0", ok?.version);
    chk("it names the tag", ok?.tag === "v0.26.0", ok?.tag);
    chk("it is verified", ok?.verified === true);
    chk("it observed a test run in the pipeline's own output", ok?.suiteRan === true);
    chk("it carries the root it ran in", ok?.root === "/proj");

    // The non-triggers.
    chk("NON-TRIGGER: a non-release command yields nothing", deriveRelease("npm test", { output: RELEASE_OUT }) === null);
    chk("NON-TRIGGER: an unparseable release is NOT evidence", deriveRelease("npm run release", { exitCode: 0, output: "done" }) === null);
    chk("NON-TRIGGER: output with no package is NOT evidence", deriveRelease("npm run release", { exitCode: 0, output: "✅ Released 0.1.0 → v0.2.0" }) === null);

    // A release that failed verification, and one that exited non-zero, are both ships
    // nobody can install.
    const failed = deriveRelease("npm run release", { exitCode: 0, output: "PUBLISHED ARTIFACT NOT VERIFIED: pi-aia-asf@0.26.0 — the extension did not load" });
    chk("TRIGGER: a failed verification is recorded as unverified", failed?.verified === false, JSON.stringify(failed));
    const crashed = deriveRelease("npm run release", { exitCode: 1, output: RELEASE_OUT });
    chk("TRIGGER: a non-zero exit is unverified even when it printed VERIFIED", crashed?.verified === false);

    // suiteRan is an OBSERVATION. A pipeline that ships without testing must not get
    // the suite floor for free.
    const untested = deriveRelease("npm run release", {
      exitCode: 0,
      output: "✅ Released 0.1.0 → v0.2.0\nPUBLISHED ARTIFACT VERIFIED: pkg@0.2.0 installs",
    });
    chk("NON-TRIGGER: a pipeline that printed no test evidence records suiteRan false", untested?.suiteRan === false, JSON.stringify(untested));
    chk("and it is still a verified ship", untested?.verified === true);
  }

  // ── 3. The ledger accepts the entry, and only a complete one ──────────────────
  // Risk: a half-written entry passes validation and the gate reads a ship that cannot
  // be identified.

  console.log("=== 3. the ledger validates a release entry ===");
  {
    chk("release is a known entry kind", ENTRY_KINDS.includes("release"));
    const good = { kind: "release", package: "pkg", version: "1.2.3", tag: "v1.2.3", verified: true, suiteRan: true };
    chk("TRIGGER: a complete release entry validates", validateEntry(good) === null, String(validateEntry(good)));
    chk("NON-TRIGGER: no package is rejected", validateEntry({ ...good, package: "" }) !== null);
    chk("NON-TRIGGER: no version is rejected", validateEntry({ ...good, version: "" }) !== null);
    chk("NON-TRIGGER: verified must be a boolean", validateEntry({ ...good, verified: "yes" }) !== null);
    chk("NON-TRIGGER: an empty tag is rejected when present", validateEntry({ ...good, tag: "  " }) !== null);
    chk("a tag is optional — a pipeline that printed none records none", validateEntry({ kind: "release", package: "p", version: "1.0.0", verified: true }) === null);
    chk("NON-TRIGGER: a numeric root is rejected", validateEntry({ ...good, root: 7 }) !== null);
  }

  // ── 4. What the release means for the run ─────────────────────────────────────
  // Risk: an unverified release is read as a pass, so something published that nobody
  // installed closes a run.

  console.log("=== 4. a verified release satisfies the artifact floor, an unverified one does not ===");
  {
    const none = releaseFacts(ledgerOf([]), { root: "/proj", missing: [], reported: [] });
    chk("NON-TRIGGER: no release is not a gap — not releasing is a different kind of run", none.verified === false && none.entry === null);

    const missing = [];
    const reported = [];
    const ok = releaseFacts(ledgerOf([{ kind: "release", package: "pkg", version: "1.2.3", tag: "v1.2.3", verified: true, suiteRan: true }]), { root: "/proj", missing, reported });
    chk("TRIGGER: a verified release is verified", ok.verified === true);
    chk("TRIGGER: and it is reported, naming the version and tag", reported.some((r) => /pkg@1\.2\.3/.test(r) && /v1\.2\.3/.test(r)), JSON.stringify(reported));
    chk("and it is NOT a gap", missing.length === 0, JSON.stringify(missing));

    const missing2 = [];
    const bad = releaseFacts(ledgerOf([{ kind: "release", package: "pkg", version: "1.2.3", verified: false }]), { root: "/proj", missing: missing2, reported: [] });
    chk("TRIGGER: an unverified release is a gap", bad.verified === false && missing2.length === 1, JSON.stringify(missing2));
    chk("and the gap says what is wrong", /NOT verified/.test(missing2[0] || ""));

    // Scope: the ledger is one per process, so another checkout's ship must not close
    // this run.
    const other = latestRelease(ledgerOf([{ kind: "release", package: "pkg", version: "1.0.0", verified: true, root: "/other" }]), "/proj");
    chk("NON-TRIGGER: another checkout's release does not speak for this project", other === null);
  }

  // ── 5. The suite floor: observed, never assumed ───────────────────────────────
  // Risk: a pipeline that ships without testing gets the suite floor for free.

  console.log("=== 5. a release satisfies the suite floor only when its output showed a test run ===");
  {
    const withSuite = sessionFacts(ledgerOf([{ kind: "release", package: "pkg", version: "1.0.0", verified: true, suiteRan: true, root: "/proj" }]), { scale: "standard", root: "/proj" });
    chk("TRIGGER: a verified release that ran tests leaves no suite gap", !withSuite.missing.some((m) => /full test suite was not run/.test(m)), JSON.stringify(withSuite.missing));

    const withoutSuite = sessionFacts(ledgerOf([{ kind: "release", package: "pkg", version: "1.0.0", verified: true, suiteRan: false, root: "/proj" }]), { scale: "standard", root: "/proj" });
    chk("NON-TRIGGER: a verified release that ran no tests still owes the suite", withoutSuite.missing.some((m) => /full test suite was not run/.test(m)), JSON.stringify(withoutSuite.missing));

    // The invariant: a release does not satisfy health or browser. Those measure the
    // CODE, and the release does not measure it.
    const web = sessionFacts(ledgerOf([{ kind: "release", package: "pkg", version: "1.0.0", verified: true, suiteRan: true, root: "/proj" }]), { scale: "standard", root: "/proj", webTouched: true });
    chk("INVARIANT: a release does not satisfy the browser floor", web.missing.some((m) => /browser verification/.test(m)), JSON.stringify(web.missing));
  }

  // ── 6. The gate itself: the validation gap closes on a ship ───────────────────
  // Risk: the release is recorded but the completion gate still demands a suite run,
  // which is the loop this proposal exists to break.

  console.log("=== 6. the completion gate accepts the ship as the suite evidence ===");
  {
    const opts = { scale: "small", sourceMutated: true, testRunRecorded: false, root: "/proj" };
    const noShip = decideSettlement(ledgerOf([]), opts);
    chk("TRIGGER: without a release, a source-mutated run owes the suite", noShip.missing.some((m) => /no passing test run/.test(m)), JSON.stringify(noShip.missing));

    const shipped = decideSettlement(ledgerOf([{ kind: "release", package: "pkg", version: "1.0.0", verified: true, suiteRan: true, root: "/proj" }]), opts);
    chk("TRIGGER: a verified release that ran tests closes the validation gap", !shipped.missing.some((m) => /no passing test run/.test(m)), JSON.stringify(shipped.missing));

    const untested = decideSettlement(ledgerOf([{ kind: "release", package: "pkg", version: "1.0.0", verified: true, suiteRan: false, root: "/proj" }]), opts);
    chk("NON-TRIGGER: a release that ran no tests does NOT close it", untested.missing.some((m) => /no passing test run/.test(m)), JSON.stringify(untested.missing));
  }

  // ── 7. The DoD artifact item ──────────────────────────────────────────────────
  // Risk: the definition-of-done line about the shipped artifact stays unobserved even
  // though the ship was verified.

  console.log("=== 7. the artifact DoD item reads the ship ===");
  {
    const shipped = checkArtifact({ ledger: ledgerOf([{ kind: "release", package: "pkg", version: "1.2.3", tag: "v1.2.3", verified: true, suiteRan: true }]), root: "/proj" });
    chk("TRIGGER: a verified release verifies the artifact item", shipped.state === VERIFIED, JSON.stringify(shipped));
    chk("and it names the version and tag a reviewer can check", /pkg@1\.2\.3/.test(shipped.why) && /v1\.2\.3/.test(shipped.why), shipped.why);

    const bad = checkArtifact({ ledger: ledgerOf([{ kind: "release", package: "pkg", version: "1.2.3", verified: false }]), root: "/proj" });
    chk("TRIGGER: an unverified release leaves it unobserved", bad.state === UNOBSERVED, JSON.stringify(bad));

    const none = checkArtifact({ ledger: ledgerOf([]), root: "/proj" });
    chk("NON-TRIGGER: no release and no clean-room is unobserved, never verified", none.state === UNOBSERVED, JSON.stringify(none));
  }

  // ── 8. The real handler path ──────────────────────────────────────────────────
  // Risk: the reader is correct but nothing produces the entry, so the gate never sees
  // a ship. This drives the registered tool_call/tool_result handlers the way pi does,
  // against a throwaway project, and reads the gate's own words.

  console.log("=== 8. the handlers record the ship, and the gate reads it ===");
  {
    const on = (ev) => events.filter((e) => e.ev === ev).map((e) => e.fn);
    const toolCall = async (toolName, input, id) => {
      let out;
      for (const fn of on("tool_call")) out = (await fn({ toolName, input, toolCallId: id })) || out;
      return out;
    };
    const toolResult = async (id, content, isError = false) => {
      for (const fn of on("tool_result")) await fn({ toolCallId: id, content, isError });
    };
    const settle = async () => {
      let out;
      for (const fn of on("agent_before_settle")) out = await fn({ type: "agent_before_settle", outcome: "completed", entries: [], context: { canContinue: false } });
      return out;
    };
    const gateText = (out) => (out?.entries || []).map((e) => String(e.content || "")).join("\n");
    const SUITE_GAP = /no passing test run was recorded/;

    const p = project("release");
    process.chdir(p.root);
    __clearProjectCache();
    for (const fn of on("session_start")) await fn({});
    try {
      // An explicit start opens the run, so the suite evidence is the only thing the
      // release has to supply — a green suite here would defeat the test.
      await invokeCommand("asf", "small");
      await toolCall("edit", { path: path.join(p.root, "src", "a.ts") });
      chk("the run is open and source was mutated", p.read()?.current != null);

      const before = await settle();
      chk("TRIGGER: before the ship, the run owes a test run", SUITE_GAP.test(gateText(before)), gateText(before).slice(0, 120));

      await toolCall("bash", { command: "npm run release minor" }, "rel-1");
      await toolResult("rel-1", RELEASE_OUT);
      const after = await settle();
      chk("TRIGGER: the recorded ship closes the suite gap", !SUITE_GAP.test(gateText(after)), gateText(after).slice(0, 160));

      // The non-trigger, through the same handlers: a pipeline that printed no test
      // evidence records suiteRan false, and the gap stands.
      const p2 = project("release-untested");
      process.chdir(p2.root);
      __clearProjectCache();
      for (const fn of on("session_start")) await fn({});
      await invokeCommand("asf", "small");
      await toolCall("edit", { path: path.join(p2.root, "src", "b.ts") });
      await toolCall("bash", { command: "npm run release minor" }, "rel-2");
      await toolResult("rel-2", "✅ Released 0.1.0 → v0.2.0\nPUBLISHED ARTIFACT VERIFIED: pkg@0.2.0 installs");
      const untested = await settle();
      chk("NON-TRIGGER: a ship that ran no tests still owes the suite", SUITE_GAP.test(gateText(untested)), gateText(untested).slice(0, 160));
      p2.cleanup();
    } finally {
      p.cleanup();
    }
  }

  return fail === 0;
}
