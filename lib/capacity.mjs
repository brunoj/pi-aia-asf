/**
 * How many flows this machine can hold — measured, never configured.
 *
 * ADR-0018: fan-out is calibrated by measuring flow 1, and every flow runs as a declared
 * spec against a backend capability model. It supersedes ADR-0016 (and ADR-0015 before
 * it), which capped fan-out by measured capacity but shipped this machine's numbers as
 * constants. ADR-0008 says the fan-out decision is measured and the measured default is
 * serial; what that estimate could not see was the machine.
 *
 * The constants are gone on purpose. `DEFAULT_PER_FLOW_MB = 700` was this box's
 * measurement wearing a formula's clothes: on a machine with more memory it is wrong
 * in the confident direction, and nothing in the code said so. ADR-0018 replaces it
 * with a calibration of one real flow, and refuses to extrapolate from a calibration
 * that describes a different machine or a different suite.
 *
 * The rule, and the reason it costs nothing:
 *
 *   flow 1 always runs alone — there is nothing to run it beside yet — and while it
 *   runs, it is measured. That measurement is the machine's answer for every
 *   subsequent decision.
 *
 * So there is no separate calibration step to forget and no extra run to pay for.
 * The first flow you were going to do anyway is the calibration.
 *
 *   flows = floor(MemAvailable * USABLE / (measuredPeakMb * MARGIN))
 *   capped by the CPU count, clamped to >= 1
 *
 * `USABLE` and `MARGIN` are the only constants, and they are safety policy rather
 * than measurements: leave most of the machine for its other tenants, and assume the
 * 100 ms sampler missed a spike. Everything else is read from the machine or from the
 * calibration record. A module with `700 MB` in it would be one machine's number
 * wearing a formula's clothes.
 *
 * No calibration means one flow, with the reason. One flow is always safe; a guess is
 * not, and a guess that is too high OOMs the machine while looking confident.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { homeStateDir } from "./home.mjs";
import { projectKey } from "./project.mjs";

/**
 * The share of available memory a fan-out may plan to consume.
 *
 * 0.6 leaves 40% for everything else on the box — a database, a container runtime,
 * another user's session. This is policy, not a measurement, and it is the same on
 * every machine: a small machine gets a small number because its memory is small,
 * not because its constant is different.
 */
export const USABLE = 0.6;

/**
 * The multiplier on the measured peak, because a 100 ms sample can miss a spike.
 *
 * Also policy. A flow that peaks at 800 MB between samples may really peak at 1 GB.
 */
export const MARGIN = 1.25;

/** What identifies a machine for calibration purposes. */
export function machineKey() {
  let totalRamMb = 0;
  try {
    const m = fs.readFileSync("/proc/meminfo", "utf-8").match(/^MemTotal:\s+(\d+) kB/m);
    totalRamMb = m ? Math.round(Number(m[1]) / 1024) : 0;
  } catch {
    totalRamMb = 0;
  }
  return { cpuCount: os.cpus().length, totalRamMb };
}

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
 * `cpu` reports a `full` line, but it is always 0.00 — CPU is not a resource where
 * every task stalls at once the way memory is. `some` is the only usable CPU signal.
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
 * A hash of the files that change what a flow costs.
 *
 * Not the whole repo: a README edit does not change how much memory the suite uses,
 * and a calibration that goes stale on every docs commit is a calibration nobody
 * keeps. The suite, the code it exercises, and the dependency tree are what matter.
 */
export function suiteHash(root) {
  const hash = crypto.createHash("sha256");
  hash.update(`node:${process.version}\n`);
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") continue;
        walk(abs);
      } else if (entry.isFile()) {
        hash.update(`file:${path.relative(root, abs)}\n`);
        try {
          hash.update(fs.readFileSync(abs));
        } catch {
          hash.update("unreadable");
        }
      }
    }
  };
  for (const dir of ["test", "lib", "scripts"]) walk(path.join(root, dir));
  for (const file of ["package.json", "package-lock.json"]) {
    try {
      hash.update(`file:${file}\n`);
      hash.update(fs.readFileSync(path.join(root, file)));
    } catch {
      hash.update(`missing:${file}\n`);
    }
  }
  return hash.digest("hex").slice(0, 16);
}

/** Where the calibration record lives — machine-local, git-ignored, per project. */
export function calibrationPath(root) {
  return path.join(homeStateDir(root, projectKey(root)), "capacity.json");
}

