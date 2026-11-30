/**
 * SOURCE SCOPE suite — `gate.source.exclude`.
 *
 * `isSourcePath` answers "would a programmer write this file?". That is the right
 * question for *opening* a run and the wrong one for the completion gate, which
 * needs "can the suite tell whether this file is correct?". The two agree for
 * application source and disagree for operational scripts: `.deploy-0567.sh` and
 * `.bmx-0567-verify.js` are source by extension and invisible to the platform
 * suite, so the gate demanded a 30-minute full run that validated nothing.
 *
 * The fix is a declaration, not an escape hatch, so this suite pins the guards as
 * hard as the feature:
 *
 *   - a glob is project-relative and cannot reach into a sibling checkout;
 *   - `*` does not cross a directory, `**` does;
 *   - an excluded path is still TOUCHED (recorded on the card), it just does not
 *     set `sourceMutated`;
 *   - `.asf/config.json` is itself source, so the run that adds an exclusion still
 *     owes a suite run — the exclusion only helps the next run;
 *   - an unexcluded source path still sets `sourceMutated` (the negative case that
 *     would make the whole gate vacuous).
 *
 * Per ADR-0002 nothing here writes a developer's live run state.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.ASF_STATE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "asf-source-scope-"));
process.on("exit", () => {
  try {
    fs.rmSync(process.env.ASF_STATE_ROOT, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

const { isSourcePath, isExcluded, bashWritesSource, classifyToolCall } = await import("../lib/activation.mjs");
const { globToRe, matchesAny } = await import("../lib/decisions/glob.mjs");
const { renderRunCard } = await import("../lib/run-card.mjs");

const results = [];
const chk = (name, ok, detail) => results.push({ name, ok: !!ok, detail });

const ROOT = "/tmp/asf-scope-proj";
const EX = [".deploy-*.sh", ".bmx-*.js", "scripts/ops/**"];

// ─── 1. The matcher ─────────────────────────────────────────────────────────
chk("a dotfile deploy script matches its glob", isExcluded(`${ROOT}/.deploy-0567.sh`, EX, ROOT));
chk("a dotfile verify script matches its glob", isExcluded(`${ROOT}/.bmx-0567-verify.js`, EX, ROOT));
chk("a directory glob covers what is under it", isExcluded(`${ROOT}/scripts/ops/rollout.sh`, EX, ROOT));
chk("NEGATIVE: an ordinary source file is not excluded", !isExcluded(`${ROOT}/lib/app.ts`, EX, ROOT));
chk("NEGATIVE: `*` does not cross a directory", !isExcluded(`${ROOT}/scripts/ops/deep/x.sh`, ["scripts/ops/*.sh"], ROOT));
chk("`**` does cross a directory", isExcluded(`${ROOT}/scripts/ops/deep/x.sh`, ["scripts/ops/**"], ROOT));
chk("NEGATIVE: a path outside the root is never excluded", !isExcluded("/tmp/other/.deploy-1.sh", EX, ROOT));
chk("NEGATIVE: a relative escape is not excluded", !isExcluded("../other/.deploy-1.sh", EX, ROOT));
// The two above only bite when the glob could otherwise reach the path, so pin it
// with a glob that WOULD match the outside path if the root guard were missing.
chk("NEGATIVE: a `**` glob cannot reach a sibling checkout",
  !isExcluded("/tmp/other/.deploy-1.sh", ["**/.deploy-*.sh"], ROOT));
chk("NEGATIVE: and cannot reach it through a relative escape",
  !isExcluded("../other/.deploy-1.sh", ["**/.deploy-*.sh"], ROOT));
chk("POSITIVE: the same `**` glob does match inside the root",
  isExcluded(`${ROOT}/sub/.deploy-1.sh`, ["**/.deploy-*.sh"], ROOT));
chk("NEGATIVE: an empty exclusion list excludes nothing", !isExcluded(`${ROOT}/.deploy-1.sh`, [], ROOT));
chk("NEGATIVE: a non-array exclusion excludes nothing", !isExcluded(`${ROOT}/.deploy-1.sh`, "nope", ROOT));

// ─── 2. The gate: excluded is not source, unexcluded still is ───────────────
chk("an excluded script is not source", !isSourcePath(`${ROOT}/.deploy-0567.sh`, EX, ROOT));
chk("POSITIVE: the same script without the exclusion IS source", isSourcePath(`${ROOT}/.deploy-0567.sh`));
chk("POSITIVE: an unexcluded source file is still source", isSourcePath(`${ROOT}/lib/app.ts`, EX, ROOT));
chk("an excluded path is still a MUTATION (it is recorded, not ignored)",
  classifyToolCall("write", { path: `${ROOT}/.deploy-0567.sh` }, { exclude: EX, root: ROOT }).mutates === true);
chk("…but it does not set source", classifyToolCall("write", { path: `${ROOT}/.deploy-0567.sh` }, { exclude: EX, root: ROOT }).source === false);
chk("an unexcluded write still sets source", classifyToolCall("write", { path: `${ROOT}/lib/app.ts` }, { exclude: EX, root: ROOT }).source === true);
chk("NEGATIVE: without the exclusion the same write sets source", classifyToolCall("write", { path: `${ROOT}/.deploy-0567.sh` }).source === true);

// ─── 3. Bash writes honour the same scope ──────────────────────────────────
chk("a bash write to an excluded script is not a source mutation",
  bashWritesSource(`cat > ${ROOT}/.deploy-0567.sh <<'EOF'\necho hi\nEOF`, EX, ROOT).writes === false);
chk("POSITIVE: the same bash write without the exclusion IS a source mutation",
  bashWritesSource(`cat > ${ROOT}/.deploy-0567.sh <<'EOF'\necho hi\nEOF`).writes === true);
chk("POSITIVE: a bash write to real source is still a source mutation",
  bashWritesSource(`cat > ${ROOT}/lib/app.ts <<'EOF'\nx\nEOF`, EX, ROOT).writes === true);

// ─── 4. Guard 1: the config that declares the exclusion is itself source ────
chk("GUARD: `.asf/config.json` is source, so adding an exclusion cannot escape the run that adds it",
  isSourcePath(`${ROOT}/.asf/config.json`, EX, ROOT) === true);
chk("GUARD: and a bash write to it is a source mutation",
  bashWritesSource(`cat > ${ROOT}/.asf/config.json <<'EOF'\n{}\nEOF`, EX, ROOT).writes === true);

// ─── 5. Guard 2: the exclusion is reported on the run card ──────────────────
const card = renderRunCard({ phase: "implementation", scale: "small", nextStep: "run the tests", sourceExcluded: EX }).text;
chk("GUARD: the run card names the exclusion", card.includes("gate.source.exclude"));
chk("GUARD: and lists the globs", card.includes(".deploy-*.sh"));
chk("NEGATIVE: a card with no exclusions says nothing about scope",
  !renderRunCard({ phase: "implementation", scale: "small", nextStep: "x" }).text.includes("gate.source.exclude"));
chk("the card stays inside its byte ceiling with an exclusion line",
  renderRunCard({ phase: "implementation", scale: "small", nextStep: "run the tests", sourceExcluded: EX }).over === false);

// ─── 6. The matcher is the register's, not a second implementation ─────────
chk("the exclusion matcher is the decision register's matcher",
  matchesAny("scripts/ops/x.sh", ["scripts/ops/**"]) === globToRe("scripts/ops/**").test("scripts/ops/x.sh"));

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? ` — ${r.detail}` : ""}`);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) {
  console.log("FAILED: " + failed.map((f) => f.name).join(" | "));
  process.exit(1);
}
export const selfReports = true;
