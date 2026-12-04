/**
 * Standards routing: the change being made is pointed at the standard that governs it.
 *
 * Counted from ten Betamaxx and Conversense sessions (~203k tool calls, ~13,600 source
 * edits): the 18 references were read 27 times. 06h-security, 06j-data-model,
 * 06f-stability, 06k-performance, 06g-test-design and 07-release were never read; 0 of
 * the ~5,400 edits in those domains had the governing standard in context. The SKILL.md
 * routing table did not reach the work. The run card's "decisions in force" line did —
 * asf_decisions get went from 0 to 40 calls — so the standards get the same treatment:
 * a pointer at the moment of the change, once, renewed after a compaction.
 *
 * None of it depends on any work tracker: it observes read/edit/write and nothing else.
 */
import fs from "node:fs";
import { scratchDir } from "./scratch.mjs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";

import { projectKey, __clearProjectCache } from "../lib/project.mjs";
import { homeStateDir } from "../lib/home.mjs";

import { BASELINE, ROUTES, standardsFor, standardsDue, standardRead, standardsSteer, isGovernedChange, questionsFor } from "../lib/gates/standards.mjs";

let pass = 0, fail = 0;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const refs = (f) => standardsFor(f, "/p").map((s) => s.ref);

// ── every route points at a file that exists in the shipped library ────────────
const REF_DIR = path.join(ROOT, "skills/aia-asf/references");
for (const ref of [...BASELINE, ...ROUTES.map((r) => r.ref)]) {
  chk(`${ref} exists in the library`, fs.existsSync(path.join(REF_DIR, `${ref}.md`)));
}

// ── routing: triggers ─────────────────────────────────────────────────────────
chk("an auth module routes to 06h-security", refs("/p/src/auth/login.ts").includes("06h-security"));
chk("a session store routes to 06h-security", refs("/p/server/session-store.mjs").includes("06h-security"));
chk("a migration routes to 06j-data-model", refs("/p/db/migrations/0042_add_users.sql").includes("06j-data-model"));
chk("a model routes to 06j-data-model", refs("/p/src/models/ticket.ts").includes("06j-data-model"));
chk("an http client routes to 06f-stability", refs("/p/src/client/http.ts").includes("06f-stability"));
chk("a worker routes to 06f-stability", refs("/p/src/worker.mjs").includes("06f-stability"));
chk("a cache routes to 06k-performance", refs("/p/src/cache.ts").includes("06k-performance"));
// ── routing: the store is named by its driver, not only by relational shapes ──
chk("a mongodb module routes to 06j-data-model", refs("/p/platform/modules/mongodb/mongodb.js").includes("06j-data-model"));
chk("a store module routes to 06j-data-model", refs("/p/platform/modules/tickets/store.js").includes("06j-data-model"));
chk("a persistence module routes to 06j-data-model", refs("/p/src/persistence/user.ts").includes("06j-data-model"));
chk("a query module routes to 06k-performance", refs("/p/src/db/queries.ts").includes("06k-performance"));
chk("a query module in a store dir also routes to 06j-data-model", refs("/p/src/db/queries.ts").includes("06j-data-model"));
chk("an indexes module routes to 06k-performance", refs("/p/src/indexes.ts").includes("06k-performance"));
chk("a .test file routes to 06g-test-design", refs("/p/src/x.test.ts").includes("06g-test-design"));
chk("a file in test/ routes to 06g-test-design", refs("/p/test/test-x.mjs").includes("06g-test-design"));
chk("a CI workflow routes to 07-release", refs("/p/.github/workflows/ci.yml").includes("07-release"));
chk("a file can sit in two domains (auth worker)", (() => { const r = refs("/p/src/auth/worker.ts"); return r.includes("06h-security") && r.includes("06f-stability"); })());
chk("security is named first when it applies", refs("/p/src/auth/worker.ts")[0] === "06h-security");

