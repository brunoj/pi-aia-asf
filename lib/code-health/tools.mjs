/**
 * Code Health Gate — tool resolution.
 *
 * The gate measures nothing without its tools, and a project that happens not to
 * ship eslint/jscpd/madge is not a project without complexity problems. So the
 * tools are ASF's OWN dependencies (package.json) and are resolved from ASF
 * first: the same metric means the same thing in every repo, and a fresh clone
 * with an empty node_modules still gets a real measurement instead of eight
 * "tool not installed" skips.
 *
 * Resolution order, per tool:
 *   1. ASF's own node_modules  — deterministic, ships with the package
 *   2. the project's node_modules — a project may pin its own version
 *   3. PATH — a global install, but ONLY the declared major version
 *
 * Step 3 used to accept whatever it found. On a fresh worktree with no
 * node_modules, that was the system eslint 6.4.0: the gate ran it with the flat
 * config flags eslint 9 introduced, got `Invalid option '--config-lookup'`, and
 * reported code-health failures that were not code defects. A tool of a different
 * major version is not the same tool, so the metric would not mean the same thing.
 */

import { existsSync, statSync, readFileSync } from "node:fs";
import { join, dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";

/** ASF's package root (this file is <root>/lib/code-health/tools.mjs). */
export const ASF_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const TOOLS = {
  eslint: { bin: "eslint", pkg: "eslint" },
  sonarjs: { pkg: "eslint-plugin-sonarjs" },
  tsParser: { pkg: "@typescript-eslint/parser" },
  jscpd: { bin: "jscpd", pkg: "jscpd" },
  madge: { bin: "madge", pkg: "madge" },
  depcruise: { bin: "depcruise", pkg: "dependency-cruiser" },
};

function isExecutable(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * Locate an installed package's root directory, the way node itself would.
 *
 * A literal `<base>/node_modules/<name>` check is wrong for the layout pi
 * actually installs: npm HOISTS pi-aia-asf's dependencies into a shared
 * node_modules one level up, so the package dir has no node_modules of its own
 * and every tool looked missing — which silently fell through to a system eslint
 * (v8, no flat config) and to eight skips again. require.resolve walks up the
 * real module paths, so it finds the hoisted copy.
 */
function readPkgMeta(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, "package.json"), "utf-8"));
  } catch {
    return {};
  }
}

