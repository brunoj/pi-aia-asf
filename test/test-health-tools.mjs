/**
 * The health gate must MEASURE, not skip.
 *
 * The failure this pins: detectTools() looked only in the *project's*
 * node_modules, so a project without eslint/jscpd/madge got eight
 * "tool not installed" skips and the gate reported nothing while looking
 * healthy. The tools are now ASF's own dependencies and resolve ASF-first.
 */

import { test } from "node:test";
import assert from "node:assert";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;

const { resolveTools, missingTools, ASF_ROOT } = await import("../lib/code-health/tools.mjs");
const { detectTools, runEslint, runJscpd, runMadge, listSourceFiles, jscpdFileBudget } = await import("../lib/code-health/run.mjs");

function fixture(files) {
  const dir = mkdtempSync(join(tmpdir(), "asf-health-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, content, "utf-8");
  }
  return dir;
}

test("the health tools are declared as ASF's own dependencies", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf-8"));
  const deps = { ...pkg.dependencies, ...pkg.optionalDependencies };
  for (const name of ["eslint", "eslint-plugin-sonarjs", "@typescript-eslint/parser", "jscpd", "madge"]) {
    assert.ok(deps[name], `${name} must be a dependency: the gate cannot measure without it`);
  }
});

test("ASF ships its own toolchain (resolved from ASF, not the project)", () => {
  const dir = fixture({ "src/a.mjs": "export const a = 1;\n" }); // a project with NO node_modules
  try {
    const tools = resolveTools(dir);
    assert.equal(tools.eslint, true, "eslint must be found without the project installing it");
    assert.equal(tools.eslintSonarjs, true, "the sonarjs plugin must be found too");
    assert.equal(tools.jscpd, true);
    assert.equal(tools.madge, true);
    assert.equal(tools.typescriptParser, true);
    assert.deepEqual(missingTools(tools), []);
    assert.equal(tools.sources.eslint, "asf", `eslint should resolve from ASF, got ${tools.sources.eslint}`);
    assert.ok(tools.bins.eslint && tools.bins.eslint.startsWith(ASF_ROOT), "the eslint binary must be ASF's own, never npx");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tools resolve from a HOISTED node_modules (the layout pi actually installs)", () => {
  // pi installs packages into a shared node_modules, so pi-aia-asf has no
  // node_modules of its own: <prefix>/node_modules/pi-aia-asf and
  // <prefix>/node_modules/eslint are siblings. A literal <asf>/node_modules
  // lookup finds nothing here and silently falls back to a system eslint.
  const prefix = mkdtempSync(join(tmpdir(), "asf-hoist-"));
  const asfPkg = join(prefix, "node_modules", "pi-aia-asf");
  mkdirSync(asfPkg, { recursive: true });
  writeFileSync(join(asfPkg, "package.json"), JSON.stringify({ name: "pi-aia-asf", version: "0.0.0" }));
  const fake = (name, binName) => {
    const dir = join(prefix, "node_modules", name);
    mkdirSync(dir, { recursive: true });
    const bin = join(dir, "cli.js");
    writeFileSync(bin, "#!/usr/bin/env node\n", { mode: 0o755 });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "0.0.0", bin: binName ? { [binName]: "./cli.js" } : undefined }));
  };
  fake("eslint", "eslint");
  fake("eslint-plugin-sonarjs");
  fake("@typescript-eslint/parser");
  fake("jscpd", "jscpd");   // jscpd declares no `main`, so it cannot be found by require.resolve
  fake("madge", "madge");
  try {
    const tools = resolveTools(join(prefix, "some-project"), { asfRoot: asfPkg });
    assert.deepEqual(missingTools(tools), [], "every tool must resolve from the hoisted node_modules");
    assert.equal(tools.sources.eslint, "asf", "the ASF copy must win over PATH");
    // The five co-packaged tools; dependency-cruiser stays optional (madge
    // already covers the circular-dependency metric).
    for (const key of ["eslint", "jscpd", "madge"]) {
      const bin = tools.bins[key];
      assert.ok(bin && bin.startsWith(prefix), `${key} must resolve inside the install prefix, got ${bin}`);
    }
  } finally {
    rmSync(prefix, { recursive: true, force: true });
  }
});