// ── routing: near-misses (Rule 23 — a gate must tell the difference) ──────────
chk("NEGATIVE: a plain UI component gets no domain standard", refs("/p/src/components/Button.tsx").length === 0, JSON.stringify(refs("/p/src/components/Button.tsx")));
chk("NEGATIVE: 'author' is not auth", !refs("/p/src/author-card.tsx").includes("06h-security"));
chk("NEGATIVE: 'tokenizer' is not a token", !refs("/p/src/tokenizer.ts").includes("06h-security"));
chk("'authorization' is auth", refs("/p/src/authorization.ts").includes("06h-security"));
chk("NEGATIVE: 'restore' is not a store", !refs("/p/src/restore.ts").includes("06j-data-model"), JSON.stringify(refs("/p/src/restore.ts")));
chk("NEGATIVE: 'feedback' is not a db", !refs("/p/src/feedback.ts").includes("06j-data-model"), JSON.stringify(refs("/p/src/feedback.ts")));
chk("NEGATIVE: a barrel index.js is not a performance concern", !refs("/p/src/index.js").includes("06k-performance"), JSON.stringify(refs("/p/src/index.js")));
chk("NEGATIVE: a nested barrel index.js is not a performance concern", !refs("/p/platform/modules/agent-work/index.js").includes("06k-performance"), JSON.stringify(refs("/p/platform/modules/agent-work/index.js")));
chk("NEGATIVE: 'modelling.md' doc is not governed", !isGovernedChange("docs/modelling.md"));
chk("NEGATIVE: 'jobsite' is not a job", !refs("/p/src/jobsite-map.ts").includes("06f-stability"));
chk("NEGATIVE: 'latest' is not a test file", !refs("/p/src/latest.ts").includes("06g-test-design"));
chk("NEGATIVE: node_modules is never routed", refs("/p/node_modules/x/auth.js").length === 0);
chk("NEGATIVE: a file outside the root is never routed", standardsFor("/elsewhere/auth.ts", "/p").length === 0);

// ── what is due: baseline + domain, minus consulted, minus offered ────────────
const due = standardsDue("/p/src/auth/login.ts", "/p").map((d) => d.ref);
chk("a first change carries the domain standard only", due.length === 1 && due[0] === "06h-security", due.join(","));
chk("the baseline is NOT routed per edit — the contract carries it", !BASELINE.some((b) => due.includes(b)), due.join(","));
const after = standardsDue("/p/src/auth/login.ts", "/p", { consulted: new Set(["06h-security", ...BASELINE]) });
chk("a standard already read is not due again", after.length === 0, JSON.stringify(after));
const offered = standardsDue("/p/src/auth/token.ts", "/p", { offered: new Set(["06h-security", ...BASELINE]) });
chk("a standard already pointed at is not repeated", offered.length === 0);
chk("NEGATIVE: a docs change gets nothing, not even the baseline", standardsDue("/p/README.md", "/p").length === 0);

// ── recognising a read ───────────────────────────────────────────────────────
chk("a read of an installed reference is recognised",
  standardRead("/home/u/.pi/agent/npm/node_modules/pi-aia-asf/skills/aia-asf/references/06h-security.md") === "06h-security");
chk("NEGATIVE: a project's own security.md is not the standard", standardRead("/p/docs/references/06h-security-notes.txt") === null);

// ── the three questions, read from the standard itself ────────────────────────
console.log("=== the steer carries the questions, not just a path ===");
for (const r of ROUTES) {
  const qs = questionsFor(r.ref, REF_DIR);
  chk(`${r.ref} answers 2–3 questions`, qs.length >= 2 && qs.length <= 3, `${qs.length}: ${qs.join(" | ").slice(0, 80)}`);
  chk(`${r.ref}'s questions come from its own file`, (() => {
    const text = fs.readFileSync(path.join(REF_DIR, `${r.ref}.md`), "utf8");
    return qs.every((q) => text.includes(q));
  })());
}
const authSteer = standardsSteer({ file: "/p/src/auth/login.ts", due: standardsDue("/p/src/auth/login.ts", "/p"), referencesDir: REF_DIR });
chk("the steer carries the security questions", /untrusted input/.test(authSteer) && /abuse case/.test(authSteer), authSteer.slice(0, 120));
chk("and still names the full standard to open", /06h-security\.md/.test(authSteer));
chk("it carries at most three questions per standard", (authSteer.match(/· /g) || []).length <= 3, String((authSteer.match(/· /g) || []).length));
// A reference with no questions block falls back to the path — never to invented text.
const bare = scratchDir("asf-bare-ref-");
fs.writeFileSync(path.join(bare, "06h-security.md"), "# 06h\n\nNo questions here.\n");
const bareSteer = standardsSteer({ file: "/p/src/auth/login.ts", due: [{ ref: "06h-security", why: "x" }], referencesDir: bare });
chk("a reference without questions still names its path", /06h-security\.md/.test(bareSteer));
chk("and invents no questions", !/· /.test(bareSteer), bareSteer);
fs.rmSync(bare, { recursive: true, force: true });
// Five questions in the file, three in the steer: the cap is real, not incidental.
const five = scratchDir("asf-five-ref-");
fs.writeFileSync(path.join(five, "06h-security.md"), "# 06h\n\n## Questions this answers\n\n- q1\n- q2\n- q3\n- q4\n- q5\n\n## Next\n");
chk("a reference with five questions yields three", questionsFor("06h-security", five).length === 3, String(questionsFor("06h-security", five).length));
chk("and they are the first three", questionsFor("06h-security", five).join(",") === "q1,q2,q3");
fs.rmSync(five, { recursive: true, force: true });

