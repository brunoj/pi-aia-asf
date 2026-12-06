/**
 * Code Health Gate — detection & metric planning.
 *
 * Pure module: given the project's file list, tool availability and config,
 * decide which metrics run, are skipped (language absent / tool missing) or
 * are disabled. No IO.
 */

import { hasPersistenceFiles } from "./model-scan.mjs";

/**
 * Drivers whose presence in package.json means the project has a store even when
 * no file sits under a store-shaped path. A name-only check misses the project
 * whose queries live in `src/anything.ts` — and that is exactly the project that
 * needs the model and index-coverage levels.
 */
export const STORE_DEPS = [
  "mongodb", "mongoose", "prisma", "@prisma/client", "sequelize", "typeorm",
  "drizzle-orm", "knex", "pg", "pg-promise", "mysql", "mysql2", "better-sqlite3",
  "sqlite3", "@aws-sdk/client-dynamodb", "firebase", "firebase-admin",
  "@google-cloud/firestore", "redis", "ioredis", "cassandra-driver", "neo4j-driver",
];

/** Does the project depend on a store driver? `deps` is package.json's merged deps. */
export function hasStoreDependency(deps) {
  if (!deps || typeof deps !== "object") return false;
  return STORE_DEPS.some((d) => d in deps);
}

/** Languages the gate's metrics understand. */
export const LANGUAGES = {
  javascript: { name: "JavaScript", exts: [".js", ".jsx", ".mjs", ".cjs"] },
  typescript: { name: "TypeScript", exts: [".ts", ".tsx", ".mts", ".cts"] },
  python: { name: "Python", exts: [".py"] },
};

/**
 * Detect which languages are present in a file list.
 * Returns a Set of language keys ("javascript", "typescript", "python", …).
 */
export function detectLanguages(filePaths) {
  const present = new Set();
  for (const p of filePaths) {
    for (const [key, lang] of Object.entries(LANGUAGES)) {
      if (lang.exts.some((ext) => p.endsWith(ext))) present.add(key);
    }
  }
  return present;
}

/**
 * A metric the gate can run. One object rather than eight positional arguments:
 * the call sites differ only in which of these they name.
 */
function metric(spec) {
  const { key, level, tool, enabled, threshold, thresholdLabel, toolAvailable, toolName } = spec;
  return {
    key,
    level,
    tool,
    enabled,
    threshold,
    thresholdLabel,
    toolAvailable,
    toolName,
    // eslint/madge/depcruise report VIOLATION COUNTS: any violation fails.
    // jscpd reports a measured percentage: value > threshold fails.
    compare: tool === "jscpd" ? "value" : "violations",
    // Why a metric is off, in the report's own words — a disabled metric that
    // cannot say why reads as a pass.
    disableReason: spec.disableReason,
    args: spec.args || {},
  };
}

/** The five eslint function-level metrics, all reading one config block. */
function functionMetrics(f, tools) {
  const eslint = ({ key, threshold, thresholdLabel, enabled }) =>
    metric({ key, level: "function", tool: "eslint", enabled, threshold, thresholdLabel, toolAvailable: tools.eslint, toolName: "eslint" });
  return [
    eslint({ key: "complexity", threshold: f.complexity.max, thresholdLabel: "max cyclomatic complexity", enabled: f.enabled && f.complexity.enabled }),
    metric({
      key: "cognitiveComplexity",
      level: "function",
      tool: "eslint-sonarjs",
      enabled: f.enabled && f.cognitiveComplexity.enabled,
      threshold: f.cognitiveComplexity.max,
      thresholdLabel: "max cognitive complexity",
      toolAvailable: tools.eslintSonarjs,
      toolName: "eslint-plugin-sonarjs",
    }),
    eslint({ key: "maxLinesPerFunction", threshold: f.maxLinesPerFunction.max, thresholdLabel: "max lines per function", enabled: f.enabled && f.maxLinesPerFunction.enabled }),
    eslint({ key: "maxDepth", threshold: f.maxDepth.max, thresholdLabel: "max nesting depth", enabled: f.enabled && f.maxDepth.enabled }),
    eslint({ key: "maxParams", threshold: f.maxParams.max, thresholdLabel: "max parameters", enabled: f.enabled && f.maxParams.enabled }),
  ];
}

/** Duplication is measured, not counted: value > threshold fails. */
function duplicationPlan(m, tools) {
  return metric({
    key: "duplication",
    level: "module",
    tool: "jscpd",
    enabled: m.enabled && m.duplication.enabled,
    threshold: m.duplication.thresholdPercent,
    thresholdLabel: `max ${m.duplication.thresholdPercent}% duplicated`,
    toolAvailable: tools.jscpd,
    toolName: "jscpd",
    args: { thresholdPercent: m.duplication.thresholdPercent, minLines: m.duplication.minLines, minTokens: m.duplication.minTokens },
  });
}

function dependencyRulesPlan(a, tools) {
  return metric({
    key: "dependencyRules",
    level: "architecture",
    tool: "dependency-cruiser",
    enabled: a.enabled,
    threshold: 0,
    thresholdLabel: "no rule violations",
    toolAvailable: tools.dependencyCruiser,
    toolName: "dependency-cruiser",
    args: { config: a.dependencyRules.config },
  });
}

/**
 * Model level (P27): built in, so it needs no tool — but it only has something
 * to say when the project has persistence to inspect.
 */
