/**
 * The declaration ASF ships must reach the place the loop guard reads.
 *
 * The guard loads from `<agentDir>/obligations.d/*.json` and from sibling
 * `<agentDir>/extensions/<name>/obligations.d/`. ASF installs as an npm package
 * under `<agentDir>/npm/node_modules/pi-aia-asf/`, which is neither — measured:
 * the guard's own loader returned `filesRead: 0, obligations: 0` for the real
 * install, and 17 when the same file was placed at `<agentDir>/obligations.d/`.
 *
 * So this suite checks the contract, not the implementation detail: after a
 * session start the file the guard looks for exists, is byte-identical to the
 * package's, validates against ASF's own declaration rules, and is not rewritten
 * when it is already current.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "jiti";

import { loadDeclarations, assertSignalsExist } from "../lib/gates/declarations.mjs";

let pass = 0, fail = 0;
const chk = (name, cond, detail = "") => {
  if (cond) { console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`); pass++; }
  else { console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); fail++; }
};

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const jiti = createJiti(import.meta.url, { interopDefault: true });
const { ensureObligationsInstalled, obligationsInstallPath, obligationsSourcePath } = await jiti.import(
  path.join(ROOT, "lib/extension/obligations-install.ts"),
);

export async function run({ events }) {

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "asf-oblig-"));
  const agent = path.join(tmp, "agent");
  const dst = obligationsInstallPath(agent);
  const src = obligationsSourcePath(ROOT);

  console.log("=== 1. the path is the one the guard reads ===");
  chk("the install path is <agentDir>/obligations.d/aia-asf.json",
    dst === path.join(agent, "obligations.d", "aia-asf.json"), dst);
  chk("the source is the package's own declaration", src === path.join(ROOT, "obligations.d", "aia-asf.json"), src);
  chk("the package really ships a declaration", fs.existsSync(src));

  console.log("=== 2. a first session start installs it ===");
  const first = ensureObligationsInstalled(agent, ROOT);
  chk("it reports that it wrote the file", first.installed === true, JSON.stringify(first));
  chk("the file exists where the guard looks", fs.existsSync(dst));
  chk("it is byte-identical to the package's", fs.readFileSync(dst, "utf8") === fs.readFileSync(src, "utf8"));

  console.log("=== 3. it is idempotent — a session start must not rewrite every time ===");
  const mtime = fs.statSync(dst).mtimeMs;
  const second = ensureObligationsInstalled(agent, ROOT);
  chk("a second call writes nothing", second.installed === false, JSON.stringify(second));
  chk("and says why", /already current/.test(second.reason), second.reason);
  chk("the file is untouched", fs.statSync(dst).mtimeMs === mtime);

  console.log("=== 4. a stale copy is replaced, not trusted ===");
  fs.writeFileSync(dst, JSON.stringify({ source: "aia-asf", obligations: [] }));
  const third = ensureObligationsInstalled(agent, ROOT);
  chk("a stale declaration is overwritten", third.installed === true, JSON.stringify(third));
  chk("and the package's content is back", fs.readFileSync(dst, "utf8") === fs.readFileSync(src, "utf8"));

  console.log("=== 5. a missing package file is reported, never silent ===");
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "asf-oblig-empty-"));
  const missing = ensureObligationsInstalled(agent, empty);
  chk("a package with no declaration is not reported as installed", missing.installed === false);
  chk("and the reason names the cause", /no declaration file/.test(missing.reason), missing.reason);

  console.log("=== 6. what lands there is a valid declaration ===");
  const loaded = loadDeclarations(ROOT);
  chk("ASF's declaration validates", loaded.ok === true, loaded.problems.join("; "));
  chk("it carries the obligations ASF ships", loaded.obligations.length >= 17, String(loaded.obligations.length));
  const signalProblems = assertSignalsExist(ROOT, loaded.obligations);
  chk("every obligation's named test and assertion exist", signalProblems.length === 0, signalProblems.join("; "));

  // The installed copy must validate too — a file that lands but is malformed is
  // worse than a missing one, because it looks like enforcement.
  const installedDir = fs.mkdtempSync(path.join(os.tmpdir(), "asf-oblig-check-"));
  fs.mkdirSync(path.join(installedDir, "obligations.d"), { recursive: true });
  fs.copyFileSync(dst, path.join(installedDir, "obligations.d", "aia-asf.json"));
  const installedParsed = JSON.parse(fs.readFileSync(path.join(installedDir, "obligations.d", "aia-asf.json"), "utf8"));
  chk("the installed copy parses as the guard expects", installedParsed.source === "aia-asf" && Array.isArray(installedParsed.obligations));
  chk("and carries every obligation, not a subset", installedParsed.obligations.length === loaded.obligations.length);

  console.log("=== 7. the guard's own loader agrees, when it is installed ===");
  // Optional: ASF must work without the guard, so this is skipped when it is absent.
  const guardLib = path.join(os.homedir(), ".pi/agent/npm/node_modules/pi-vigilant/lib/obligations.ts");
  if (fs.existsSync(guardLib)) {
    try {
      const guard = await jiti.import(guardLib);
      const r = guard.loadObligations({
        extensionDir: path.dirname(path.dirname(guardLib)),
        agentDir: agent,
        projectDir: ROOT,
      });
      chk("the guard loads the installed declaration", r.obligations.length >= 17, `files=${r.filesRead.length} obligations=${r.obligations.length}`);
      chk("with no load errors", r.errors.length === 0, r.errors.join("; "));
      const auth = guard.applicableObligations(r.obligations, { paths: ["src/auth/login.ts"], tools: ["edit"], areas: [], specText: [] });
      chk("and an auth edit triggers a security obligation", auth.some((o) => o.area === "security"), auth.map((o) => o.id).join(","));
    } catch (e) {
      chk("the guard's loader could be exercised", false, e.message);
    }
  } else {
    console.log("  SKIP  the guard is not installed here — ASF works without it");
  }

  console.log("=== 8. the session start itself does it (the wiring, not just the helper) ===");
  // homedir() resolves $HOME at call time, so a temporary HOME makes this a real
  // session start without touching the developer's own agent directory.
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "asf-oblig-home-"));
  const prevHome = process.env.HOME;
  process.env.HOME = fakeHome;
  try {
    if (Array.isArray(events)) {
      for (const fn of events.filter((e) => e.ev === "session_start").map((e) => e.fn)) await fn({}, {});
      const live = path.join(fakeHome, ".pi", "agent", "obligations.d", "aia-asf.json");
      chk("a real session_start installs the declaration", fs.existsSync(live), live);
      chk("and it is the package's content", fs.existsSync(live) && fs.readFileSync(live, "utf8") === fs.readFileSync(src, "utf8"));
    } else {
      chk("the harness exposes the registered handlers", false, "globalThis.__asfEvents missing");
    }
  } finally {
    process.env.HOME = prevHome;
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(empty, { recursive: true, force: true });
  fs.rmSync(installedDir, { recursive: true, force: true });

  console.log(`\n${pass} passed, ${fail} failed`);
  return fail === 0;

}
