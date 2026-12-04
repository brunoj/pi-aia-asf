/**
 * Which ASF standard governs the file being changed?
 *
 * The library is only worth what the agent reads of it, and the traces say it read
 * almost nothing. Ten Betamaxx and Conversense sessions — ~203k tool calls, ~13,600
 * source edits — read the 18 standards 27 times in total. 06h-security, 06j-data-model,
 * 06f-stability, 06k-performance, 06g-test-design and 07-release were never read, while
 * the agent made 283 security edits, 111 data-model edits, 474 stability edits and
 * 4,499 test edits. Not one of those edits had its standard in context.
 *
 * The SKILL.md table that says "read 06h when touching untrusted input" did not change
 * that: it is read once, if at all, and lost at the next compaction. What did work was
 * the run card naming decisions in force — `asf_decisions get` went from 0 to 40 calls,
 * most of them right after a card. A pointer at the moment of the work is what gets
 * followed. This module supplies that pointer for the standards: given the file being
 * changed, which standard governs it, and the one line that says why.
 *
 * It routes; it does not judge. The rules live in the references and nowhere else.
 */
import fs from "node:fs";
import path from "node:path";

/**
 * Read before ANY source change — SKILL.md Phase 6's mandatory set.
 *
 * Not routed per file any more: the contract (lib/gates/contract.mjs) re-states it
 * after every compaction, which is where it was being lost. Routing it per edit as
 * well made every first change carry four standards instead of the one that governs
 * the file — the opposite of sparse.
 */
export const BASELINE = ["06b-testing-qa", "06c-code-quality", "06i-completeness"];

/**
 * Domain routes. `match` reads the project-relative path; the first word of `why` is
 * what the agent sees. Ordered by consequence: a security edit is named first.
 */
export const ROUTES = [
  {
    ref: "06h-security",
    why: "auth, secrets, sessions, permissions or untrusted input — threat model, ASVS DoD, least privilege",
    // A word boundary on both sides: `author-card` is not auth, `tokenizer` is not a token.
    match: /(^|[/._-])(auth|authn|authz|authenticat\w*|authoriz\w*|login|logout|sessions?|tokens?|passwords?|passwd|credentials?|secrets?|crypto|encrypt\w*|decrypt\w*|permissions?|rbac|acl|csrf|cors|sanitiz\w*|oauth\w*|jwt|api-?keys?|signup|invites?|webhooks?)([/._-]|$)/i,
  },
  {
    ref: "06j-data-model",
    why: "a store, schema or model — ownership per relationship, invariant and non-effect tests",
    // The store is named by the driver and by the module that wraps it, not only by
    // the relational shapes: `modules/mongodb/mongodb.js` and `modules/*/store.js`
    // are where a document store's data model actually lives, and they matched
    // nothing before. Segment-anchored, so `restore.ts` is not a store and
    // `feedback.ts` is not a db.
    match: /(^|[/._-])(migrations?|schema|models?|entit(y|ies)|repositor(y|ies)|prisma|mongoose|collections?|seeds?|dao|db|mongodb|mongo|stores?|persistence|database|knex|sequelize|typeorm|drizzle|dynamodb|firestore|postgres|mysql|sqlite|tables?)([/._-]|$)|\.sql$/i,
  },
  {
    ref: "06f-stability",
    why: "external calls, daemons or background work — timeouts, bounded retries, idempotency",
    match: /(^|[/._-])(client|http|fetch|api|retry|timeout|daemon|worker|queue|cron|scheduler|job|consumer|producer|socket|stream|reconnect|webhook|integration)s?([/._-]|$)/i,
  },
  {
    ref: "06k-performance",
    why: "a query, loop, job, cache or endpoint — the measurement contract and test placement",
    // `indexes`, not `index`: a barrel file named index.js is not a performance
    // concern, and routing it here taught the agent to ignore the steer.
    match: /(^|[/._-])(cache|indexes|batch|bench|perf|pool|pagination|search|aggregat|quer(y|ies)|scan|sort|lookup|join)/i,
  },
  {
    ref: "06g-test-design",
    why: "a test — derive cases from risk, test triggers and non-triggers, keep it deterministic",
    match: /(\.(test|spec)\.[\w]+$|(^|\/)(tests?|__tests__|spec)\/)/i,
  },
  {
    ref: "07-release",
    why: "release, deploy or CI — the release policy and test-on-publish",
    match: /(^|\/)(\.github\/workflows\/|dockerfile|docker-compose|release|deploy|publish|changelog\.md$|\.gitlab-ci|ci\/)/i,
  },
];