function modelPlan(md, store) {
  return metric({
    key: "modelFindings",
    level: "model",
    tool: "asf-model",
    enabled: md.enabled && store,
    disableReason: md.enabled ? "no persistence files (no .sql, migrations/, models/, entities/) and no store driver in package.json" : "disabled in config",
    threshold: 0,
    thresholdLabel: "no undeclared cascade / rebuild-by-delete",
    toolAvailable: true,
    toolName: "asf model scan (built in)",
    args: { model: md },
  });
}

/**
 * Index coverage (06k): the model level asks who owns a row, this asks what a
 * query scans. A store with perfect ownership declarations and no index still
 * saturates a CPU, so the two are separate metrics with separate findings.
 */
function indexCoveragePlan(md, store) {
  return metric({
    key: "indexCoverage",
    level: "model",
    tool: "asf-index",
    enabled: md.enabled && store,
    disableReason: md.enabled ? "no persistence files (no .sql, migrations/, models/, entities/) and no store driver in package.json" : "disabled in config",
    threshold: 0,
    thresholdLabel: "no collection read without an index",
    toolAvailable: true,
    toolName: "asf index coverage (built in)",
    args: {},
  });
}

/**
 * Plan assertions (06j M9, ADR-0012): a collection the code reads must have a
 * test that asks the database what the query costs. Static analysis cannot see a
 * field the store wrapper injects at runtime, so the plan is the only proof that
 * survives.
 */
function planAssertionPlan(md, store) {
  return metric({
    key: "planAssertion",
    level: "model",
    tool: "asf-plan",
    enabled: md.enabled && store,
    disableReason: md.enabled ? "no persistence files (no .sql, migrations/, models/, entities/) and no store driver in package.json" : "disabled in config",
    threshold: 0,
    thresholdLabel: "no collection read without a plan assertion",
    toolAvailable: true,
    toolName: "asf plan assertion (built in)",
    args: {},
  });
}

/**
 * A store metric: enabled when the project has persistence, threshold zero, and
 * a tool name that says it is built in — because it is, and a project should not
 * have to install anything to be measured.
 */
function storeMetricPlan({ key, tool, store, thresholdLabel }) {
  return metric({
    key,
    level: "model",
    tool,
    enabled: store,
    disableReason: "no persistence files (no .sql, migrations/, models/, entities/) and no store driver in package.json",
    threshold: 0,
    thresholdLabel,
    toolAvailable: true,
    toolName: `asf ${key} (built in)`,
    args: {},
  });
}

/** Which metrics this project's languages and config actually call for. */
export function planMetrics({ config, languages, tools, files = [], packageDeps = {} }) {
  if (!config.enabled) return [];
  const store = hasPersistenceFiles(files) || hasStoreDependency(packageDeps);
  const hasJs = languages.has("javascript") || languages.has("typescript");
  const plans = [];
  const f = config.function;
  const m = config.module;
  const a = config.architecture;

  if (hasJs) plans.push(...functionMetrics(f, tools));
  if (hasJs) {
    plans.push(metric({ key: "maxFileLines", level: "module", tool: "eslint", enabled: m.enabled && m.maxFileLines.enabled, threshold: m.maxFileLines.max, thresholdLabel: "max lines per file", toolAvailable: tools.eslint, toolName: "eslint" }));
    plans.push(metric({ key: "circularDependencies", level: "module", tool: "madge", enabled: m.enabled && m.circularDependencies.enabled, threshold: 0, thresholdLabel: "no circular imports", toolAvailable: tools.madge, toolName: "madge" }));
  }
  // jscpd is language-agnostic: it runs whenever there is any source at all.
  if (languages.size > 0) plans.push(duplicationPlan(m, tools));
  if (hasJs && a.dependencyRules.enabled) plans.push(dependencyRulesPlan(a, tools));
  plans.push(modelPlan(config.model, store));
  plans.push(indexCoveragePlan(config.model, store));
  plans.push(planAssertionPlan(config.model, store));
  plans.push(storeMetricPlan({ key: "storeFamily", tool: "asf-family", store, thresholdLabel: "no store with an ambiguous access model" }));
  plans.push(storeMetricPlan({ key: "accessPathShape", tool: "asf-path", store, thresholdLabel: "no access-path violation" }));
  plans.push(storeMetricPlan({ key: "queryDiscipline", tool: "asf-query", store, thresholdLabel: "no query-discipline violation" }));
  plans.push(storeMetricPlan({ key: "entityOwnership", tool: "asf-owner", store, thresholdLabel: "no entity touched from many modules" }));
  plans.push(storeMetricPlan({ key: "structureFit", tool: "asf-structure", store, thresholdLabel: "no structure decision missing or drifted" }));
  plans.push(storeMetricPlan({ key: "migrationSafety", tool: "asf-migration", store, thresholdLabel: "no unsafe migration" }));
  return plans;
}

/**
 * Tool availability check (pure): given a map of tool → boolean, mark each
 * plan as runnable / missing-tool / language-skipped / disabled.
 */
export function resolvePlans(plans, languages) {
  const hasJs = languages.has("javascript") || languages.has("typescript");
  const anySource = languages.size > 0;
  return plans.map((p) => {
    if (!p.enabled) return { ...p, status: "disabled", reason: p.disableReason || "disabled in config" };
    if (p.tool === "eslint" || p.tool === "eslint-sonarjs" || p.tool === "madge") {
      if (!hasJs) return { ...p, status: "skip-lang", reason: "no JS/TS sources" };
    }
    if (p.tool === "jscpd" && !anySource) {
      return { ...p, status: "skip-lang", reason: "no source files" };
    }
    if (!p.toolAvailable) return { ...p, status: "skip-tool", reason: `tool not installed: ${p.toolName}` };
    return { ...p, status: "run" };
  });
}
