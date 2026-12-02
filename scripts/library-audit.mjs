/**
 * How much of ASF's library does an agent actually use?
 *
 * The question is not "how many times was a file opened" — that number is easy to
 * inflate and says nothing about whether the standard was in context when the work
 * happened. So this measures three things per session:
 *
 *   1. reads of the library (SKILL.md, references/*.md, agents/*.md), by tool and
 *      by shell (cat/sed/head/tail/less/bat);
 *   2. source edits, bucketed into the domain whose standard governs them;
 *   3. for each domain edit, whether that standard had been read SINCE the last
 *      compaction — because a compaction drops the text, so a read before it is
 *      not in context any more.
 *
 * Usage:
 *   node scripts/library-audit.mjs <session.jsonl> [...]
 *   node scripts/library-audit.mjs --summary <session.jsonl> [...]
 *
 * The first form prints one JSON object per session; --summary prints the totals
 * and the standards that were never read. Exit code is always 0: this reports,
 * it does not judge.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

/** Domain → the standard that governs it, and how to recognise an edit in it. */
export const DOMAINS = [
  { id: "security", ref: "06h-security", edit: /(^|[/._-])(auth|login|logout|sessions?|tokens?|passwords?|credentials?|secrets?|crypto|encrypt\w*|permissions?|rbac|acl|csrf|cors|sanitiz\w*|oauth\w*|jwt|api-?keys?|signup|invites?|webhooks?)([/._-]|$)/i },
  { id: "data-model", ref: "06j-data-model", edit: /(^|[/._-])(migrations?|schema|models?|entit(y|ies)|repositor(y|ies)|prisma|mongoose|collections?|seeds?|dao|db)([/._-]|$)|\.sql$/i },
  { id: "stability", ref: "06f-stability", edit: /(^|[/._-])(client|http|fetch|api|retry|timeout|daemon|worker|queue|cron|scheduler|job|consumer|producer|socket|stream|reconnect|webhook|integration)s?([/._-]|$)/i },
  { id: "performance", ref: "06k-performance", edit: /(^|[/._-])(cache|index(es)?|batch|bench|perf|pool|pagination|search|aggregat)/i },
  { id: "test-design", ref: "06g-test-design", edit: /(\.(test|spec)\.[\w]+$|(^|\/)(tests?|__tests__|spec)\/)/i },
  { id: "release", ref: "07-release", edit: /(^|\/)(\.github\/workflows\/|dockerfile|docker-compose|release|deploy|publish|changelog\.md$|\.gitlab-ci|ci\/)/i },
];

const LIB = /skills\/aia-asf\/(SKILL\.md|references\/[\w.-]+|agents\/[\w.-]+)/;
const DECISIONS_DIR = /\.asf\/decisions\/|\.aia-asf\/decisions\/|docs\/(adr|decisions)\/|\/adr\//i;
const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|rb|java|kt|php|cs|sql|vue|svelte)$/;