test("detectTools reports availability for a project that has no tools of its own", () => {
  const dir = fixture({ "src/a.mjs": "export const a = 1;\n" });
  try {
    const t = detectTools(dir);
    assert.equal(t.eslint, true);
    assert.equal(t.jscpd, true);
    assert.equal(t.madge, true);
    assert.deepEqual(t.missing, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("every metric MEASURES on a fixture instead of skipping", async () => {
  // A function with real branching + too many params, a duplicated block, and a
  // circular import pair.
  const dir = fixture({
    "src/complex.mjs": [
      "export function branchy(a, b, c, d, e, f) {",
      "  if (a) { if (b) { if (c) { return 1; } } }",
      "  for (const x of [1, 2]) { if (x) { while (d) { d--; } } }",
      "  switch (e) { case 1: return 2; case 2: return 3; default: break; }",
      "  return f ? 4 : 5;",
      "}",
      "",
    ].join("\n"),
    "src/dup-a.mjs": "export function one() {\n  const a = 1;\n  const b = 2;\n  const c = a + b;\n  const d = c * 2;\n  const e = d - 1;\n  const f = e / 2;\n  const g = f + 3;\n  return g;\n}\n",
    "src/dup-b.mjs": "export function two() {\n  const a = 1;\n  const b = 2;\n  const c = a + b;\n  const d = c * 2;\n  const e = d - 1;\n  const f = e / 2;\n  const g = f + 3;\n  return g;\n}\n",
    "src/cyc-a.mjs": 'import { b } from "./cyc-b.mjs";\nexport const a = () => b;\n',
    "src/cyc-b.mjs": 'import { a } from "./cyc-a.mjs";\nexport const b = () => a;\n',
  });
  try {
    const plans = [
      { key: "complexity", tool: "eslint", status: "run", threshold: 3 },
      { key: "cognitiveComplexity", tool: "eslint-sonarjs", status: "run", threshold: 3 },
      { key: "maxParams", tool: "eslint", status: "run", threshold: 3 },
    ];
    const eslint = await runEslint(plans, dir);
    assert.ok(!eslint.__error, `eslint must run, got ${eslint.__error}`);
    for (const key of ["complexity", "cognitiveComplexity", "maxParams"]) {
      assert.equal(typeof eslint[key]?.value, "number", `${key} must be measured, got ${JSON.stringify(eslint[key])}`);
      assert.ok(!eslint[key].unavailable, `${key} must not be reported unavailable`);
      assert.ok(eslint[key].value > 0, `${key} must find the violation in the fixture, got ${eslint[key].value}`);
    }

    const jscpd = await runJscpd({ args: { thresholdPercent: 5, minLines: 5, minTokens: 30 } }, dir);
    assert.ok(typeof jscpd.value === "number", `jscpd must measure, got ${JSON.stringify(jscpd)}`);
    assert.ok(jscpd.value > 0, `jscpd must see the duplicated block, got ${jscpd.value}`);

    const madge = await runMadge({}, dir);
    assert.ok(typeof madge.value === "number", `madge must measure, got ${JSON.stringify(madge)}`);
    assert.ok(madge.value >= 1, `madge must see the circular pair, got ${madge.value}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("jscpd writes its report OUTSIDE the measured repo (a gate must not dirty the tree it measures)", async () => {
  const dir = fixture({ "src/a.mjs": "export const a = 1;\n" });
  try {
    let outDir = null;
    const fakeExec = async (bin, args) => {
      const i = args.indexOf("--output");
      outDir = args[i + 1];
      // jscpd is stubbed: it reports what it was asked to write (and, like
      // jscpd, creates the directory itself).
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, "jscpd-report.json"), JSON.stringify({ statistics: { total: { percentage: 1.5 } } }));
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    const r = await runJscpd({ args: { thresholdPercent: 5, minLines: 5, minTokens: 30 } }, dir, { execFn: fakeExec });
    assert.equal(r.value, 1.5, `jscpd must read its report, got ${JSON.stringify(r)}`);
    assert.ok(outDir, "jscpd must be given an --output directory");
    assert.ok(!outDir.startsWith(dir + sep) && outDir !== dir, `the report must not be written inside the project: ${outDir}`);
    // and the temp dir it created is cleaned up
    assert.ok(!existsSync(outDir), `the temp report dir must be removed afterwards: ${outDir}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("jscpd that measured nothing is not a 0% duplication", async () => {
  // Found by running the suite with TMPDIR pointing at a dot-directory. jscpd matches
  // its ignore patterns against the ABSOLUTE path, so the dotfile rule also pruned every
  // file when the project itself lived under a dot-directory: a checkout in ~/.cache
  // reported 0% duplication, which reads as perfect code. The rules are now anchored to
  // the root, and this is the belt — `sources: 0` over a corpus that HAS something
  // analyzable is examined-nothing, never a pass.
  const big = Array.from({ length: 12 }, (_, i) => `export const v${i} = ${i};`).join("\n") + "\n";
  const dir = fixture({ "src/a.mjs": big });
  try {
    const stub = (report) => async (bin, args) => {
      const i = args.indexOf("--output");
      mkdirSync(args[i + 1], { recursive: true });
      writeFileSync(join(args[i + 1], "jscpd-report.json"), JSON.stringify(report));
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    const empty = await runJscpd(
      { args: { thresholdPercent: 5, minLines: 5, minTokens: 30 } },
      dir,
      { execFn: stub({ statistics: { total: { percentage: 0, sources: 0 } } }) },
    );
    assert.ok(empty.error, `a report with 0 sources over an analyzable corpus must be an error, got ${JSON.stringify(empty)}`);
    assert.ok(/analyzed 0 files/.test(empty.error), `the error must say it measured nothing: ${empty.error}`);
    assert.ok(/dot-directory/.test(empty.error), `the error must name the cause: ${empty.error}`);

    // NON-TRIGGER: a corpus of one-liners is a legitimate 0 — a file shorter than
    // min-lines is not analyzable, and there is nothing to duplicate.
    const tiny = fixture({ "src/a.mjs": "export const a = 1;\n" });
    try {
      const none = await runJscpd(
        { args: { thresholdPercent: 5, minLines: 5, minTokens: 30 } },
        tiny,
        { execFn: stub({ statistics: { total: { percentage: 0, sources: 0 } } }) },
      );
      assert.equal(none.value, 0, `a corpus of one-liners is a real 0, not an error: ${JSON.stringify(none)}`);
      assert.ok(!none.error);
    } finally {
      rmSync(tiny, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("jscpd measures a project that lives under a dot-directory", async () => {
  // The defect this pins: jscpd matches its ignore patterns against the ABSOLUTE path,
  // so the dotfile rule pruned every file of a project checked out under `~/.cache`
  // (or `dist/`, or `node_modules/`) and reported 0% duplication — a gate that measured
  // nothing and called it a pass. The rules now describe the project's CONTENTS.
  const outer = mkdtempSync(join(tmpdir(), "asf-health-dot-"));
  const dir = join(outer, ".cache", "proj");
  const body = "export function one() {\n  const a = 1;\n  const b = 2;\n  const c = a + b;\n  const d = c * 2;\n  const e = d - 1;\n  const f = e / 2;\n  const g = f + 3;\n  return g;\n}\n";
  try {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "a.mjs"), body);
    writeFileSync(join(dir, "src", "b.mjs"), body);
    const r = await runJscpd({ args: { thresholdPercent: 5, minLines: 5, minTokens: 30 } }, dir);
    assert.ok(!r.error, `a project under a dot-directory must be measurable, got ${JSON.stringify(r)}`);
    assert.ok(r.value > 0, `jscpd must see the duplicated block, got ${JSON.stringify(r)}`);
  } finally {
    rmSync(outer, { recursive: true, force: true });
  }
});

test("jscpd memory: the corpus is bounded, not the engine", async () => {
  // jscpd v5 IS the Rust engine — measured here: 185 files → 52 MB, 1,370 → 390 MB,
  // linear at ~285 KB/file. A 23,787-file project needs ~6.8 GB, and jscpd has been
  // OOM-killed on this machine at 3–4 GB RSS. The memory is the corpus, so the
  // budget is what protects the machine.
  assert.ok(jscpdFileBudget(8 * 1024 ** 3) > jscpdFileBudget(2 * 1024 ** 3), "a bigger machine must get a bigger budget");
  assert.ok(jscpdFileBudget(1) >= 500, "the budget must never collapse to zero");
  assert.equal(jscpdFileBudget(0), 5000, "an unreadable memory figure must fall back, not to zero");

  const dir = fixture({});
  try {
    for (let i = 0; i < 30; i++) writeFileSync(join(dir, `f${i}.mjs`), "export const x = 1;\n");
    const refused = await runJscpd({ args: { thresholdPercent: 5, minLines: 5, minTokens: 30 } }, dir, { fileBudget: 10 });
    assert.ok(typeof refused.error === "string", `a corpus over the budget must be refused, got ${JSON.stringify(refused)}`);
    assert.match(refused.error, /not measured/, "the refusal must say it was not measured");
    assert.match(refused.error, /30 source files/, "the refusal must name the file count");
    assert.match(refused.error, /budget is 10/, "the refusal must name the budget");
    assert.equal(refused.value, undefined, "a refused run must not report a value");

    const ran = await runJscpd({ args: { thresholdPercent: 5, minLines: 5, minTokens: 30 } }, dir, {
      fileBudget: 100,
      execFn: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false }),
    });
    assert.ok(!/not measured/.test(ran.error || ""), `under the budget it must run, got ${JSON.stringify(ran)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("eslint is spawned by absolute path — never npx (which installs a different version)", async () => {
  const dir = fixture({ "src/a.mjs": "export function f(a,b,c,d) { if (a) { return 1; } return 2; }\n" });
  try {
    let cmd = null;
    let args = null;
    const fakeExec = async (c, a) => {
      cmd = c;
      args = a;
      return { code: 0, stdout: "[]", stderr: "", timedOut: false };
    };
    await runEslint([{ key: "complexity", tool: "eslint", status: "run", threshold: 3 }], dir, { execFn: fakeExec });
    assert.ok(cmd, "eslint must be spawned");
    assert.notEqual(cmd, "npx", "the gate must not go through npx");
    assert.ok(cmd.startsWith("/"), `eslint must be an absolute path, got ${cmd}`);
    assert.ok(/eslint(\/bin\/eslint\.js)?$/.test(cmd), `the binary must be eslint, got ${cmd}`);
    assert.ok(args.includes("--no-config-lookup"), "the project's own eslint config must not change what the gate measures");
    assert.ok(args.includes("--config"), "the gate must supply its own config");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the whole gate MEASURES on a project with no tools installed (no skip-tool rows)", async () => {
  const dir = fixture({
    "src/complex.mjs": [
      "export function branchy(a, b, c, d, e, f) {",
      "  if (a) { if (b) { if (c) { return 1; } } }",
      "  for (const x of [1, 2]) { if (x) { while (d) { d--; } } }",
      "  switch (e) { case 1: return 2; case 2: return 3; default: break; }",
      "  return f ? 4 : 5;",
      "}",
      "",
    ].join("\n"),
    "src/cyc-a.mjs": 'import { b } from "./cyc-b.mjs";\nexport const a = () => b;\n',
    "src/cyc-b.mjs": 'import { a } from "./cyc-a.mjs";\nexport const b = () => a;\n',
  });
  try {
    const { runHealth } = await import("../lib/code-health/index.mjs");
    const res = await runHealth(dir, []);
    const skipped = (res.rows || []).filter((r) => r.status === "skip-tool");
    assert.deepEqual(skipped.map((r) => r.metric), [], "no metric may be skipped for a missing tool: they ship with ASF");
    // A measured row carries a number; a skipped one carries "—".
    const measured = (res.rows || []).filter((r) => /^\d+(\.\d+)?$/.test(String(r.value ?? "")));
    assert.ok(measured.length >= 4, `at least four metrics must produce a number, got ${JSON.stringify((res.rows || []).map((r) => [r.key, r.value, r.status]))}`);
    assert.equal(res.healthy, false, "the fixture has real violations, so the gate must fail rather than pass silently");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("vendored and generated trees are not measured as project source", () => {
  const dir = fixture({
    "src/real.mjs": "export const real = 1;\n",
    ".local/lib/python/site-packages/pkg/mod.py": "print('vendor')\n",
    ".venv/lib/python3.14/site-packages/x.py": "print('vendor')\n",
    "node_modules/dep/index.js": "module.exports = 1;\n",
    "vendor/lib.go": "package main\n",
    "third_party/x.rb": "puts 1\n",
    "dist/out.mjs": "export const built = 1;\n",
  });
  try {
    const files = listSourceFiles(dir, null);
    assert.ok(files.includes("src/real.mjs"), `the real source must be listed, got ${JSON.stringify(files)}`);
    for (const bad of files.filter((f) => /site-packages|node_modules|vendor|third_party|\.venv|dist\//.test(f))) {
      assert.fail(`vendored/generated file was scanned as project source: ${bad}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * A PATH binary is only this tool when it is the declared major version.
 *
 * The failure this pins: a fresh worktree has no node_modules, so resolution fell
 * through to the system eslint 6.4.0. The gate ran it with the flat-config flags
 * eslint 9 introduced, got `Invalid option '--config-lookup'`, and reported
 * code-health failures that were not code defects — the metric silently stopped
 * meaning what it says.
 *
 * Deterministic: the PATH is a scratch directory holding a fake binary that prints
 * a version, so the test does not depend on what this machine has installed.
 */
test("a PATH binary of the wrong major version is rejected, not used", () => {
  const dir = fixture({ "src/a.mjs": "export const a = 1;\n" });
  const fakePath = mkdtempSync(join(tmpdir(), "asf-fakepath-"));
  const fakeEslint = join(fakePath, "eslint");
  writeFileSync(fakeEslint, "#!/bin/sh\necho v6.4.0\n", { mode: 0o755 });
  const savedPath = process.env.PATH;
  try {
    process.env.PATH = fakePath;
    // asfRoot points at an empty dir so ASF's own node_modules cannot win.
    const emptyAsf = mkdtempSync(join(tmpdir(), "asf-emptyasf-"));
    const tools = resolveTools(dir, { asfRoot: emptyAsf });
    assert.equal(tools.bins.eslint, null, "eslint 6 must not be accepted as the declared eslint 9");
    assert.equal(tools.eslint, false);
    assert.match(tools.rejected.eslint, /6\.4\.0/, "the rejection must name the version it found");
    assert.match(tools.rejected.eslint, /\^9/, "the rejection must name the version it wanted");
    rmSync(emptyAsf, { recursive: true, force: true });
  } finally {
    process.env.PATH = savedPath;
    rmSync(fakePath, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a PATH binary of the declared major version is accepted (the non-trigger)", () => {
  const dir = fixture({ "src/a.mjs": "export const a = 1;\n" });
  const fakePath = mkdtempSync(join(tmpdir(), "asf-fakepath-"));
  writeFileSync(join(fakePath, "eslint"), "#!/bin/sh\necho v9.39.5\n", { mode: 0o755 });
  const savedPath = process.env.PATH;
  try {
    process.env.PATH = fakePath;
    const emptyAsf = mkdtempSync(join(tmpdir(), "asf-emptyasf-"));
    const tools = resolveTools(dir, { asfRoot: emptyAsf });
    assert.equal(tools.bins.eslint, join(fakePath, "eslint"), "a matching PATH binary must still be usable");
    assert.equal(tools.sources.eslint, "path");
    assert.equal(tools.rejected.eslint, undefined, "an accepted binary is not a rejection");
    rmSync(emptyAsf, { recursive: true, force: true });
  } finally {
    process.env.PATH = savedPath;
    rmSync(fakePath, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a binary that will not report a version is rejected too", () => {
  // `--version` failing is not evidence of the right version. Silence is not a match.
  const dir = fixture({ "src/a.mjs": "export const a = 1;\n" });
  const fakePath = mkdtempSync(join(tmpdir(), "asf-fakepath-"));
  writeFileSync(join(fakePath, "eslint"), "#!/bin/sh\nexit 3\n", { mode: 0o755 });
  const savedPath = process.env.PATH;
  try {
    process.env.PATH = fakePath;
    const emptyAsf = mkdtempSync(join(tmpdir(), "asf-emptyasf-"));
    const tools = resolveTools(dir, { asfRoot: emptyAsf });
    assert.equal(tools.bins.eslint, null);
    assert.match(tools.rejected.eslint, /unknown version/);
    rmSync(emptyAsf, { recursive: true, force: true });
  } finally {
    process.env.PATH = savedPath;
    rmSync(fakePath, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * This suite reports its own failure (process.exit / node:test) rather than returning a
 * verdict, so the runner does not read one. The marker is checked: the harness
 * warns if it is claimed without a failure channel in the file.
 */
export const selfReports = true;