/** The calibration record, or null when this machine has not run a flow yet. */
export function readCalibration(root) {
  try {
    const parsed = JSON.parse(fs.readFileSync(calibrationPath(root), "utf-8"));
    if (!parsed || typeof parsed !== "object" || typeof parsed.peakRssMb !== "number") return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Record what one flow cost. Written by `scripts/calibrate.mjs`. */
export function writeCalibration(root, record) {
  const file = calibrationPath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, "utf-8");
  return file;
}

/**
 * The number of flows that fit, with the reasons.
 *
 * Pure: every reading is an argument, so the cases are fixed numbers and the test does
 * not depend on how much memory this machine happens to have free. `flows` is never 0
 * — one flow is the serial case and always allowed.
 */
/**
 * Why a calibration cannot be used here, or null when it can.
 *
 * Each of these is a refusal to extrapolate: a flow measured on a different machine, or
 * against a different suite, says nothing about this one. They are one function because
 * they are one decision — "is this measurement about this machine and this code?" — and
 * spreading them through flowsThatFit made it a wall of early returns.
 */
function staleReason(calibration, machine, suite) {
  // An unmeasured flow is not a free flow. A null or zero peak divides into an unbounded
  // flow count, which is the worst possible answer: it says "run everything at once".
  if (!Number.isFinite(calibration.peakRssMb) || calibration.peakRssMb <= 0) {
    return "the calibration recorded no peak memory — an unmeasured flow is not a free flow, so run one and measure it again";
  }
  const m = calibration.machine;
  if (machine && m && m.cpuCount !== machine.cpuCount) {
    return `the calibration is for a ${m.cpuCount}-core machine and this one has ${machine.cpuCount} — run a flow here and measure it`;
  }
  if (machine && m && m.totalRamMb !== machine.totalRamMb) {
    return `the calibration is for ${m.totalRamMb} MB of RAM and this machine has ${machine.totalRamMb} MB — run a flow here and measure it`;
  }
  if (suite && calibration.suite && calibration.suite !== suite) {
    return "the calibration predates a change to the suite or the code it exercises — run a flow and measure it again";
  }
  return null;
}

/** Apply the two caps, recording why each one bit. */
function capFlows(flows, { cpuCount, maxFlows }, reasons) {
  let capped = flows;
  if (cpuCount !== null && capped > cpuCount) {
    reasons.push(`capped at ${cpuCount} flow(s) by the CPU count`);
    capped = cpuCount;
  }
  if (maxFlows !== null && capped > maxFlows) {
    reasons.push(`capped at ${maxFlows} flow(s) by configuration`);
    capped = maxFlows;
  }
  return Math.max(1, capped);
}

/**
 * The number of flows that fit, with the reasons.
 *
 * Pure: every reading is an argument, so the cases are fixed numbers and the test does
 * not depend on how much memory this machine happens to have free. `flows` is never 0
 * — one flow is the serial case and always allowed.
 */
export function flowsThatFit({
  memAvailableMb = null,
  cpuCount = null,
  calibration = null,
  machine = null,
  suite = null,
  usable = USABLE,
  margin = MARGIN,
  maxFlows = null,
} = {}) {
  const reasons = [];
  const measured = { memAvailableMb, cpuCount, peakRssMb: calibration ? calibration.peakRssMb : null };

  if (!calibration) {
    return {
      flows: 1,
      reasons: ["uncalibrated — this machine has not run a flow yet, so run one and measure it (scripts/calibrate.mjs)"],
      measured,
    };
  }
  const stale = staleReason(calibration, machine, suite);
  if (stale) return { flows: 1, reasons: [stale], measured };


  if (memAvailableMb === null || !Number.isFinite(memAvailableMb)) {
    return { flows: 1, reasons: ["could not read MemAvailable — assuming one flow rather than guessing at more"], measured };
  }

  const perFlow = calibration.peakRssMb * margin;
  const budget = memAvailableMb * usable;
  const raw = perFlow > 0 ? budget / perFlow : 0;
  let flows = Math.floor(raw);

  reasons.push(
    `${Math.round(memAvailableMb)} MB available x ${usable} = ${Math.round(budget)} MB budget; ` +
      `a flow measured ${calibration.peakRssMb} MB x ${margin} margin = ${Math.round(perFlow)} MB`,
  );

  if (flows < 1) {
    reasons.push(`that fits ${raw.toFixed(2)} flow(s) — one flow, and it is tight`);
    flows = 1;
  }

  return { flows: capFlows(flows, { cpuCount, maxFlows }, reasons), reasons, measured };
}

/** The same decision, read from this machine and its calibration record. */
export function machineCapacity({ root, maxFlows = null } = {}) {
  const machine = machineKey();
  const calibration = root ? readCalibration(root) : null;
  return flowsThatFit({
    memAvailableMb: memAvailableBytes() / (1024 * 1024),
    cpuCount: machine.cpuCount,
    calibration,
    machine,
    suite: root ? suiteHash(root) : null,
    maxFlows,
  });
}
