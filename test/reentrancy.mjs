#!/usr/bin/env node
/**
 * Re-entrancy experiment: can several suites share one process?
 *
 * Why it matters: each suite costs ~3.9 s of fixed overhead (node start, jiti, the
 * extension load). Fifty suites is ~195 s of the ~340 s suite, spent loading the same
 * extension fifty times. If the suites were re-entrant, one process could run them all
 * and that overhead would be paid once.
 *
 * They are not, and this measures exactly where. The extension keeps module-level
 * state — the DOD item list, the parameter table, the evidence ledger, the runtime
 * object — and a suite that mutates it leaves the next suite reading the mutation. The
 * first prototype failed with `Cannot read properties of undefined (reading 'execute')`
 * because a suite had replaced a shared table with its own fixture.
 *
 * This is a REPORT, not a runner. It runs the named suites in one process, records
 * each verdict, and prints which ones survived. A suite that fails here but passes
 * alone is not broken — it is not re-entrant, which is the finding.
 *
 *   node test/reentrancy.mjs [suite ...]
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

import { scratchDir } from "./scratch.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

// The default set: a mix of heavy and light suites, chosen so the experiment covers
// the shapes that share state (extension load, fixtures, subprocesses) rather than
// ten copies of the same kind.
const DEFAULT = [
  "test-scratch.mjs",
  "test-preflight.mjs",
  "test-resume.mjs",
  "test-observability.mjs",
  "test-subset-coverage.mjs",
  "test-suite-select.mjs",
  "test-gates.mjs",
  "test-active-process.mjs",
  "test-backfill.mjs",
  "test-run-complete.mjs",
];

const suites = process.argv.slice(2).length > 0 ? process.argv.slice(2) : DEFAULT;

if (!process.env.ASF_STATE_ROOT) process.env.ASF_STATE_ROOT = scratchDir("asf-reentrancy-state-");

// --- the same mock ExtensionAPI the harness builds -------------------------
const tools = [];
const commands = [];
const events = [];
const hostTools = [];
const api = {
  registerTool: (def) => { tools.push(def); },
  registerCommand: (name, options) => {
    if (!options || typeof options !== "object" || typeof options.handler !== "function") {
      throw new Error(`Command "/${name}" must define handler().`);
    }
    commands.push({ name, description: options.description, handler: options.handler });
  },
  on: (ev, fn) => { events.push({ ev, fn }); },
  sendMessage: async () => {},
  getConfig: () => ({}),
  getAllTools: () => [...tools.map((t) => ({ name: t.name })), ...hostTools.map((name) => ({ name }))],
};

async function invokeCommand(name, args = "", ctxExtra = {}) {
  const cmd = commands.find((c) => c.name === name);
  if (!cmd) throw new Error(`command /${name} is not registered`);
  const notices = [];
  const ctx = {
    ui: {
      notify: (message, type = "info") => notices.push({ message, type }),
      confirm: async () => true,
      select: async () => undefined,
      input: async () => undefined,
      setStatus: () => {},
    },
    hasUI: true,
    mode: "interactive",
    ...ctxExtra,
  };
  const returned = await cmd.handler(args, ctx);
  return { cmd, notices, text: notices.map((n) => n.message).join("\n"), returned };
}

// --- load the extension ONCE ----------------------------------------------
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const mod = await jiti.import(path.join(ROOT, "index.ts"));
const factory = mod.default || mod;
await factory(api);
const loadTs = (rel) => jiti.import(path.isAbsolute(rel) ? rel : path.join(ROOT, rel));

// --- run each suite in this one process -----------------------------------
const results = [];
for (const suite of suites) {
  const started = Date.now();
  let verdict = "no-verdict";
  let error = null;
  const before = { tools: tools.length, commands: commands.length, events: events.length };
  try {
    const test = await import(path.join(HERE, suite));
    if (typeof test.run === "function") {
      globalThis.__tools = tools;
      verdict = await test.run({ tools, commands, events, api, extDir: ROOT, invokeCommand, loadTs, hostTools });
    } else if (typeof test.default === "boolean") {
      verdict = test.default;
    } else if (typeof test.ok === "boolean") {
      verdict = test.ok;
    } else if (test.selfReports === true) {
      verdict = "self-reports";
    }
  } catch (e) {
    error = e && e.message ? e.message : String(e);
    verdict = "threw";
  }
  results.push({
    suite,
    verdict,
    error,
    ms: Date.now() - started,
    grew: { tools: tools.length - before.tools, commands: commands.length - before.commands, events: events.length - before.events },
  });
}

// --- report ---------------------------------------------------------------
console.log("\n=== one-process re-entrancy ===\n");
console.log("suite                          verdict        ms    registrations it added");
for (const r of results) {
  const grew = Object.entries(r.grew).filter(([, n]) => n > 0).map(([k, n]) => `${k}+${n}`).join(" ") || "-";
  console.log(`${r.suite.padEnd(30)} ${String(r.verdict).padEnd(14)} ${String(r.ms).padStart(5)}  ${grew}`);
  if (r.error) console.log(`    threw: ${r.error.slice(0, 120)}`);
}

const threw = results.filter((r) => r.verdict === "threw");
const failed = results.filter((r) => r.verdict === false);
const ok = results.filter((r) => r.verdict !== "threw" && r.verdict !== false);
console.log(`\n${ok.length}/${results.length} survived sharing the process, ${failed.length} reported failure, ${threw.length} threw.`);
console.log(
  "\nA suite that fails here but passes alone is not re-entrant: it depends on module\n" +
  "state that another suite changed. That is the finding, not a bug in the suite —\n" +
  "which is why every suite keeps its own process.",
);
process.exit(threw.length > 0 || failed.length > 0 ? 1 : 0);
