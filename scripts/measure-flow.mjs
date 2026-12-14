#!/usr/bin/env node
/**
 * Measure what a command costs: wall time, peak summed RSS of the process tree,
 * peak process count, and samples taken.
 *
 * Usage: node scripts/measure-flow.mjs <label> -- <command...>
 *
 * The measurement lives in `lib/measure-flow.mjs` so the calibration can use it
 * without parsing this CLI's output. This file is the shell entry point.
 */
import { measureCommand } from "../lib/measure-flow.mjs";

const argv = process.argv.slice(2);
const sep = argv.indexOf("--");
const label = sep > 0 ? argv.slice(0, sep).join(" ") : "flow";
const cmd = sep > 0 ? argv.slice(sep + 1) : argv;
if (cmd.length === 0) {
  console.error("usage: node scripts/measure-flow.mjs <label> -- <command...>");
  process.exit(2);
}

const out = await measureCommand(cmd, { label });
console.log(`MEASURE ${JSON.stringify(out)}`);
process.exit(out.code === 0 ? 0 : 1);