// ── the steer names absolute paths the agent can open ─────────────────────────
const steer = standardsSteer({ file: "/p/src/auth/login.ts", due: standardsDue("/p/src/auth/login.ts", "/p"), referencesDir: REF_DIR });
chk("the steer gives an openable path for each standard", /references\/06h-security\.md/.test(steer) && steer.includes(REF_DIR));
chk("the steer says it is guidance, not a stop", /Guidance, not a stop/.test(steer));
// A re-point after a compaction must not be text-identical to the first pointer:
// steers are delivered once per text, so an identical one would be silently dropped.
const one = [{ ref: "06h-security", why: "x" }];
chk("a re-point after a compaction differs in text from the first pointer",
  standardsSteer({ file: "/p/a.ts", due: one, referencesDir: REF_DIR }) !== standardsSteer({ file: "/p/a.ts", due: one, referencesDir: REF_DIR, afterCompaction: 1 }));
chk("and the second compaction's re-point differs from the first's",
  standardsSteer({ file: "/p/a.ts", due: one, referencesDir: REF_DIR, afterCompaction: 1 }) !== standardsSteer({ file: "/p/a.ts", due: one, referencesDir: REF_DIR, afterCompaction: 2 }));
chk("NEGATIVE: nothing due → no steer", standardsSteer({ file: "/p/x.ts", due: [], referencesDir: REF_DIR }) === "");

