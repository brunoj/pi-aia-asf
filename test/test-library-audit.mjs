/**
 * Measuring library use, and showing it on the card.
 *
 * The trace audit found the library was read 27 times across ~13,600 source edits,
 * and that 0 of ~5,400 domain edits had their governing standard in context. That
 * number is only useful if it can be produced again — so the audit is a script with
 * a test, not a one-off. The card line is the other half: what ASF pointed at, and
 * whether it was read, visible every turn instead of inferred at review time.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { auditSession, summarize, refOf, domainOf, DOMAINS } from "../scripts/library-audit.mjs";
import { renderRunCard } from "../lib/run-card.mjs";

let pass = 0, fail = 0;
export const selfReports = true;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "asf-libaudit-"));

// A session with a known shape: read 06h, edit auth (covered), compact, edit auth
// again (not covered), read 06c by shell, ask the register, edit a test and a
// migration (neither standard read), and read an ADR.
const REF = "/home/u/.pi/agent/npm/node_modules/pi-aia-asf/skills/aia-asf/references";
const lines = [
  { timestamp: "2026-01-01T00:00:01Z", message: { content: [{ type: "toolCall", name: "read", arguments: { path: `${REF}/06h-security.md` } }] } },
  { timestamp: "2026-01-01T00:00:02Z", message: { content: [{ type: "toolCall", name: "edit", arguments: { path: "src/auth/login.ts" } }] } },
  { timestamp: "2026-01-01T00:00:03Z", type: "compaction" },
  { timestamp: "2026-01-01T00:00:04Z", message: { content: [{ type: "toolCall", name: "edit", arguments: { path: "src/auth/token.ts" } }] } },
  { timestamp: "2026-01-01T00:00:05Z", message: { content: [{ type: "toolCall", name: "bash", arguments: { command: `sed -n 1,50p ${REF}/06c-code-quality.md` } }] } },
  { timestamp: "2026-01-01T00:00:06Z", message: { content: [{ type: "toolCall", name: "asf_decisions", arguments: { action: "get" } }] } },
  { timestamp: "2026-01-01T00:00:07Z", message: { content: [{ type: "toolCall", name: "write", arguments: { path: "test/test-x.mjs" } }] } },
  { timestamp: "2026-01-01T00:00:08Z", message: { content: [{ type: "toolCall", name: "write", arguments: { path: "db/migrations/1.sql" } }] } },
  { timestamp: "2026-01-01T00:00:09Z", message: { content: [{ type: "toolCall", name: "read", arguments: { path: "docs/decisions/0001-x.md" } }] } },
  { timestamp: "2026-01-01T00:00:10Z", message: { content: [{ type: "toolCall", name: "write", arguments: { path: "README.md" } }] } },
];
const fixture = path.join(tmp, "session.jsonl");
fs.writeFileSync(fixture, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");

console.log("=== 1. recognising a library path and a domain ===");
chk("a reference resolves to its standard", refOf(`${REF}/06h-security.md`) === "06h-security");
chk("SKILL.md resolves to itself", refOf("skills/aia-asf/SKILL.md") === "SKILL");
chk("an agent brief is marked as one", refOf("skills/aia-asf/agents/codebase-fitness.md") === "agent:codebase-fitness");
chk("NEGATIVE: a project's own doc is not the library", refOf("docs/06h-security-notes.txt") === null);
chk("an auth file is a security edit", domainOf("src/auth/login.ts")?.id === "security");
chk("a migration is a data-model edit", domainOf("db/migrations/1.sql")?.id === "data-model");
chk("a test file is a test-design edit", domainOf("test/test-x.mjs")?.id === "test-design");
chk("NEGATIVE: a README is not a governed edit", domainOf("README.md") === null);
chk("NEGATIVE: node_modules is never counted", domainOf("node_modules/x/auth.js") === null);

console.log("=== 2. the session audit counts what it says it counts ===");
const s = await auditSession(fixture);
chk("every tool call is counted (the compaction is not one)", s.toolCalls === 9, String(s.toolCalls));
chk("compactions are counted", s.compactions === 1, String(s.compactions));
chk("source edits exclude the README", s.sourceEdits === 4, String(s.sourceEdits));
chk("a tool read of a reference is recorded", s.libReads["06h-security"] === 1, JSON.stringify(s.libReads));
chk("a shell read of a reference is recorded", s.libReads["06c-code-quality"] === 1);
chk("shell reads are counted separately", s.bashLibReads === 1, String(s.bashLibReads));
chk("the decision register is counted", s.registerReads === 1, String(s.registerReads));
chk("asf_decisions calls are counted", s.decisionsCalls.get === 1, JSON.stringify(s.decisionsCalls));
chk("domain edits are bucketed", s.domainEdits.security === 2 && s.domainEdits["test-design"] === 1 && s.domainEdits["data-model"] === 1, JSON.stringify(s.domainEdits));

console.log("=== 3. the question that matters: was the standard in context BEFORE the edit? ===");
chk("an edit after reading its standard counts as covered", s.editsWithStandardInContext.security.yes === 1, JSON.stringify(s.editsWithStandardInContext.security));
chk("an edit after a compaction does NOT — the text is gone", s.editsWithStandardInContext.security.no === 1);
chk("a test edit with no 06g read is uncovered", s.editsWithStandardInContext["test-design"].no === 1 && s.editsWithStandardInContext["test-design"].yes === 0);
chk("a migration edit with no 06j read is uncovered", s.editsWithStandardInContext["data-model"].no === 1);

console.log("=== 4. the summary names what was never read ===");
const sum = summarize([s]);
chk("sessions are counted", sum.sessions === 1);
chk("library reads are totalled", sum.libraryReads === 2, String(sum.libraryReads));
chk("06h is not in the never-read list", !sum.neverRead.includes("06h-security"));
chk("06j, 06f, 06k, 06g and 07 are", ["06j-data-model", "06f-stability", "06k-performance", "06g-test-design", "07-release"].every((r) => sum.neverRead.includes(r)), sum.neverRead.join(","));
chk("every routed standard is accounted for", DOMAINS.every((d) => sum.libReads[d.ref] !== undefined || sum.neverRead.includes(d.ref)));

console.log("=== 5. the CLI produces the same answer ===");
const cli = spawnSync(process.execPath, [path.join(ROOT, "scripts/library-audit.mjs"), "--summary", fixture], { encoding: "utf8" });
chk("the CLI exits 0", cli.status === 0, String(cli.status));
let parsed = null;
try { parsed = JSON.parse(cli.stdout); } catch { /* reported below */ }
chk("the CLI prints JSON", parsed !== null, (cli.stdout || cli.stderr).slice(0, 120));
chk("and agrees with the function", parsed && parsed.libraryReads === sum.libraryReads && parsed.sessions === 1);

console.log("=== 6. the card shows what was pointed at and what was read ===");
const card = renderRunCard({ phase: "implementation", scale: "small", nextStep: "x", standards: { read: ["06h-security"], unread: ["06j-data-model"] } });
chk("the card carries a standards line", /standards: 06h-security read · 06j-data-model unread/.test(card.text), card.text);
chk("NEGATIVE: no standards pointed at means no line", !/standards:/.test(renderRunCard({ phase: "implementation", scale: "small", nextStep: "x" }).text));
chk("the line stays inside the card ceiling", card.bytes <= 4096 && !card.over, String(card.bytes));

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
