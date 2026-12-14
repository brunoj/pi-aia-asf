/**
 * The contract comes back after a compaction.
 *
 * Measured: 1,588 compactions across ten sessions, and 18 library reads within 200
 * entries of one (1.1%). The instructions were read once, if at all, and then erased
 * by the mechanism that keeps the session alive. This suite checks that the floor is
 * re-stated exactly once per compaction, that it is short, and that it never fires
 * for a passive run.
 */
import fs from "node:fs";
import { scratchDir } from "./scratch.mjs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { CONTRACT, PHASE_READS, phaseReads, contractSteer } from "../lib/gates/contract.mjs";
import { projectKey, __clearProjectCache } from "../lib/project.mjs";
import { homeStateDir } from "../lib/home.mjs";

let pass = 0, fail = 0;
export const selfReports = true;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const REF_DIR = path.join(ROOT, "skills/aia-asf/references");

console.log("=== 1. the contract is the floor, and it is short ===");
chk("it carries six rules", CONTRACT.length === 6, String(CONTRACT.length));
chk("test-first is in it", CONTRACT.some((r) => /test-first/.test(r)));
chk("browser verification is in it", CONTRACT.some((r) => /browser-verify/.test(r)));
chk("bounded waits are in it", CONTRACT.some((r) => /bounded waits/.test(r)));
chk("no stubs is in it", CONTRACT.some((r) => /no stubs/.test(r)));
chk("the health gate is in it", CONTRACT.some((r) => /health gate/.test(r)));
chk("trace-before-claiming is in it", CONTRACT.some((r) => /trace before claiming/.test(r)));
const text = contractSteer({ phase: "implementation", compaction: 1, referencesDir: REF_DIR });
chk("the whole steer is under 900 bytes", Buffer.byteLength(text) <= 900, String(Buffer.byteLength(text)));

console.log("=== 2. it names the phase's mandatory reads, as openable paths ===");
const impl = phaseReads("implementation", REF_DIR);
chk("implementation reads 06b, 06c, 06i", impl.length === 3 && impl.every((p) => fs.existsSync(p)), impl.join(","));
chk("verification reads 06b and 06i", phaseReads("verification", REF_DIR).length === 2);
chk("release reads 07", phaseReads("release", REF_DIR).some((p) => /07-release\.md$/.test(p)));
chk("NEGATIVE: a phase with no mandatory reads adds no line", !/mandatory reads/.test(contractSteer({ phase: "research", compaction: 1, referencesDir: REF_DIR })));
chk("every phase read is a real file", Object.values(PHASE_READS).flat().every((r) => fs.existsSync(path.join(REF_DIR, `${r}.md`))));

console.log("=== 3. the text differs per compaction (delivery dedupes identical text) ===");
const a = contractSteer({ phase: "implementation", compaction: 1, referencesDir: REF_DIR });
const b = contractSteer({ phase: "implementation", compaction: 2, referencesDir: REF_DIR });
chk("compaction 1 and 2 are different texts", a !== b);
chk("the ordinal is in the text", /compaction 1/.test(a) && /compaction 2/.test(b));
chk("it says it is guidance, not a stop", /Guidance, not a stop/.test(a));

// ── live: the real session_compact handler ────────────────────────────────────
export async function run({ events, loadTs, invokeCommand }) {
  const on = (ev) => events.filter((e) => e.ev === ev).map((e) => e.fn);
  const toolCall = async (toolName, input, id) => {
    const toolCallId = id || `tc-${Math.random()}`;
    for (const fn of on("tool_call")) await fn({ toolName, input, toolCallId });
  };
  const toolResult = async (id, content, isError = false) => {
    for (const fn of on("tool_result")) await fn({ toolCallId: id, content, isError });
  };
  /**
   * A delivery claim: a real test run. Enforcement attaches to this, not to a bare
   * write — a write only arms the run, so a fixture that stops at the write has no
   * run and the contract is correctly not restated.
   */
  const claim = async (tag) => {
    await toolCall("bash", { command: "bash test/run-all.sh" }, tag);
    await toolResult(tag, "3 failed", true);
  };
  const compact = async () => { for (const fn of on("session_compact")) await fn({}); };
  const settle = async () => {
    let out;
    for (const fn of on("turn_end")) out = await fn({ entries: [], toolResults: [{ ok: true }] });
    return (out?.entries || []).filter((e) => e.customType === "asf-steer" && String(e.content).startsWith("ASF contract")).map((e) => String(e.content));
  };

  const PREV = process.cwd();
  const root = scratchDir("asf-contract-");
  execFileSync("git", ["init", "-q"], { cwd: root });
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  process.chdir(root);
  __clearProjectCache();
  const key = projectKey(root);
  try {
    console.log("=== 4. a compaction delivers the contract exactly once ===");
    fs.writeFileSync(path.join(root, "src/a.ts"), "export const a = 1;\n");
    await toolCall("write", { path: "src/a.ts", content: "export const a = 1;\n" });
    await claim("ct-1");
    await settle(); // drain the activation card/steer
    await compact();
    const first = await settle();
    chk("the compaction delivers one contract steer", first.length === 1, String(first.length));
    chk("it names the compaction ordinal", /compaction 1/.test(first[0] || ""), (first[0] || "").slice(0, 80));
    chk("it names the implementation reads", /06b-testing-qa/.test(first[0] || "") && /06i-completeness/.test(first[0] || ""));
    chk("a second settle with no compaction delivers nothing", (await settle()).length === 0);

    console.log("=== 5. a second compaction delivers a different one ===");
    await compact();
    const second = await settle();
    chk("the second compaction delivers one contract steer", second.length === 1, String(second.length));
    chk("its text differs from the first", second[0] !== first[0]);
    chk("and names compaction 2", /compaction 2/.test(second[0] || ""));

    console.log("=== 6. a passive run is never steered ===");
    await invokeCommand("asf", "passive");
    await compact();
    chk("a passive run gets no contract", (await settle()).length === 0);
  } finally {
    process.chdir(PREV);
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(homeStateDir(root, key), { recursive: true, force: true });
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  return fail === 0;
}
