/**
 * The mutator the mutation harnesses use: replace one exact string in a file.
 *
 * It lives in the repo because the harness used to call `/tmp/mut.mjs`, and a
 * temp file is not a dependency — when the temp dir was cleaned the harness
 * reported "PATTERN MISSING" for all twenty-one mutations at once, which reads
 * as "every pattern drifted" and is actually "the mutator is gone".
 *
 * Usage:  BACKUP=<pristine copy> node scripts/mutate.mjs <file> <from> <to>
 *
 * Reading the pristine copy rather than the working file makes each mutation
 * independent of the one before it: a restore that failed cannot silently turn
 * the next mutation into a no-op.
 */
import { readFileSync, writeFileSync } from "node:fs";

const [file, from, to] = process.argv.slice(2);
if (!file || from === undefined || to === undefined) {
  console.error("usage: BACKUP=<pristine> node scripts/mutate.mjs <file> <from> <to>");
  process.exit(2);
}
const src = process.env.BACKUP || file;
const orig = readFileSync(src, "utf8");
if (!orig.includes(from)) {
  console.log("PATTERN NOT FOUND");
  process.exit(2);
}
writeFileSync(file, orig.replace(from, to));