/** The library file a path names, or null. `references/06h-security.md` → `06h-security`. */
export function refOf(p) {
  const m = String(p || "").match(LIB);
  if (!m) return null;
  return m[1].replace(/^references\//, "").replace(/^agents\//, "agent:").replace(/\.md$/, "");
}

/** Which domain's standard governs a source path, or null. */
export function domainOf(p) {
  const rel = String(p || "");
  if (!SOURCE.test(rel) || /node_modules/.test(rel)) return null;
  return DOMAINS.find((d) => d.edit.test(rel)) || null;
}

const bump = (obj, k) => { obj[k] = (obj[k] || 0) + 1; };

function onRead(s, inContext, args) {
  const p = String(args.path || args.file_path || "");
  const ref = refOf(p);
  if (ref) { bump(s.libReads, ref); inContext.add(ref); }
  else if (DECISIONS_DIR.test(p)) { s.registerReads++; inContext.add("decisions"); }
}

function onBash(s, inContext, args) {
  const cmd = String(args.command || "");
  if (!/\b(cat|sed|head|tail|less|bat)\b/.test(cmd)) return;
  for (const m of cmd.matchAll(/skills\/aia-asf\/(?:references\/|agents\/)?([\w.-]+)\.md/g)) {
    s.bashLibReads++;
    bump(s.libReads, m[1]);
    inContext.add(m[1]);
  }
}

function onDecisions(s, inContext, args) {
  const a = String(args.action || "?");
  bump(s.decisionsCalls, a);
  if (a === "list" || a === "match" || a === "get") inContext.add("decisions");
}

function onEdit(s, inContext, args) {
  const d = domainOf(String(args.path || args.file_path || ""));
  if (!d) return;
  s.sourceEdits++;
  bump(s.domainEdits, d.id);
  const cur = s.editsWithStandardInContext[d.id] || { yes: 0, no: 0 };
  if (inContext.has(d.ref)) cur.yes++; else cur.no++;
  s.editsWithStandardInContext[d.id] = cur;
}

const ON_TOOL = { read: onRead, bash: onBash, asf_decisions: onDecisions, edit: onEdit, write: onEdit };

/** The tool calls in one session entry, in either message shape. */
function toolCallsOf(e) {
  const content = (e.message || e).content;
  if (!Array.isArray(content)) return [];
  return content.filter((part) => part.type === "toolCall" || part.type === "tool_use");
}

/** Fold one parsed session entry into the counts. */
function foldEntry(s, inContext, e) {
  if (e.timestamp) { s.first = s.first || e.timestamp; s.last = e.timestamp; }
  if (e.type === "compaction") { s.compactions++; inContext.clear(); return; }
  for (const part of toolCallsOf(e)) {
    s.toolCalls++;
    const handler = ON_TOOL[part.name || part.toolName];
    if (handler) handler(s, inContext, part.arguments || part.input || {});
  }
}

function parseLine(line) {
  if (!line.trim()) return null;
  try { return JSON.parse(line); } catch { return null; }
}

/** Stream one session file and return its counts. */
export async function auditSession(file) {
  const s = {
    file: path.basename(file), first: null, last: null, toolCalls: 0, compactions: 0,
    sourceEdits: 0, libReads: {}, bashLibReads: 0, registerReads: 0, decisionsCalls: {},
    domainEdits: {}, editsWithStandardInContext: {},
  };
  const inContext = new Set(); // standards read since the last compaction
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    const e = parseLine(line);
    if (e) foldEntry(s, inContext, e);
  }
  return s;
}

/** Totals across sessions, plus the standards that were never read. */
export function summarize(sessions) {
  const libReads = {};
  const domainEdits = {};
  const yes = {};
  const no = {};
  let toolCalls = 0, compactions = 0, sourceEdits = 0;
  for (const s of sessions) {
    toolCalls += s.toolCalls; compactions += s.compactions; sourceEdits += s.sourceEdits;
    for (const [k, v] of Object.entries(s.libReads)) libReads[k] = (libReads[k] || 0) + v;
    for (const [k, v] of Object.entries(s.domainEdits)) domainEdits[k] = (domainEdits[k] || 0) + v;
    for (const [k, v] of Object.entries(s.editsWithStandardInContext)) {
      yes[k] = (yes[k] || 0) + v.yes; no[k] = (no[k] || 0) + v.no;
    }
  }
  const neverRead = DOMAINS.filter((d) => !libReads[d.ref]).map((d) => d.ref);
  return {
    sessions: sessions.length, toolCalls, compactions, sourceEdits,
    libraryReads: Object.values(libReads).reduce((a, b) => a + b, 0),
    libReads, neverRead, domainEdits,
    editsWithStandardInContext: Object.fromEntries(Object.keys(domainEdits).map((k) => [k, { yes: yes[k] || 0, no: no[k] || 0 }])),
  };
}

if (process.argv[1] && process.argv[1].endsWith("library-audit.mjs")) {
  const args = process.argv.slice(2);
  const summary = args[0] === "--summary";
  const files = summary ? args.slice(1) : args;
  const sessions = [];
  for (const f of files) sessions.push(await auditSession(f));
  console.log(JSON.stringify(summary ? summarize(sessions) : sessions, null, 1));
}
