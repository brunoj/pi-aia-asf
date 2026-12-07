/**
 * The typecheck is a gate, so it belongs in the suite.
 *
 * It was not, and the cost was real: a full suite went green while `npm run check`
 * failed with two type errors, and the failure surfaced only when the release script
 * ran it — after the suite had already been paid for twice. A gate that runs only at
 * release time is a gate the iteration loop never sees.
 *
 * It is a suite rather than a preflight step because it is the slowest single check
 * here (~19 s) and the parallel runner can overlap it, and because the resume cache
 * skips it when nothing changed.
 */
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

let pass = 0, fail = 0;
export const selfReports = true;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

console.log("\n=== the extension typechecks against the pinned host API ===\n");

const res = spawnSync("npm", ["run", "--silent", "check"], {
  cwd: ROOT,
  encoding: "utf8",
  timeout: 240_000,
});

const out = `${res.stdout || ""}${res.stderr || ""}`;
const errors = out.split("\n").filter((l) => /error TS\d+/.test(l));

chk("the typecheck ran", res.status !== null, res.status === null ? "it timed out" : `exit ${res.status}`);
chk("it printed the compiler it used", /typecheck: Version \d+/.test(out), (out.match(/typecheck: Version [^\n]*/) || ["(nothing)"])[0]);
chk("it printed the host API version", /host types \d+/.test(out), (out.match(/host types [^\n]*/) || ["(nothing)"])[0]);
chk("it passed", res.status === 0, errors.length > 0 ? errors.slice(0, 3).join(" | ") : "typecheck: OK");
chk("NEGATIVE: a failing typecheck would be visible here", errors.length === 0 || res.status !== 0);

// A `.d.mts` is the declaration a `.ts` file sees. When it omits an export, the
// typecheck still passes — because nothing imports the missing name — so the file
// claims to describe a module and does not. Three files were missing exports this
// way, and the only way to notice was to compare them by hand.
{
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const decls = walk(path.join(ROOT, "lib")).filter((f) => f.endsWith(".d.mts"));
  const gaps = [];
  for (const d of decls) {
    const mjs = d.replace(/\.d\.mts$/, ".mjs");
    if (!fs.existsSync(mjs)) { gaps.push(`${d}: no .mjs beside it`); continue; }
    const src = fs.readFileSync(mjs, "utf8");
    const decl = fs.readFileSync(d, "utf8");
    const names = [...src.matchAll(/export (?:async )?function (\w+)|export const (\w+)|export class (\w+)/g)]
      .map((m) => m[1] || m[2] || m[3]);
    const missing = names.filter((n) => !new RegExp(`\\b${n}\\b`).test(decl));
    if (missing.length) gaps.push(`${path.basename(d)}: ${missing.join(",")}`);
  }
  chk("every .d.mts declares every export of its .mjs", gaps.length === 0, gaps.join(" | "));
  chk("and there is at least one to check", decls.length > 0, String(decls.length));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
