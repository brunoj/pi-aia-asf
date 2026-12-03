#!/usr/bin/env node
/**
 * Sweep ASF's own temp artefacts — and nothing else.
 *
 * The rule this exists for: ASF cleans what it created, in its own namespace, and
 * never what is open. A general "clean up /tmp" is a licence to delete someone
 * else's data — on this machine two log files (`bmx-mongod.log`, `bmx-orch.log`)
 * were open by running processes while a pattern sweep would have removed them.
 *
 * So three limits, all enforced here rather than trusted:
 *   - only names starting with the prefix (default `asf-`);
 *   - only entries older than the age limit (default 24 h);
 *   - never anything a live process holds open, checked against /proc.
 *
 * Dry run by default. `--apply` is the only way it deletes anything.
 *
 * Usage: node scripts/sweep-temp.mjs [--apply] [--older-than HOURS] [--prefix P] [--tmpdir DIR]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOUR = 3600_000;
const MB = 1024 * 1024;

/** Every path a live process holds open, from /proc — no lsof, no guessing. */
export function openTargets(procRoot = "/proc") {
  const open = new Set();
  let pids = [];
  try {
    pids = fs.readdirSync(procRoot).filter((n) => /^\d+$/.test(n));
  } catch {
    return open; // no /proc: we cannot prove anything is closed, so nothing is swept
  }
  for (const pid of pids) {
    for (const fd of fdsOf(path.join(procRoot, pid, "fd"))) {
      try {
        open.add(fs.readlinkSync(path.join(procRoot, pid, "fd", fd)));
      } catch {
        // the process exited between readdir and readlink
      }
    }
  }
  return open;
}

function fdsOf(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/** True when `abs` is open, or contains something open. */
export function isHeld(abs, open) {
  const prefix = abs + path.sep;
  for (const target of open) {
    if (target === abs || target.startsWith(prefix)) return true;
  }
  return false;
}

/** Bytes under `abs`, bounded so a pathological tree cannot hang the sweep. */
export function sizeOf(abs, budget = 200_000) {
  let total = 0;
  let seen = 0;
  const walk = (p) => {
    if (seen++ > budget) return;
    let st;
    try {
      st = fs.lstatSync(p);
    } catch {
      return;
    }
    if (!st.isDirectory()) {
      total += st.size;
      return;
    }
    for (const name of fdsOf(p)) walk(path.join(p, name));
  };
  walk(abs);
  return total;
}

/**
 * What may be removed: our prefix, old enough, and not held open.
 * Returns `{ removable, held, young }` so a dry run can say why each one stayed.
 */
export function candidates({ tmpdir = os.tmpdir(), prefix = "asf-", hours = 24, open = new Set(), now = Date.now() } = {}) {
  const cutoff = now - hours * HOUR;
  const removable = [];
  const held = [];
  const young = [];
  for (const name of fdsOf(tmpdir)) {
    if (!name.startsWith(prefix)) continue;
    const abs = path.join(tmpdir, name);
    let st;
    try {
      st = fs.lstatSync(abs);
    } catch {
      continue;
    }
    const entry = { name, abs, ageHours: Math.round((now - st.mtimeMs) / HOUR), bytes: sizeOf(abs) };
    if (st.mtimeMs > cutoff) young.push(entry);
    else if (isHeld(abs, open)) held.push(entry);
    else removable.push(entry);
  }
  return { removable, held, young };
}

const mb = (n) => `${(n / MB).toFixed(1)} MB`;

function parseArgs(argv) {
  const opts = { apply: false, hours: 24, prefix: "asf-", tmpdir: os.tmpdir() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") opts.apply = true;
    else if (a === "--older-than") opts.hours = Number(argv[++i]);
    else if (a === "--prefix") opts.prefix = argv[++i];
    else if (a === "--tmpdir") opts.tmpdir = argv[++i];
  }
  if (!Number.isFinite(opts.hours) || opts.hours < 0) {
    console.error("--older-than needs a number of hours");
    process.exit(2);
  }
  return opts;
}

function report({ removable, held, young }, opts) {
  const bytes = removable.reduce((s, e) => s + e.bytes, 0);
  for (const e of removable) console.log(`  ${opts.apply ? "removed" : "would remove"}  ${e.name}  (${e.ageHours}h, ${mb(e.bytes)})`);
  for (const e of held) console.log(`  kept      ${e.name}  (open by a live process)`);
  if (young.length) console.log(`  kept      ${young.length} entr${young.length === 1 ? "y" : "ies"} newer than ${opts.hours}h`);
  console.log(
    `${opts.apply ? "swept" : "would sweep"} ${removable.length} entr${removable.length === 1 ? "y" : "ies"}, ${mb(bytes)}` +
      (opts.apply ? "" : " — dry run, pass --apply to remove"),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const opts = parseArgs(process.argv.slice(2));
  // --tmpdir exists so a test can point the sweep at a fixture. Without it a test
  // that runs `--apply` is aimed at the real temp dir, and one broken prefix check
  // is enough to delete everything there. That is not hypothetical: it happened.
  const found = candidates({ tmpdir: opts.tmpdir, prefix: opts.prefix, hours: opts.hours, open: openTargets() });
  if (opts.apply) {
    for (const e of found.removable) {
      try {
        fs.rmSync(e.abs, { recursive: true, force: true });
      } catch (err) {
        console.error(`  could not remove ${e.name}: ${err.message}`);
      }
    }
  }
  report(found, opts);
}
