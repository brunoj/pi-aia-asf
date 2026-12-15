/**
 * The temp-isolation check, as a CLI the suite can run.
 *
 * `check` exits non-zero when the project breaks the rule (a temp tree inside the repo, or
 * TMPDIR inside the repo) and prints every gap as a sentence. `safe-tmpdir` prints a temp
 * directory guaranteed outside the project, for a caller that needs one.
 *
 * It is a CLI rather than a library call because the two places that need it are a shell
 * script (`test/run-all.sh`) and a human. A rule that only a library enforces is a rule
 * the shell can walk past.
 */
import { tempIsolationGaps, safeTmpdir } from "../lib/temp-isolation.mjs";

const [verb, ...rest] = process.argv.slice(2);
const rootFlag = rest.indexOf("--root");
const root = rootFlag >= 0 ? rest[rootFlag + 1] : process.cwd();

if (verb === "check") {
  const gaps = tempIsolationGaps({ root });
  if (!gaps.length) {
    console.log(`temp isolation: OK — no temp tree inside ${root}, and TMPDIR is outside it`);
    process.exit(0);
  }
  console.error("temp isolation: REFUSED — a temp tree inside the project is not isolated");
  for (const gap of gaps) console.error(`  - ${gap}`);
  process.exit(1);
} else if (verb === "safe-tmpdir") {
  const dir = safeTmpdir(root);
  if (!dir) {
    console.error(`temp isolation: no temp directory outside ${root} is usable — refusing to fall back to one inside the repo`);
    process.exit(1);
  }
  console.log(dir);
} else {
  console.error("usage: temp-isolation.mjs check [--root <dir>] | safe-tmpdir [--root <dir>]");
  process.exit(2);
}
