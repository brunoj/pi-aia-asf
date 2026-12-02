// Extension integration: /asf health + /asf verify Gate 8, through the real
// command handler with a REAL eslint (symlinked into the fixture's
// node_modules/.bin) — the exact path a user triggers.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { projectKey } from "../lib/project.mjs";

let pass = 0, fail = 0;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};

import { homeStateDir } from "../lib/home.mjs";
import { scratchDir } from "./scratch.mjs";

function makeProject(files) {
  // scratchDir, not mkdtempSync: a suite killed by its timeout under load still cleans up.
  const dir = scratchDir("asf-ch-ext-");
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

export async function run({ commands, extDir, invokeCommand }) {
  // 06e standard doc wired into SKILL.md like 06c (spec spc-1790336984535-15568).
  const skill = fs.readFileSync(path.join(extDir, "skills", "aia-asf", "SKILL.md"), "utf8");
  chk("06e referenced from SKILL.md", skill.includes("06e-code-health.md"));
  chk("06e standard doc exists", fs.existsSync(path.join(extDir, "skills", "aia-asf", "references", "06e-code-health.md")));
  chk("Phase 7 mentions the code health gate", /Code Health Gate/.test(skill));
  const asf = commands.find((c) => c.name === "asf");
  chk("/asf command registered", !!asf);
  if (!asf) return;

  const hasEslint = fs.existsSync("/usr/bin/eslint");
  chk("global eslint available for the real-tool path", hasEslint);
  if (!hasEslint) return;

  const prevCwd = process.cwd();
  const tmpDirs = [];
  try {
    // ── 1. clean fixture → HEALTHY through the real command ──
    const clean = makeProject({ "src/a.js": "export function add(a, b) { return a + b; }\n" });
    tmpDirs.push(clean);
    fs.mkdirSync(path.join(clean, "node_modules", ".bin"), { recursive: true });
    fs.symlinkSync("/usr/bin/eslint", path.join(clean, "node_modules", ".bin", "eslint"));
    process.chdir(clean);
    const out1 = (await invokeCommand("asf", "health")).text;
    chk("/asf health prints a report", out1.includes("Code Health Gate report"));
    chk("clean fixture: HEALTHY", out1.includes("HEALTHY"), out1.split("\n").slice(0, 4).join(" | "));
    chk("real eslint metrics ran", out1.includes("complexity") && out1.includes("0"));

    // ── 2. god-file fixture → GATE FAILED through the real command ──
    const god = makeProject({
      "src/god.js":
        "function god() {\n" +
        Array.from({ length: 120 }, (_, i) => `  if (x${i}) { if (y${i}) { if (z${i}) { return ${i}; } } }`).join("\n") +
        "\n}\n",
    });
    tmpDirs.push(god);
    fs.mkdirSync(path.join(god, "node_modules", ".bin"), { recursive: true });
    fs.symlinkSync("/usr/bin/eslint", path.join(god, "node_modules", ".bin", "eslint"));
    process.chdir(god);
    const out2 = (await invokeCommand("asf", "health")).text;
    chk("god-file: GATE FAILED", out2.includes("GATE FAILED"), out2.split("\n").filter((l) => l.includes("✗")).slice(0, 3).join(" | "));
    chk("god-file: violation named", out2.includes("maxLinesPerFunction") || out2.includes("complexity"));

    // ── 3. /asf verify (large) includes CODE HEALTH Gate 8 ──
    const proj = projectKey(god);
    const stateDir = homeStateDir(god, proj);
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(path.join(stateDir, "state.json"), JSON.stringify({
      current: { workType: "feature", scale: "large", phase: "implementation", startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      history: [],
    }));
    try {
      const out3 = (await invokeCommand("asf", "verify")).text;
      chk("verify includes CODE HEALTH (Gate 8)", out3.includes("CODE HEALTH (Gate 8"));
      chk("verify includes the health report", out3.includes("Code Health Gate report"));
      chk("verify flags the gate result", /Code health gate passed|GATE NOT PASSED/.test(out3));
    } finally {
      fs.rmSync(stateDir, { recursive: true, force: true });
    }

    // ── 4. help lists /asf health ──
    const help = (await invokeCommand("asf")).text;
    chk("help lists /asf health", help.includes("/asf health"));

    // ── 5. /asf health --diff works through the command ──
    process.chdir(clean);
    const out5 = (await invokeCommand("asf", "health --diff")).text;
    chk("--diff accepted", out5.includes("No metric regressed") || out5.includes("regression"));
  } finally {
    process.chdir(prevCwd);
    for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
  }

  console.log("=== health config honours the .asf/ home ===");
  {
    // "Everything ASF authors lives under .asf/" is an approved requirement, and this
    // config was the last ASF file still written to the project root. A behaviour no
    // test reads is a behaviour that silently reverts, so both the new location and
    // the legacy fallback are pinned — the fallback matters because a project that
    // already has thresholds set must not wake up on defaults after an upgrade.
    const { loadConfig } = await import("../lib/code-health/config.mjs");
    const modern = makeProject({ ".asf/code-health.json": JSON.stringify({ module: { maxFileLines: { enabled: true, max: 111 } } }) });
    const mCfg = await loadConfig(modern);
    chk("the health config is read from .asf/code-health.json", mCfg.module.maxFileLines.max === 111, `max=${mCfg.module.maxFileLines.max}`);

    const legacy = makeProject({ ".asf-code-health.json": JSON.stringify({ module: { maxFileLines: { enabled: true, max: 222 } } }) });
    const lCfg = await loadConfig(legacy);
    chk("a project configured before the move keeps its thresholds", lCfg.module.maxFileLines.max === 222, `max=${lCfg.module.maxFileLines.max}`);

    const both = makeProject({
      ".asf/code-health.json": JSON.stringify({ module: { maxFileLines: { enabled: true, max: 333 } } }),
      ".asf-code-health.json": JSON.stringify({ module: { maxFileLines: { enabled: true, max: 444 } } }),
    });
    const bCfg = await loadConfig(both);
    chk("the .asf/ copy wins when both exist", bCfg.module.maxFileLines.max === 333, `max=${bCfg.module.maxFileLines.max}`);

    const none = makeProject({ "a.mjs": "export const a = 1;\n" });
    const nCfg = await loadConfig(none);
    chk("no config file still yields the full defaults", nCfg.module.maxFileLines.max === 300 && nCfg.function.complexity.max === 20, `${nCfg.module.maxFileLines.max}/${nCfg.function.complexity.max}`);

    const broken = makeProject({ ".asf/code-health.json": "{not json" });
    const xCfg = await loadConfig(broken);
    chk("an unreadable config falls back to defaults rather than crashing the gate", xCfg.module.maxFileLines.max === 300, `${xCfg.module.maxFileLines.max}`);

    for (const d of [modern, legacy, both, none, broken]) fs.rmSync(d, { recursive: true, force: true });
  }

  console.log(`\n${pass}/${pass + fail} checks passed`);
  if (fail > 0) process.exit(1);
}
