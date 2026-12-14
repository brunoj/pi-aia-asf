/**
 * Measure what a command costs: wall time, peak summed RSS of the process tree,
 * peak process count, and CPU seconds.
 *
 * Summed RSS is the number that matters for "how many flows fit": each flow is a
 * tree of processes, and the machine's limit is on the sum, not on any one of them.
 * `/usr/bin/time -v` reports the largest single child, which understates a tree by
 * however many children it had.
 *
 * This is a library so the calibration can measure a flow without parsing the CLI's
 * stdout — a number that travels through a string is a number that can be misread.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";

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

/**
 * Run `cmd` and measure it.
 *
 * @param {string[]} cmd
 * @param {{label?: string, intervalMs?: number, stdio?: Array<string>}} [opts]
 * @returns {Promise<{label:string, code:number, signal:string|null, wallSeconds:number,
 *                    peakRssMb:number, peakProcs:number, samples:number}>}
 */
export function measureCommand(cmd, { label = "flow", intervalMs = 100, stdio = ["ignore", "inherit", "inherit"] } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(cmd[0], cmd.slice(1), { stdio });
    let peakRss = 0;
    let peakProcs = 0;
    let samples = 0;

    const sample = () => {
      const pids = tree(child.pid);
      let sum = 0;
      for (const pid of pids) sum += rssOf(pid);
      if (sum > peakRss) peakRss = sum;
      if (pids.length > peakProcs) peakProcs = pids.length;
      samples++;
    };

    // Sample immediately, not only on the interval. A flow that finishes in under
    // `intervalMs` used to report peakRssMb 0 with samples 0 — and a 0 MB flow makes the
    // capacity probe compute an unbounded number of flows. "Unmeasured" is not "free".
    sample();
    const timer = setInterval(sample, intervalMs);

    child.on("exit", (code, signal) => {
      clearInterval(timer);
      resolve({
        label,
        code: code === null ? -1 : code,
        signal: signal || null,
        wallSeconds: Number(((Date.now() - started) / 1000).toFixed(1)),
        // null, never 0: a flow that was never sampled has no measured cost, and 0 would
        // be read as "this flow costs nothing" by everything downstream.
        peakRssMb: samples === 0 ? null : Number((peakRss / 1024).toFixed(1)),
        peakProcs,
        samples,
      });
    });
  });
}
