/**
 * How many flows this machine can hold.
 *
 * ADR-0015: fan-out is capped by a measured machine capacity, not by the core count.
 * ADR-0008 says the fan-out decision is measured and the measured default is serial;
 * what that estimate could not see was the machine.
 *
 * `parallel-estimate.mjs` decides whether work is worth parallelising, and it reasons
 * about minutes and files. It cannot see the machine, so on a box with 1.2 GB free it
 * happily recommends three concurrent packages — and three flows cost about 2.1 GB.
 *
 * Measured on the development box, with `scripts/measure-flow.mjs`:
 *
 *   full suite, serial      286.6 s   838.5 MB peak
 *   full suite, ASF_JOBS=2  223.7 s  1136.8 MB peak   → 1.28x
 *   full suite, ASF_JOBS=4  269.4 s   927.0 MB peak   → 0.94x, SLOWER than serial
 *
 * So the ceiling is not `nproc`. It is memory, and past it more jobs make the machine
 * slower while looking busier. This module answers the resource question so the
 * parallel decision can refuse for a reason someone can act on.
 *
 * The decision function is pure and takes its readings as arguments; only
 * `machineCapacity` touches /proc. That is what makes it testable on a machine whose
 * free memory is whatever it happens to be.
 */
import fs from "node:fs";

/**
 * What one flow costs, in MB.
 *
 * A flow is one `pi` process plus the suites it runs. Measured: `pi` has a 196 MB
 * startup floor and sits at 300–600 MB while working; a suite peaks at 270–840 MB.
 * 700 MB is the realistic middle, and it is deliberately not the minimum — an
 * admission controller that plans for the best case is an admission controller that
 * OOMs.
 */
export const DEFAULT_PER_FLOW_MB = 700;

/** Never plan more than this many flows, whatever the arithmetic says. */
export const DEFAULT_MAX_FLOWS = 4;

/**
 * CPU pressure above which a second flow is not worth starting.
 *
 * `cpu.pressure some avg60` is the share of the last minute in which something waited
 * on a CPU. The development box idles at 41%, which is why two flows is its ceiling
 * and four is slower than one.
 */
const CPU_PRESSURE_BUSY = 50;
const CPU_PRESSURE_WARM = 25;

/** `MemAvailable` in bytes, or 0 when /proc will not say. */
export function memAvailableBytes() {
  try {
    const text = fs.readFileSync("/proc/meminfo", "utf-8");
    const m = text.match(/^MemAvailable:\s+(\d+) kB/m);
    return m ? Number(m[1]) * 1024 : 0;
  } catch {
    return 0;
  }
}

/**
 * Pressure stall information for `cpu`, `memory` or `io`.
 *
 * `cpu` reports only `some`; `memory` and `io` report `some` and `full`. A missing
 * file or a kernel without PSI returns nulls rather than throwing — the caller decides
 * what to do about an unmeasurable machine, and it should not be a crash.
 */
export function pressureOf(kind) {
  const empty = { some10: null, some60: null, some300: null, full60: null };
  try {
    const text = fs.readFileSync(`/proc/pressure/${kind}`, "utf-8");
    const pick = (line, field) => {
      const m = line.match(new RegExp(`${field}=([\\d.]+)`));
      return m ? Number(m[1]) : null;
    };
    const some = text.split("\n").find((l) => l.startsWith("some")) || "";
    const full = text.split("\n").find((l) => l.startsWith("full")) || "";
    return {
      some10: pick(some, "avg10"),
      some60: pick(some, "avg60"),
      some300: pick(some, "avg300"),
      full60: full ? pick(full, "avg60") : null,
    };
  } catch {
    return empty;
  }
}

/**
 * The number of flows that fit, with the reasons.
 *
 * Pure: every reading is an argument. `flows` is never 0 — one flow is the serial case
 * and always allowed, even on a machine that is already full. The question this answers
 * is "how many *concurrent* flows", not "may anything run".
 */
export function flowsThatFit({
  memAvailableMb = null,
  perFlowMb = DEFAULT_PER_FLOW_MB,
  cpuPressureSome60 = null,
  maxFlows = DEFAULT_MAX_FLOWS,
} = {}) {
  const reasons = [];

  if (memAvailableMb === null || !Number.isFinite(memAvailableMb)) {
    return {
      flows: 1,
      reasons: ["could not read MemAvailable — assuming one flow rather than guessing at more"],
      measured: { memAvailableMb: null, perFlowMb, cpuPressureSome60 },
    };
  }

  const byMemory = Math.floor(memAvailableMb / perFlowMb);
  let flows = byMemory;

  if (byMemory < 1) {
    reasons.push(
      `${Math.round(memAvailableMb)} MB available and a flow costs ${perFlowMb} MB — one flow, and it is tight`,
    );
    flows = 1;
  } else {
    reasons.push(`${Math.round(memAvailableMb)} MB available / ${perFlowMb} MB per flow = ${byMemory} flow(s)`);
  }

  if (cpuPressureSome60 !== null && cpuPressureSome60 >= CPU_PRESSURE_BUSY) {
    if (flows > 1) reasons.push(`cpu.pressure some avg60 is ${cpuPressureSome60}% — the machine is already busy, so one flow`);
    flows = 1;
  } else if (cpuPressureSome60 !== null && cpuPressureSome60 >= CPU_PRESSURE_WARM) {
    if (flows > 2) reasons.push(`cpu.pressure some avg60 is ${cpuPressureSome60}% — warm, so at most two flows`);
    flows = Math.min(flows, 2);
  }

  if (flows > maxFlows) {
    reasons.push(`capped at ${maxFlows} flow(s) by configuration`);
    flows = maxFlows;
  }

  return {
    flows: Math.max(1, flows),
    reasons,
    measured: { memAvailableMb: Math.round(memAvailableMb), perFlowMb, cpuPressureSome60 },
  };
}

/** The same decision, read from this machine. */
export function machineCapacity({ perFlowMb = DEFAULT_PER_FLOW_MB, maxFlows = DEFAULT_MAX_FLOWS } = {}) {
  const memAvailableMb = memAvailableBytes() / (1024 * 1024);
  const cpu = pressureOf("cpu");
  return flowsThatFit({ memAvailableMb, perFlowMb, cpuPressureSome60: cpu.some60, maxFlows });
}
