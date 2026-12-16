/**
 * The store runners: one metric each, all reading the same corpus.
 *
 * They live apart from `run.mjs` because the orchestration there is about tools
 * and timeouts, and these are about the store. Keeping them together made one
 * file that was two subjects.
 */
import { classifyProject, familyFindings, derivedCopyFindings } from "./store-family.mjs";
import { declarationFindings } from "./store-declaration.mjs";
import { scanAccessPath } from "./access-path-scan.mjs";
import { scanVectorAccess } from "./access-path-vector.mjs";
import { scanPartitionAccess } from "./access-path-partition.mjs";
import { scanQueryDiscipline } from "./query-discipline.mjs";
import { scanEntityOwnership } from "./entity-ownership.mjs";
import { scanStructureFit } from "./structure-fit.mjs";
import { scanMigrationSafety } from "./migration-safety.mjs";
import { TEST_PATH_RE, CODE_EXT_RE, scanIndexCoverage } from "./index-coverage.mjs";
import { waiverIndex, applyWaivers } from "./waivers.mjs";
import { readStoreDeclaration } from "./store-declaration.mjs";
import { readCorpus, listSourceFiles } from "./files.mjs";

/** Every metric that reads the corpus. They share one read and one index scan. */
const STORE_TOOLS = new Set([
  "asf-index", "asf-plan", "asf-family", "asf-path", "asf-query", "asf-owner", "asf-structure", "asf-migration",
]);

/**
 * One pass over the corpus, nine questions asked of it. Reading the files once and
 * sharing the index scan is what keeps a nine-metric store gate fast enough to run
 * on every settle.
 */
export async function withStoreContext(runnable, root, opts) {
  if (!runnable.some((p) => STORE_TOOLS.has(p.tool))) return opts;
  // The corpus carries test files too: the plan metric asks what the tests assert,
  // and a corpus without them made that metric report "no test file found" on
  // every project. Each scanner filters for what it needs.
  const source = (opts.files || listSourceFiles(root)).filter((f) => CODE_EXT_RE.test(f));
  // The project's ignore list is for SOURCE metrics; tests are the subject of the
  // plan metric, so they are listed without it.
  const tests = listSourceFiles(root, [], { includeTests: true }).filter((f) => TEST_PATH_RE.test(f));
  const files = [...new Set([...source, ...tests])];
  const corpus = opts.corpus || (await readCorpus(root, files, { readFile: opts.readFile, limit: opts.indexLimit }));
  const declaration = readStoreDeclaration(root);
  const coverage = await scanIndexCoverage({ root, corpus, limit: opts.indexLimit });
  return { ...opts, files, corpus, declaration, coverage };
}

/**
 * A finding a waiver excuses is reported with its reason, not deleted.
 *
 * The rules below are line-scoped, so the waiver is too: a project can say "this
 * read is cold and I know it" without switching the metric off.
 */
function withWaivers(corpus, findings) {
  const { kept, waived } = applyWaivers(waiverIndex(corpus), findings);
  return { value: kept.length, findings: kept, waived, scanned: corpus.size };
}

/** The corpus without tests: a test that loops and queries is a test, not N+1. */
function sourceOnly(corpus) {
  return new Map([...corpus].filter(([rel]) => !TEST_PATH_RE.test(rel)));
}

/** The families the code behaves like, and the stores nothing could classify. */
export function runStoreFamily(plan, root, opts = {}) {
  const corpus = sourceOnly(opts.corpus || new Map());
  if (corpus.size === 0) return { value: 0, findings: [], scanned: 0, skipReason: "no source file was read" };
  const classification = classifyProject(corpus);
  const declaration = opts.declaration || { stores: [], errors: [] };
  const findings = [
    ...familyFindings(classification, declaration),
    ...declarationFindings(declaration, classification),
    ...derivedCopyFindings(corpus, classification, declaration),
  ];
  return { value: findings.length, findings, scanned: corpus.size };
}

/** A1–A6: the access-path invariants, one metric. */
export function runAccessPath(plan, root, opts = {}) {
  const corpus = sourceOnly(opts.corpus || new Map());
  const declaration = opts.declaration || { stores: [], errors: [] };
  if (corpus.size === 0) return { value: 0, findings: [], scanned: 0, skipReason: "no source file was read" };
  const findings = [
    ...scanAccessPath({ corpus, declaration }).findings,
    ...scanVectorAccess(corpus, declaration).findings,
    ...scanPartitionAccess(corpus, declaration).findings,
  ];
  return withWaivers(corpus, findings);
}

/** A11–A14: the app's own discipline. */
export function runQueryDiscipline(plan, root, opts = {}) {
  const corpus = sourceOnly(opts.corpus || new Map());
  return withWaivers(corpus, scanQueryDiscipline(corpus).findings);
}

export function runEntityOwnership(plan, root, opts = {}) {
  const corpus = sourceOnly(opts.corpus || new Map());
  return withWaivers(corpus, scanEntityOwnership(corpus, opts.declaration || { stores: [] }).findings);
}

export function runStructureFit(plan, root, opts = {}) {
  const corpus = sourceOnly(opts.corpus || new Map());
  return withWaivers(corpus, scanStructureFit(corpus, opts.declaration || { stores: [] }).findings);
}

export function runMigrationSafety(plan, root, opts = {}) {
  const corpus = sourceOnly(opts.corpus || new Map());
  return withWaivers(corpus, scanMigrationSafety(corpus).findings);
}

