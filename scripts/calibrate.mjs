#!/usr/bin/env node
/**
 * Measure one flow, and record what it cost. This is the calibration.
 *
 * ADR-0018: flow 1 always runs alone and is measured, and that measurement is the
 * machine's answer for every later decision. This is the instrument that produces it —
 * and it refuses a flow it could not sample, because an unmeasured flow is not a free
 * flow.
 *
 * Usage:
 *   node scripts/calibrate.mjs [--root <dir>] -- <command...>
 *   node scripts/calibrate.mjs [--root <dir>] --show
 *
 * The first flow of any run is serial by definition — there is nothing to run it
 * beside yet — so measuring it costs nothing extra. This script is that measurement,
 * written down: peak summed RSS of the whole process tree, wall time, and the CPU
 * pressure the flow produced.
 *
 * What it does NOT do is guess. If the command fails, nothing is recorded: a failed
 * flow's memory is not a flow's memory, and a calibration from a run that died is
 * worse than no calibration because it looks like one.
 */
import path from "node:path";
import { measureCommand } from "../lib/measure-flow.mjs";
import {
  machineKey,
  suiteHash,
  readCalibration,
  writeCalibration,
  calibrationPath,
  pressureOf,
  memAvailableBytes,
} from "../lib/capacity.mjs";

const argv = process.argv.slice(2);
const rootAt = argv.indexOf("--root");
const root = rootAt >= 0 ? path.resolve(argv[rootAt + 1]) : process.cwd();
const rest = rootAt >= 0 ? [...argv.slice(0, rootAt), ...argv.slice(rootAt + 2)] : argv;

if (rest.includes("--show")) {
  const record = readCalibration(root);
  if (!record) {
    console.error(`no calibration at ${calibrationPath(root)} — run a flow and measure it`);
    process.exit(1);
  }
  console.log(JSON.stringify(record, null, 2));
  process.exit(0);
}

const sep = rest.indexOf("--");
const cmd = sep >= 0 ? rest.slice(sep + 1) : [];
if (cmd.length === 0) {
  console.error("usage: node scripts/calibrate.mjs [--root <dir>] -- <command...>");
  process.exit(2);
}

const before = pressureOf("cpu");
const result = await measureCommand(cmd, { label: "calibration" });

if (result.code !== 0) {
  console.error(`calibration refused: the flow exited ${result.code}. A failed flow's memory is not a flow's memory.`);
  process.exit(result.code === 0 ? 1 : result.code);
}

// An unmeasured flow is not a free flow. A flow that finished before it could be sampled
// has no measured cost, and recording 0 would make the probe compute an unbounded number
// of flows. Refuse rather than record a number that means nothing.
if (!Number.isFinite(result.peakRssMb) || result.peakRssMb <= 0) {
  console.error(
    `calibration refused: the flow was never sampled (${result.samples} samples in ${result.wallSeconds}s). ` +
      "An unmeasured flow is not a free flow — measure a flow that runs long enough to sample, or raise the sample rate.",
  );
  process.exit(1);
}

const after = pressureOf("cpu");
const record = {
  measuredAt: new Date().toISOString(),
  machine: machineKey(),
  suite: suiteHash(root),
  peakRssMb: result.peakRssMb,
  wallSeconds: result.wallSeconds,
  peakProcs: result.peakProcs,
  samples: result.samples,
  cpuPressureSome60Before: before.some60,
  cpuPressureSome60After: after.some60,
  memAvailableMbAfter: Math.round(memAvailableBytes() / (1024 * 1024)),
};

const file = writeCalibration(root, record);
console.log(`CALIBRATED ${JSON.stringify({ file, ...record })}`);