// ── live: the REAL extension handlers, loaded in the harness's module graph ────
export async function run({ events, loadTs }) {
  const on = (ev) => events.filter((e) => e.ev === ev).map((e) => e.fn);
  const toolCall = async (toolName, input) => {
    for (const fn of on("tool_call")) await fn({ toolName, input, toolCallId: `tc-${Math.random()}` });
  };
  const compact = async () => { for (const fn of on("session_compact")) await fn({}); };
  // What the agent actually RECEIVES: the steers delivered at the end of the turn
  // that made the change (turn_end), the per-turn path. Settling repeatedly instead
  // would walk the completion gate to a park on this test-less fixture — a different
  // mechanism, and not how a session delivers guidance between turns.
  const settle = async () => {
    let out;
    for (const fn of on("turn_end")) out = await fn({ entries: [], toolResults: [{ ok: true }] });
    return (out?.entries || []).filter((e) => e.customType === "asf-steer" && String(e.content).startsWith("ASF standards:")).map((e) => String(e.content));
  };
  const obs = await loadTs("lib/extension/observe-standards.ts");

  const PREV = process.cwd();
  const root = scratchDir("asf-std-");
  execFileSync("git", ["init", "-q"], { cwd: root });
  fs.mkdirSync(path.join(root, "src/auth"), { recursive: true });
  fs.mkdirSync(path.join(root, "db/migrations"), { recursive: true });
  process.chdir(root);
  __clearProjectCache();
  const key = projectKey(root);
  const write = async (rel, content = "export const x = 1;\n") => {
    fs.writeFileSync(path.join(root, rel), content);
    await toolCall("write", { path: rel, content });
  };
  try {
    chk("the observer points at the shipped references dir", fs.existsSync(path.join(obs.referencesDir(), "06h-security.md")), obs.referencesDir());

    await toolCall("read", { path: path.join(REF_DIR, "06b-testing-qa.md") });
    await toolCall("bash", { command: `sed -n 1,80p ${path.join(REF_DIR, "06c-code-quality.md")}` });
    await toolCall("bash", { command: `echo ${path.join(REF_DIR, "06h-security.md")}` });
    await write("src/auth/login.ts");
    const s1 = await settle();
    chk("a source write through the real handler delivers one standards steer", s1.length === 1, String(s1.length));
    chk("a read tool call kept 06b out of it", !/06b-testing-qa/.test(s1[0] || ""));
    chk("a shell read kept 06c out of it", !/06c-code-quality/.test(s1[0] || ""));
    chk("NEGATIVE: merely echoing a reference path is not a read — 06h is still pointed at", /06h-security/.test(s1[0] || ""), (s1[0] || "").slice(0, 200));
    chk("NEGATIVE: the baseline is not repeated per edit", !/06i-completeness|06b-testing-qa|06c-code-quality/.test(s1[0] || ""));

    await toolCall("edit", { path: "src/auth/login.ts", edits: [] });
    chk("a second change in the same domain does not steer again", (await settle()).length === 0);

    await write("db/migrations/1.sql", "select 1;\n");
    const s2 = await settle();
    chk("a change in a NEW domain steers for that domain only", s2.length === 1 && /06j-data-model/.test(s2[0]) && !/06h-security|06i-completeness/.test(s2[0]), (s2[0] || "").slice(0, 160));

    await toolCall("write", { path: "README.md", content: "# x\n" });
    chk("NEGATIVE: a docs write does not steer", (await settle()).length === 0);

    await compact();
    await toolCall("edit", { path: "src/auth/login.ts", edits: [] });
    const s3 = await settle();
    chk("after a compaction (real handler) the pointer is given again", s3.length === 1 && /06h-security/.test(s3[0]), String(s3.length));
    chk("the re-point carries the domain standard, not the baseline", /06h-security/.test(s3[0] || "") && !/06b-testing-qa/.test(s3[0] || ""));

    // The case delivery dedupe would swallow: the SAME pointer as before, after a
    // second compaction, with the baseline re-read so only the domain standard is due.
    await compact();
    for (const b of ["06b-testing-qa", "06c-code-quality", "06i-completeness"]) await toolCall("read", { path: path.join(REF_DIR, `${b}.md`) });
    await write("db/migrations/1.sql", "select 2;\n");
    const s4 = await settle();
    chk("a second compaction re-points a domain-only steer that was delivered before", s4.length === 1 && /06j-data-model/.test(s4[0] || ""), String(s4.length));

    console.log("=== sparsity: one steer per domain, never one per edit ===");
    const { MAX_STANDARD_STEERS_PER_RUN } = await loadTs("lib/extension/observe-standards.ts");
    // The rule, at unit level: an offered domain is never offered again, so N edits
    // in one domain cost one steer and six domains cost six — not one per edit.
    const offered = new Set();
    let steers = 0;
    for (let i = 0; i < 50; i++) {
      const due = standardsDue("src/auth/login.ts", root, { offered });
      if (due.length) { steers++; for (const d of due) offered.add(d.ref); }
    }
    chk("50 edits in one domain cost ONE steer", steers === 1, String(steers));
    const domains = [
      "src/auth/a.ts", "db/migrations/2.sql", "src/client/http.ts",
      "src/cache.ts", "test/test-y.mjs", ".github/workflows/ci.yml",
    ];
    const offered2 = new Set();
    const order = [];
    for (const f of domains) {
      const due = standardsDue(f, root, { offered: offered2 });
      if (due.length) { order.push(due[0].ref); for (const d of due) offered2.add(d.ref); }
    }
    chk("six domains cost six steers, one each", order.length === 6, String(order.length));
    chk("the security domain is named first", order[0] === "06h-security", order.join(","));
    chk("every domain got its own standard", new Set(order).size === 6, order.join(","));
    chk("the cap is six, the number of domains", MAX_STANDARD_STEERS_PER_RUN === 6, String(MAX_STANDARD_STEERS_PER_RUN));

    // Live: a standard already read is not pointed at, and the cap silences the rest.
    await toolCall("read", { path: path.join(REF_DIR, "06h-security.md") });
    await toolCall("edit", { path: "src/auth/b.ts", edits: [] });
    chk("a standard already read is not pointed at", (await settle()).length === 0);
  } finally {
    process.chdir(PREV);
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(homeStateDir(root, key), { recursive: true, force: true });
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  return fail === 0;
}
