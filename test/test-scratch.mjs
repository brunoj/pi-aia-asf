/**
 * The scratch mechanism: temp paths that clean themselves up, however the process
 * ends — including a kill, which is the case that filled /tmp with 13,006 dirs.
 *
 * The decisive test is the killed child: `process.on("exit")` does not run on the
 * default SIGTERM path, so a suite that only wired exit handlers survived exactly
 * the runs that were slow enough to be killed.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { scratchDir, scratchFile, scratchRemove, scratchLive } from "../lib/scratch.mjs";

let pass = 0, fail = 0;
export const selfReports = true;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = os.tmpdir();
const exists = (p) => fs.existsSync(p);

console.log("=== 1. a scratch dir is created, counted, and removed on request ===");
const before = scratchLive();
const dir = scratchDir("asf-scratch-test-");
chk("the dir exists", exists(dir));
chk("it carries the prefix", path.basename(dir).startsWith("asf-scratch-test-"), path.basename(dir));
chk("it is counted as owned", scratchLive() === before + 1, `${scratchLive()} vs ${before + 1}`);
scratchRemove(dir);
chk("scratchRemove removes it", !exists(dir));
chk("and stops counting it", scratchLive() === before, String(scratchLive()));
chk("NEGATIVE: removing it twice is not an error", (() => { scratchRemove(dir); return true; })());

console.log("=== 2. scratchFile puts a file inside a scratch dir ===");
const file = scratchFile("asf-scratch-file-", "config.mjs");
fs.writeFileSync(file, "export default [];\n");
chk("the file exists", exists(file));
chk("its parent is a scratch dir", path.basename(path.dirname(file)).startsWith("asf-scratch-file-"), path.dirname(file));
chk("the parent is owned", scratchLive() === before + 1, String(scratchLive()));
scratchRemove(path.dirname(file));
chk("removing the parent removes the file", !exists(file));

console.log("=== 3. a child that exits normally leaves nothing ===");
const normal = await runChild("normal");
chk("the child created a dir", normal.out.trim().length > 0, normal.out.trim());
chk("and it is gone after the child exited", !exists(normal.path), normal.path);

console.log("=== 4. a child KILLED with SIGTERM leaves nothing ===");
const killed = await runChild("killed");
chk("the child created a dir", killed.out.trim().length > 0, killed.out.trim());
// scratchSignals turns SIGTERM into an exit so the sweep runs: the child ends with
// code 143 and signal null. That is the mechanism working, not the kill failing.
chk("the child ended through the signal handler", killed.code === 143 && killed.signal === null, `code ${killed.code}, signal ${killed.signal}`);
chk("and the dir is gone anyway", !exists(killed.path), killed.path);

console.log("=== 5. NEGATIVE: without the mechanism, a kill DOES leak ===");
// This is the control: it proves the cleanup above is what saves the dir, not luck.
const bare = await runChild("bare-killed");
chk("a bare mkdtempSync child was killed by the signal", bare.signal === "SIGTERM", `code ${bare.code}, signal ${bare.signal}`);
chk("and its dir is still there", exists(bare.path), bare.path);
fs.rmSync(bare.path, { recursive: true, force: true });

console.log("=== 6. one mechanism: no ASF source file uses mkdtempSync directly ===");
const offenders = [];
for (const rel of sourceFiles()) {
  const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
  if (/\bmkdtempSync\b/.test(text) && !rel.endsWith("lib/scratch.mjs")) offenders.push(rel);
}
chk("no lib/ or scripts/ file calls mkdtempSync", offenders.length === 0, offenders.join(", "));
chk("the scratch module itself is the one place", fs.readFileSync(path.join(ROOT, "lib/scratch.mjs"), "utf8").includes("mkdtempSync"));

console.log("=== 7. a library does not hijack the host's signals ===");
// scratchDir must not install SIGTERM handlers: an extension loaded into pi would
// otherwise take over pi's shutdown. Only scratchSignals does that, and only a CLI
// entry point calls it.
const libText = fs.readFileSync(path.join(ROOT, "lib/scratch.mjs"), "utf8");
chk("scratchDir wires exit, not signals", /function wireExit/.test(libText) && /scratchDir[\s\S]*wireExit\(\)/.test(libText));
chk("signal wiring is a separate, explicit call", /export function scratchSignals/.test(libText));
const hostSafe = await runChild("host-safe");
chk("a child using only scratchDir keeps the default SIGTERM behaviour", hostSafe.signal === "SIGTERM", `code ${hostSafe.code}, signal ${hostSafe.signal}`);
// And therefore leaks on a kill — which is why a CLI entry point calls scratchSignals.
// The trade is deliberate: a library must not take over a host's shutdown.
chk("so a library-only process does leak on a kill — the trade is explicit", exists(hostSafe.path), hostSafe.path);
fs.rmSync(hostSafe.path, { recursive: true, force: true });

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);

// ── helpers ──────────────────────────────────────────────────────────────────

/** Every .mjs/.ts under lib/ and scripts/ — the code that ships. */
function sourceFiles() {
  const out = [];
  const walk = (rel) => {
    for (const name of fs.readdirSync(path.join(ROOT, rel))) {
      const r = path.join(rel, name);
      const st = fs.statSync(path.join(ROOT, r));
      if (st.isDirectory()) walk(r);
      else if (/\.(mjs|ts)$/.test(name)) out.push(r);
    }
  };
  walk("lib");
  walk("scripts");
  return out;
}

/**
 * Run a child that creates a scratch dir and then either exits or waits to be
 * killed. The child prints the path so this test can check it afterwards.
 */
async function runChild(mode) {
  const file = path.join(TMP, `asf-child-${mode}-${process.pid}.mjs`);
  fs.writeFileSync(file, childScript(mode));
  try {
    if (mode === "normal") {
      const out = execFileSync(process.execPath, [file], { encoding: "utf8" });
      return { out, path: out.trim(), signal: null };
    }
    // Spawn, read the path, then kill it with SIGTERM before it can exit.
    const child = spawn(process.execPath, [file], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += String(d); });
    const exit = await killAfterOutput(child, () => out);
    return { out, path: out.trim(), ...exit };
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/** Wait for the child to print its dir, kill it, and resolve with how it ended. */
function killAfterOutput(child, readOut) {
  const deadline = Date.now() + 10_000;
  return new Promise((resolve) => {
    const tick = () => {
      if (readOut().trim() !== "" || Date.now() > deadline) {
        child.kill("SIGTERM");
        child.on("exit", (code, signal) => resolve({ code, signal }));
        return;
      }
      setTimeout(tick, 20);
    };
    tick();
  });
}

/** The child's source, per mode. */
function childScript(mode) {
  const header = `import fs from "node:fs";\nimport os from "node:os";\nimport path from "node:path";\n`;
  const bare = `const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asf-bare-child-"));\n`;
  const scratch = `import { scratchDir, scratchSignals } from ${JSON.stringify(path.join(ROOT, "lib/scratch.mjs"))};\nconst dir = scratchDir("asf-scratch-child-");\n`;
  const body = `console.log(dir);\n`;
  if (mode === "normal") return header + scratch + body;
  if (mode === "killed") return header + scratch + "scratchSignals();\n" + body + "setInterval(() => {}, 1000);\n";
  if (mode === "host-safe") return header + scratch + body + "setInterval(() => {}, 1000);\n";
  return header + bare + body + "setInterval(() => {}, 1000);\n";
}
