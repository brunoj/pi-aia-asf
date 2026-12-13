#!/usr/bin/env node
/**
 * Measure what a command costs: wall time, peak summed RSS of the process tree,
 * peak process count, and CPU seconds.
 *
 * Summed RSS is the number that matters for "how many flows fit": each flow is a
 * tree of processes, and the machine's limit is on the sum, not on any one of them.
 * `/usr/bin/time -v` reports the largest single child, which understates a tree by
 * however many children it had.
 *
 * Usage: node scripts/measure-flow.mjs <label> -- <command...>
 */
import { spawn } from "node:child_process";
import fs from "node:fs";

const argv = process.argv.slice(2);
const sep = argv.indexOf("--");
const label = sep > 0 ? argv.slice(0, sep).join(" ") : "flow";
const cmd = sep > 0 ? argv.slice(sep + 1) : argv;
if (cmd.length === 0) {
  console.error("usage: node scripts/measure-flow.mjs <label> -- <command...>");
  process.exit(2);
}

/** RSS in kB for one pid, or 0 when it is gone. */
function rssOf(pid) {
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, "utf8");
    const m = /VmRSS:\s+(\d+)\s+kB/.exec(status);
    return m ? Number(m[1]) : 0;
  } catch {
    return 0;
  }
}

/** Every descendant of `root`, read from /proc so it costs nothing extra. */
function tree(root) {
  const children = new Map();
  for (const name of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${name}/stat`, "utf8");
      // Field 4 is ppid; comm may contain spaces, so split after the last ')'.
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      if (!children.has(ppid)) children.set(ppid, []);
      children.get(ppid).push(Number(name));
    } catch {
      /* a process that exited between readdir and read */
    }
  }
  const out = [];
  const stack = [root];
  while (stack.length) {
    const pid = stack.pop();
    out.push(pid);
    for (const c of children.get(pid) || []) stack.push(c);
  }
  return out;
}

const started = Date.now();
const child = spawn(cmd[0], cmd.slice(1), { stdio: ["ignore", "inherit", "inherit"] });
let peakRss = 0;
let peakProcs = 0;
let samples = 0;

const timer = setInterval(() => {
  const pids = tree(child.pid);
  let sum = 0;
  for (const pid of pids) sum += rssOf(pid);
  if (sum > peakRss) peakRss = sum;
  if (pids.length > peakProcs) peakProcs = pids.length;
  samples++;
}, 100);

child.on("exit", (code, signal) => {
  clearInterval(timer);
  const wallMs = Date.now() - started;
  const out = {
    label,
    code: code === null ? -1 : code,
    signal: signal || null,
    wallSeconds: Number((wallMs / 1000).toFixed(1)),
    peakRssMb: Number((peakRss / 1024).toFixed(1)),
    peakProcs,
    samples,
  };
  console.log(`MEASURE ${JSON.stringify(out)}`);
  process.exit(code === null ? 1 : code);
});