const CODE = /\.(m?[jt]sx?|c[jt]s|py|go|rs|rb|java|kt|php|cs|sql|vue|svelte|sh|ya?ml|tf|prisma)$|(^|\/)dockerfile$/i;

/** Is this a file whose change a standard can govern? Docs and data are not. */
export function isGovernedChange(rel) {
  return CODE.test(String(rel || ""));
}

/** The domain standards for one file, most consequential first. Never the baseline. */
export function standardsFor(file, root) {
  const rel = root ? path.relative(root, path.resolve(file)) : String(file || "");
  if (!rel || rel.startsWith("..") || !isGovernedChange(rel)) return [];
  if (/(^|\/)node_modules\//.test(rel)) return [];
  return ROUTES.filter((r) => r.match.test(rel)).map(({ ref, why }) => ({ ref, why }));
}

/** Which standard, if any, does this path read? `null` for anything outside the library. */
export function standardRead(p) {
  const m = String(p || "").match(/skills\/aia-asf\/references\/(0[\w-]+)\.md$/);
  return m ? m[1] : null;
}

/**
 * The standards the agent still has to read for this change.
 *
 * `consulted` is what it read since the last compaction — a compaction drops the text,
 * so a standard read before it is not in context any more. `offered` is what has
 * already been pointed at this run: a pointer is given once, because the second copy
 * of a steer is noise and the corpus is full of what noise costs.
 */
export function standardsDue(file, root, { consulted = new Set(), offered = new Set() } = {}) {
  const rel = root ? path.relative(root, path.resolve(file)) : String(file || "");
  if (!isGovernedChange(rel) || rel.startsWith("..")) return [];
  // Domain standards only, in consequence order (ROUTES is ordered). The baseline
  // is the contract's job, so a first change carries one standard, not four.
  return standardsFor(file, root).filter((s) => !consulted.has(s.ref) && !offered.has(s.ref));
}

/**
 * The three questions a standard answers, read from the standard itself.
 *
 * A path is a document; three questions are an instruction. Checklist research is
 * consistent that short, action-bound checklists reduce omission while long
 * documents do not get read — and progressive disclosure says the same from the
 * other side. The questions are parsed from the reference, never invented here:
 * a steer that carries ASF's own paraphrase of a rule is a second source of truth.
 */
const questionCache = new Map();

export function questionsFor(ref, referencesDir) {
  const key = `${referencesDir}\u0000${ref}`;
  if (questionCache.has(key)) return questionCache.get(key);
  let questions = [];
  try {
    const text = fs.readFileSync(path.join(referencesDir, `${ref}.md`), "utf8");
    const start = text.indexOf("## Questions this answers");
    if (start !== -1) {
      const rest = text.slice(start + "## Questions this answers".length);
      const end = rest.search(/\n## /);
      const body = end === -1 ? rest : rest.slice(0, end);
      questions = body
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.startsWith("- "))
        .map((l) => l.slice(2).trim())
        .filter(Boolean)
        .slice(0, 3);
    }
  } catch {
    /* a missing reference falls back to the path, never to invented questions */
  }
  questionCache.set(key, questions);
  return questions;
}

/** The steer: each standard with its path and the questions it answers. `afterCompaction` is the re-point's ordinal. */
export function standardsSteer({ file, due, referencesDir, afterCompaction = 0 }) {
  if (due.length === 0) return "";
  // The re-point after a compaction must not be textually identical to the first one:
  // steers are delivered once per text, so an identical re-point would be swallowed —
  // which is exactly when it is needed. Saying why it repeats is also the honest text.
  const again = afterCompaction > 0 ? ` (again — compaction ${afterCompaction} dropped the text you read)` : "";
  const lines = due.map((d) => {
    const qs = questionsFor(d.ref, referencesDir);
    const head = `  - ${d.ref} — ${d.why}`;
    const asks = qs.length ? `\n    ${qs.map((q) => `· ${q}`).join("\n    ")}` : "";
    return `${head}${asks}\n    full standard: ${path.join(referencesDir, `${d.ref}.md`)}`;
  });
  return (
    `ASF standards: you are changing ${path.basename(String(file))}${again}. Build it to the standard — ` +
    `read ${due.length === 1 ? "this" : "these"} before you go further (each is short and single-concern):\n` +
    lines.join("\n") +
    `\nPointed at once per run and again after a compaction, because the text is gone then. ` +
    `Guidance, not a stop.`
  );
}
