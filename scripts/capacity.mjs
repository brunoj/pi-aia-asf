#!/usr/bin/env node
/**
 * Print how many flows this machine can hold. One number, for shell callers.
 *
 * ADR-0018: the number comes from a measured calibration, never from constants or the
 * core count. A stale calibration is refused rather than extrapolated — a number that
 * describes a different machine or a different suite is not an estimate, it is a guess.
 *
 * `run-parallel.sh` used to default `ASF_JOBS` to `nproc`, which on the development
 * box is 4 — and 4 jobs measured SLOWER than serial (269.4 s vs 286.6 s, against
 * 223.7 s at 2). The ceiling is memory, not cores, so the default comes from the
 * same arithmetic the parallel decision uses.
 *
 * Prints 1 when the machine has not been calibrated: one flow is always allowed, and
 * a shell caller that gets no answer should not fan out.
 */
import path from "node:path";
import { machineCapacity } from "../lib/capacity.mjs";

const rootAt = process.argv.indexOf("--root");
const root = rootAt >= 0 ? path.resolve(process.argv[rootAt + 1]) : process.cwd();

const { flows, reasons } = machineCapacity({ root });
if (process.env.ASF_CAPACITY_VERBOSE) {
  for (const r of reasons) console.error(`capacity: ${r}`);
}
console.log(flows);
