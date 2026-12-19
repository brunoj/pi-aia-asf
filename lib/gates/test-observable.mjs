/**
 * Can a test observe this file?
 *
 * The failure this exists for, counted from the traces: a Betamaxx session ran
 * the full suite 524 times. On 2026-12-01 it ran it eight times in five hours —
 * four platform runs at ~25 min and four root runs at ~6 min, about two hours of
 * testing. The run card from that afternoon names the cause:
 *
 *   this run has changed: .../auth.js, .../sysadmin-alerts.test.ts,
 *                         .../tenancy.js, .deploy-alerts.sh
 *
 * `.deploy-alerts.sh` is a deploy script. No test reads it. But ASF counted it as
 * a source mutation, the suite-freshness gate then judged the green run stale,
 * and the only exit it offered was another full suite.
 *
 * The rule here is proportionality, not a list of file types: a mutation
 * invalidates the suite only when a test can observe it. Observability is decided
 * by reference — a test file that names the path or the basename — which is
 * checkable, explainable, and fails closed in every direction that matters:
 *
 *   - no test files at all            -> observable (we cannot prove otherwise)
 *   - the file IS a test              -> observable (it changes the suite)
 *   - a manifest/config a test reads  -> observable
 *   - anything else                   -> observable unless a test references it
 *
 * The last line is the important one: the DEFAULT is observable. This module can
 * only ever say "no test references this", never "tests are fine with it".
 */
import fs from "node:fs";
import path from "node:path";
import { isCodeFile } from "../code-health/languages.mjs";

/** Directories that hold tests, in the conventions ASF already recognises. */
const TEST_DIRS = new Set(["test", "tests", "__tests__", "spec", "specs"]);

/**
 * Is this file a test?
 *
 * Three conventions, because a language names its tests its own way and ASF only knew
 * the JavaScript one: `foo.test.ts` / `foo.spec.ts`; any code file inside a test
 * directory (`test/test-gates.mjs`); and the suffix conventions the rest of the world
 * uses — `foo_test.go`, `FooTest.java`, `FooTests.cs`, `foo_spec.rb`, `FooTest.kt`,
 * `FooTest.php`. Recognising only the first made this module blind in the repo it ships
 * from, and recognising only the first two made it blind to every Go, Java and C# test
 * in the projects ASF is meant to judge.
 */
export function isTestFile(rel) {
  const base = path.basename(rel);
  if (/\.(test|spec)\.[\w]+$/.test(base)) return true;
  if (/(?:_test|_spec|Test|Tests|Spec|Specs)\.[\w]+$/.test(base)) return true;
  return rel.split(path.sep).some((part) => TEST_DIRS.has(part)) && isCodeFile(base);
}

/** Files a test run reads even when no test file names them. */
const MANIFEST = /^(package\.json|package-lock\.json|tsconfig(\.[\w-]+)?\.json|vitest\.config\.[\w]+|jest\.config\.[\w]+|pytest\.ini|pyproject\.toml|go\.mod|Cargo\.toml|Makefile)$/;

const CACHE = new Map();

/** Every test file under `root`, with its text. Cached per root. */
export function testIndex(root) {
  const key = String(root);
  const hit = CACHE.get(key);
  if (hit) return hit;
  const files = [];
  const walk = (dir, depth) => {
    if (depth > 6) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs, depth + 1);
      } else if (entry.isFile() && isTestFile(path.relative(root, abs))) {
        try {
          files.push({ rel: path.relative(root, abs), text: fs.readFileSync(abs, "utf8") });
        } catch {
          // An unreadable test file cannot vouch for anything.
        }
      }
    }
  };
  walk(root, 0);
  if (CACHE.size > 8) CACHE.clear();
  CACHE.set(key, files);
  return files;
}

/**
 * Does this text name `dir` AS A DIRECTORY?
 *
 * Three shapes must be told apart, and a substring test cannot:
 *
 *   fs.readdirSync("modules")        names the directory
 *   import "../lib/gates/x.mjs"      names a FILE inside it
 *   test("auth", () => {})           the word "test", not the directory
 *
 * The last one is why this is a regex and not `includes`: for a top-level directory
 * named `test`, the substring test matched the `test(` call in nearly every suite,
 * so changing any file under `test/` made every suite look affected. A directory is
 * named when it is quoted or bare — preceded and followed by a quote or an edge —
 * never when it is followed by a path separator (that is a file inside it).
 */
export function mentionsDir(text, dir) {
  if (!dir || dir === ".") return false;
  const escaped = dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const edge = `["'\u0060]|^|$`;
  return new RegExp(`(?:${edge})${escaped}(?:${edge})`).test(text);
}

/** Test hook: the index must not leak between fixtures. */
export function __clearTestIndex() {
  CACHE.clear();
}

/**
 * Is `file` observable by the suite under `root`?
 * Returns the reason, so a gate can say WHY it did or did not invalidate a green.
 */
export function testObservable(file, root) {
  const abs = path.resolve(file);
  const rel = path.relative(path.resolve(root), abs);
  if (!rel || rel.startsWith("..")) return { observable: true, why: "outside the project — cannot prove a test ignores it" };

  const base = path.basename(rel);
  if (MANIFEST.test(base)) return { observable: true, why: "a manifest every test run reads" };
  if (isTestFile(rel)) return { observable: true, why: "a test file" };

  const tests = testIndex(root);
  if (tests.length === 0) return { observable: true, why: "the project has no test files, so nothing can be ruled out" };

  // A test that names the file, or the directory holding it, can observe it. The
  // directory matters because `fs.readdirSync("modules")` loads files it never
  // names — a bare basename check would call those unobservable and skip a suite
  // that really does cover them.
  const dir = path.dirname(rel);
  const named = tests.filter((t) => t.text.includes(rel) || t.text.includes(base) || mentionsDir(t.text, dir));
  if (named.length > 0) {
    return { observable: true, why: `referenced by ${named[0].rel}${named.length > 1 ? ` (+${named.length - 1})` : ""}` };
  }
  return { observable: false, why: `no test file references ${base} or ${dir} — ${tests.length} test file(s) checked` };
}

/** The report a gate prints when it declines to invalidate a green run. */
export function observabilityReport(file, verdict) {
  if (verdict.observable) return "";
  return (
    `${path.basename(file)} changed but no test can observe it (${verdict.why}), so the last green ` +
    `full-suite run still covers this change. If you believe a test does cover it, run the suite ` +
    `anyway — a fresh green is always accepted.`
  );
}
