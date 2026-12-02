#!/usr/bin/env node
/**
 * Which suites does this change affect?
 *
 *   node test/select.mjs            the suites to run, one per line, or FULL
 *   node test/select.mjs --explain  the sentence, then the list
 *   node test/select.mjs --json     the raw result, for the runner
 *
 * `run-all.sh --targeted` uses this. The exit code is always 0: the answer is in the
 * output ("FULL" or a list), and a non-zero exit would abort any shell caller running
 * under `set -e` — including the runner, which is the one caller that matters.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { changedFiles, selectSuites, selectionReport } from "../lib/gates/suite-select.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const suites = fs.readFileSync(path.join(HERE, "suites.txt"), "utf8").split("\n").map((s) => s.trim()).filter(Boolean);

const args = process.argv.slice(2);
const result = selectSuites(changedFiles(ROOT), ROOT, suites);

if (args.includes("--json")) {
  console.log(JSON.stringify(result, null, 2));
} else if (args.includes("--explain")) {
  console.log(selectionReport(result, suites));
  if (!result.full) for (const suite of result.selected) console.log(suite);
} else if (result.full) {
  console.log("FULL");
} else {
  for (const suite of result.selected) console.log(suite);
}

process.exit(0);
