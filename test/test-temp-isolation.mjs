/**
 * A temp tree is never inside the project.
 *
 * The failure this pins, reported from a real project: its test helper created a temp tree
 * under `.bmx-tmp` INSIDE the repo, and a check (`attestFromBuiltPack`) walked up from that
 * temp tree and found the REAL pack instead of the temp one. The suite then passed or
 * failed for a reason that had nothing to do with the code under test, and the workaround
 * was "run the root suite with the default TMPDIR and the platform suite with TMPDIR inside
 * the repo" — a hidden coupling between a verdict and an ambient environment variable.
 *
 * 06g: every test names the risk it derives from, has a trigger and a non-trigger, is
 * deterministic (no clock, no network, no ordering), and asserts what must NOT change.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { isInside, isTempName, tempEntriesIn, tempIsolationGaps, safeTmpdir } from "../lib/temp-isolation.mjs";
import { scratchDir, scratchRemove } from "../lib/scratch.mjs";

let pass = 0;
let fail = 0;
const chk = (name, cond, detail = "") => {
  if (cond) {
    console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`);
    pass++;
  } else {
    console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`);
    fail++;
  }
};

/** A throwaway project on real disk, outside the temp dir under test. */
function fixture(name) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `asf-ti-${name}-`)));
  return {
    root,
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

const CLI = path.join(process.cwd(), "scripts", "temp-isolation.mjs");

export async function run() {
  // ── 1. What is inside the project ─────────────────────────────────────────────
  // Risk: the containment test is too loose and a sibling directory counts as inside, so
  // a temp tree next to the repo is wrongly refused — or too strict and a temp tree under
  // the repo is missed.

  console.log("=== 1. containment is exact, not a prefix match ===");
  {
    const f = fixture("inside");
    try {
      chk("TRIGGER: the root itself is inside", isInside(f.root, f.root));
      chk("TRIGGER: a child is inside", isInside(f.root, path.join(f.root, "a", "b")));
      chk("NON-TRIGGER: a sibling with the same prefix is NOT inside", !isInside(f.root, `${f.root}2`), `${f.root}2`);
      chk("NON-TRIGGER: the parent is NOT inside", !isInside(f.root, path.dirname(f.root)));
      chk("NON-TRIGGER: an unrelated path is NOT inside", !isInside(f.root, "/var/tmp"));
      chk("NON-TRIGGER: no root is never inside", !isInside(null, f.root));
      // A symlink into the project is inside it, however it is spelled.
      const link = path.join(path.dirname(f.root), `asf-ti-link-${process.pid}`);
      fs.symlinkSync(f.root, link);
      try {
        chk("TRIGGER: a symlink into the project is inside", isInside(f.root, link));
      } finally {
        fs.unlinkSync(link);
      }
    } finally {
      f.cleanup();
    }
  }

  // ── 2. What counts as a temp tree ─────────────────────────────────────────────
  // Risk: the detector flags ordinary source, so people turn it off — or misses the exact
  // shape that caused the bug (`.bmx-tmp`).

  console.log("=== 2. temp names, including the shape that caused the bug ===");
  {
    for (const name of ["tmp", ".tmp", "tmp-1", ".tmp-x", "tmp.foo", ".bmx-tmp", "bmx-tmp", "a-tmp", "a.tmp"]) {
      chk(`TRIGGER: ${name} is a temp tree`, isTempName(name));
    }
    for (const name of ["tmpTree", "template", "tmpdir", "src", "lib", "temp", "attempt"]) {
      chk(`NON-TRIGGER: ${name} is not a temp tree`, !isTempName(name));
    }
    chk("NON-TRIGGER: an empty name is not a temp tree", !isTempName(""));
    chk("NON-TRIGGER: a non-string is not a temp tree", !isTempName(null));
  }

  // ── 3. What is found in a project ─────────────────────────────────────────────
  // Risk: the scan reports a clean project as dirty, or misses a real temp tree.

  console.log("=== 3. the scan finds temp trees and nothing else ===");
  {
    const f = fixture("scan");
    try {
      fs.mkdirSync(path.join(f.root, "src"));
      fs.mkdirSync(path.join(f.root, ".bmx-tmp"));
      fs.writeFileSync(path.join(f.root, "tmp-1"), "x");
      chk("TRIGGER: the temp trees are found", tempEntriesIn(f.root).join(",") === ".bmx-tmp,tmp-1", tempEntriesIn(f.root).join(","));
      chk("NON-TRIGGER: ordinary directories are not reported", !tempEntriesIn(f.root).includes("src"));
      chk("NON-TRIGGER: a missing project is not an error", tempEntriesIn("/nonexistent-asf-ti").length === 0);
    } finally {
      f.cleanup();
    }
  }

  // ── 4. The gaps, as sentences ─────────────────────────────────────────────────
  // Risk: the rule fires on a clean project (a gate that always fires is not a gate), or
  // stays silent on the exact defect that motivated it.

  console.log("=== 4. a clean project is isolated; the defect is named ===");
  {
    const f = fixture("gaps");
    try {
      chk("NON-TRIGGER: a clean project with an outside TMPDIR has no gaps", tempIsolationGaps({ root: f.root, tmpdir: "/var/tmp" }).length === 0);

      const insideTmp = tempIsolationGaps({ root: f.root, tmpdir: path.join(f.root, ".bmx-tmp") });
      chk("TRIGGER: TMPDIR inside the project is a gap", insideTmp.length === 1, JSON.stringify(insideTmp));
      chk("and the gap says why it matters", /walks? up|attest the wrong artifact/.test(insideTmp[0] || ""), insideTmp[0]);

      fs.mkdirSync(path.join(f.root, ".bmx-tmp"));
      const tree = tempIsolationGaps({ root: f.root, tmpdir: "/var/tmp" });
      chk("TRIGGER: a temp tree inside the project is a gap", tree.length === 1, JSON.stringify(tree));
      chk("and the gap names the directory", /\.bmx-tmp/.test(tree[0] || ""), tree[0]);

      chk("both problems are reported, not just the first", tempIsolationGaps({ root: f.root, tmpdir: path.join(f.root, ".bmx-tmp") }).length === 2);
      chk("NON-TRIGGER: no root means no gaps", tempIsolationGaps({ root: null }).length === 0);
    } finally {
      f.cleanup();
    }
  }

  // ── 5. A safe temp directory ──────────────────────────────────────────────────
  // Risk: the fallback silently returns a directory inside the project, which is the
  // defect it exists to prevent.

  console.log("=== 5. safeTmpdir never returns one inside the project ===");
  {
    const f = fixture("safe");
    try {
      const dir = safeTmpdir(f.root);
      chk("TRIGGER: a safe dir is returned", typeof dir === "string" && dir.length > 0, String(dir));
      chk("TRIGGER: and it is outside the project", !isInside(f.root, dir), `${dir} vs ${f.root}`);
      // When EVERY candidate is inside the root, there is no safe answer — and the honest
      // one is null, not a temp tree under the repo.
      chk("NON-TRIGGER: no safe dir exists when the root contains them all", safeTmpdir("/") === null);
    } finally {
      f.cleanup();
    }
  }

  // ── 6. scratchDir obeys the rule ──────────────────────────────────────────────
  // Risk: ASF's own helper creates a temp tree inside the project, so the rule it enforces
  // on everyone else is violated by the code that enforces it.

  console.log("=== 6. ASF's own temp dirs are outside the project ===");
  {
    const f = fixture("scratch");
    try {
      const dir = scratchDir("asf-ti-", { root: f.root });
      try {
        chk("TRIGGER: scratchDir creates a dir", fs.existsSync(dir));
        chk("TRIGGER: and it is outside the project", !isInside(f.root, dir), dir);
      } finally {
        scratchRemove(dir);
      }
      chk("the dir is removed on request", !fs.existsSync(dir));

      let threw = null;
      try {
        scratchDir("asf-ti-", { root: "/" });
      } catch (e) {
        threw = e;
      }
      chk("TRIGGER: it REFUSES rather than fall back inside the project", threw !== null, threw ? threw.message.slice(0, 80) : "no throw");
      chk("and the refusal says why", /not isolated|walk-up|outside/.test(String(threw?.message || "")), String(threw?.message || "").slice(0, 100));
    } finally {
      f.cleanup();
    }
  }

  // ── 7. The CLI the suite runs ─────────────────────────────────────────────────
  // Risk: the rule exists but the shell walks past it, so the suite never refuses.

  console.log("=== 7. the CLI refuses a dirty project and passes a clean one ===");
  {
    const f = fixture("cli");
    try {
      const clean = execFileSync("node", [CLI, "check", "--root", f.root], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      chk("NON-TRIGGER: a clean project passes", /OK/.test(clean), clean.trim());

      fs.mkdirSync(path.join(f.root, ".bmx-tmp"));
      let code = 0;
      let stderr = "";
      try {
        execFileSync("node", [CLI, "check", "--root", f.root], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      } catch (e) {
        code = e.status;
        stderr = String(e.stderr || "");
      }
      chk("TRIGGER: a dirty project exits non-zero", code === 1, String(code));
      chk("TRIGGER: and names the directory", /\.bmx-tmp/.test(stderr), stderr.trim().slice(0, 120));

      const safe = execFileSync("node", [CLI, "safe-tmpdir", "--root", f.root], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
      chk("TRIGGER: safe-tmpdir prints a path outside the project", safe.length > 0 && !isInside(f.root, safe), safe);
    } finally {
      f.cleanup();
    }
  }

  return fail === 0;
}