/** Walk the real node_modules chain upward — exactly node's own resolution. */
function walkNodeModules(base, name) {
  let dir = base;
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return { dir: candidate, meta: readPkgMeta(candidate) };
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

/**
 * Is `dir` inside a node_modules directory that belongs to `base`?
 *
 * `createRequire(base).resolve(name)` walks up the whole filesystem, so on a
 * checkout with no node_modules it happily returns the system eslint from
 * `/usr/share/nodejs` — a package the project never installed and cannot pin.
 * "The project's node_modules" has to mean inside it.
 */
function insideNodeModulesOf(dir, base) {
  let probe = base;
  for (let i = 0; i < 8; i++) {
    const nm = join(probe, "node_modules");
    if (dir === nm || dir.startsWith(nm + sep)) return true;
    const up = dirname(probe);
    if (up === probe) break;
    probe = up;
  }
  return false;
}

/** Last resort for packages that DO declare a main entry. */
function viaRequire(base, name) {
  let dir;
  try {
    dir = dirname(createRequire(join(base, "package.json")).resolve(name));
  } catch {
    return null; // packages with no `main` (jscpd) cannot be resolved by name
  }
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, "package.json"))) {
      const meta = readPkgMeta(dir);
      if (meta.name === name) return insideNodeModulesOf(dir, base) ? { dir, meta } : null;
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

function findPkgDir(base, name) {
  return walkNodeModules(base, name) ?? viaRequire(base, name);
}

/** The executable a package declares in its own `bin` field. */
function binFromPkg(found, binName) {
  if (!found) return null;
  const bin = found.meta?.bin;
  const rel = typeof bin === "string" ? bin : bin?.[binName];
  if (!rel) return null;
  const p = join(found.dir, rel);
  return isExecutable(p) ? p : null;
}

function findOnPath(name) {
  for (const dir of String(process.env.PATH || "").split(":")) {
    if (!dir) continue;
    const p = join(dir, name);
    if (isExecutable(p)) return p;
  }
  return null;
}

/**
 * The version ASF declares for a tool — the version the metric was written for.
 *
 * A metric is a claim about a tool's output, so a different major version is a
 * different metric. `^9.39.5` means "the eslint 9 flat-config world"; eslint 6
 * does not have that world at all.
 */
function declaredVersion(name) {
  try {
    const pkg = JSON.parse(readFileSync(join(ASF_ROOT, "package.json"), "utf-8"));
    const range = pkg.dependencies?.[name] ?? pkg.devDependencies?.[name] ?? null;
    const m = range && String(range).match(/(\d+)/);
    return m ? { range, major: Number(m[1]) } : null;
  } catch {
    return null;
  }
}

/** What a PATH binary reports for `--version`, or null if it will not say. */
function pathVersion(bin) {
  try {
    const out = execFileSync(bin, ["--version"], {
      encoding: "utf-8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const m = String(out).match(/(\d+)\.(\d+)(?:\.(\d+))?/);
    return m ? { major: Number(m[1]), text: m[0] } : null;
  } catch {
    return null;
  }
}

/**
 * Resolve every tool. `bins` holds absolute paths to spawn (never `npx`, which
 * silently installs a different version or nothing at all).
 *
 * @param {string} projectRoot
 * @returns {{eslint:boolean, eslintSonarjs:boolean, jscpd:boolean, madge:boolean,
 *            dependencyCruiser:boolean, typescriptParser:boolean,
 *            bins:Record<string,string|null>, pkgs:Record<string,string|null>,
 *            sources:Record<string,string>}}
 */
function resolveBin(spec, bases) {
  for (const b of bases) {
    const found = binFromPkg(findPkgDir(b.dir, spec.pkg), spec.bin);
    if (found) return { bin: found, source: b.source };
  }
  const onPath = findOnPath(spec.bin);
  if (!onPath) return { bin: null, source: null };
  // A PATH binary is only this tool if it is the declared major version.
  const want = declaredVersion(spec.pkg);
  if (want) {
    const got = pathVersion(onPath);
    if (!got || got.major !== want.major) {
      return {
        bin: null,
        source: null,
        rejected: `system ${spec.bin} ${got ? got.text : "of unknown version"} is not the declared ${want.range}`,
      };
    }
  }
  return { bin: onPath, source: "path" };
}

function resolvePkg(spec, bases) {
  for (const b of bases) {
    const found = findPkgDir(b.dir, spec.pkg);
    if (found) return { dir: found.dir, source: b.source };
  }
  return { dir: null, source: null };
}

/**
 * Resolve one tool spec against the bases.
 *
 * Kept out of `resolveTools` so the loop reads as an assignment rather than a nest of
 * conditionals — the bin source wins over the package source, because a binary is what
 * the gate actually spawns.
 */
function resolveOne(spec, bases) {
  const bin = spec.bin ? resolveBin(spec, bases) : null;
  const pkg = spec.pkg ? resolvePkg(spec, bases) : null;
  return {
    bin: bin ? bin.bin : null,
    pkg: pkg ? pkg.dir : null,
    source: (bin && bin.source) || (pkg && pkg.source) || null,
    rejected: bin ? bin.rejected : undefined,
  };
}

export function resolveTools(projectRoot, { asfRoot = ASF_ROOT } = {}) {
  const bases = [
    { dir: asfRoot, source: "asf" },
    { dir: projectRoot, source: "project" },
  ];
  const bins = {};
  const pkgs = {};
  const sources = {};
  const rejected = {};

  for (const [key, spec] of Object.entries(TOOLS)) {
    const r = resolveOne(spec, bases);
    if (spec.bin) bins[key] = r.bin;
    if (spec.pkg) pkgs[key] = r.pkg;
    if (r.source) sources[key] = r.source;
    if (r.rejected) rejected[key] = r.rejected;
  }

  // eslint is usable when its binary exists; the sonarjs rules only when the
  // plugin package is there too. A missing plugin must not disable the six
  // eslint metrics that do not need it.
  const eslint = !!bins.eslint;
  return {
    eslint,
    eslintSonarjs: eslint && !!pkgs.sonarjs,
    jscpd: !!bins.jscpd,
    madge: !!bins.madge,
    dependencyCruiser: !!bins.depcruise,
    typescriptParser: !!pkgs.tsParser,
    bins,
    pkgs,
    sources,
    rejected,
  };
}

/**
 * Human-readable list of what is missing, for the "make them requirements"
 * contract: the gate names the package, not just "tool not installed".
 */
export function missingTools(tools) {
  const out = [];
  if (!tools.eslint) out.push("eslint");
  if (!tools.eslintSonarjs) out.push("eslint-plugin-sonarjs");
  if (!tools.jscpd) out.push("jscpd");
  if (!tools.madge) out.push("madge");
  if (!tools.typescriptParser) out.push("@typescript-eslint/parser");
  return out;
}
