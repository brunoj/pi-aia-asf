/**
 * The capacity probe, tested.
 *
 * The failure this exists for: `parallel-estimate.mjs` recommended three concurrent
 * packages on a box with 1.2 GB free, where three flows cost about 2.1 GB. The first
 * fix hardcoded this machine's numbers (`700 MB`, `max 4`, `50% pressure`) — which is
 * one machine's measurement wearing a formula's clothes. The rule now is:
 *
 *   flow 1 always runs alone, and while it runs it is measured. That measurement is
 *   the machine's answer for every subsequent decision.
 *
 * Risk derivation (06g §1):
 *   H×H  the probe recommends more flows than fit → the machine swaps, everything
 *        slows, and the slowdown is attributed to the code.
 *   H×H  a stale calibration is trusted → the number describes a machine or a suite
 *        that no longer exists, and it is wrong in the confident direction.
 *   H×H  the probe recommends zero flows → parallelism is silently disabled forever.
 *        One flow is the serial case and must always be allowed.
 *   M×M  an unreadable /proc is treated as "lots of memory" → the worst default.
 *   M×M  the instrument under-measures → every number downstream is too small.
 *
 * Deterministic (06g §2): `flowsThatFit` takes every reading as an argument, so the
 * cases are fixed numbers. The instrument section spawns a real process but asserts
 * bounds and signs, never a value — this machine's free memory is not a fixture.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { scratchDir, scratchRemove } from "../lib/scratch.mjs";
import { measureCommand } from "../lib/measure-flow.mjs";
import {
  flowsThatFit,
  machineKey,
  memAvailableBytes,
  pressureOf,
  suiteHash,
  readCalibration,
  writeCalibration,
  calibrationPath,
  machineCapacity,
  USABLE,
  MARGIN,
} from "../lib/capacity.mjs";

const REPO = path.resolve(import.meta.dirname, "..");

let pass = 0;
let fail = 0;

function chk(name, ok, detail = "") {
  if (ok) {
    pass++;
    console.log(`  PASS  ${name}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

/** A calibration record shaped like the one `scripts/calibrate.mjs` writes. */
function calibration(peakRssMb, { cpuCount = 4, totalRamMb = 7210, suite = "abc123" } = {}) {
  return { peakRssMb, machine: { cpuCount, totalRamMb }, suite };
}

export async function run() {
  console.log("=== 1. H×H: no calibration means one flow, never a guess ===");
  const none = flowsThatFit({ memAvailableMb: 32000, cpuCount: 16, calibration: null });
  chk("an uncalibrated machine gets one flow", none.flows === 1, String(none.flows));
  chk("and the reason says to measure", none.reasons.some((r) => /uncalibrated/.test(r)), none.reasons.join(" | "));
  chk("even when there is plenty of memory", none.flows === 1);

  console.log("=== 2. the arithmetic is measured peak x margin, against a budget ===");
  // 1800 MB available, a flow measured at 838 MB: 1800*0.6 = 1080 budget,
  // 838*1.25 = 1047.5 per flow -> 1.03 -> one flow. This is the development box,
  // and one flow is the honest answer: four jobs measured slower than serial there.
  const devBox = flowsThatFit({ memAvailableMb: 1800, cpuCount: 4, calibration: calibration(838) });
  chk("1.8 GB with an 838 MB flow fits one", devBox.flows === 1, String(devBox.flows));
  chk("and the reason shows the arithmetic", devBox.reasons.some((r) => /1080 MB budget/.test(r) && /1048 MB/.test(r)), devBox.reasons.join(" | "));

  // 32 GB, same suite: 32000*0.6 = 19200 budget, 1047.5 per flow -> 18.3 -> 18,
  // capped at 16 cores. Same code, same constants, a different machine.
  const bigBox = flowsThatFit({ memAvailableMb: 32000, cpuCount: 16, calibration: calibration(838) });
  chk("32 GB on 16 cores fits 16", bigBox.flows === 16, String(bigBox.flows));
  chk("and the CPU cap is the reason", bigBox.reasons.some((r) => /capped at 16 flow\(s\) by the CPU count/.test(r)), bigBox.reasons.join(" | "));

  // 4 GB: 4000*0.6 = 2400 budget, 1047.5 per flow -> 2.29 -> two flows.
  const smallBox = flowsThatFit({ memAvailableMb: 4000, cpuCount: 4, calibration: calibration(838) });
  chk("4 GB fits two", smallBox.flows === 2, String(smallBox.flows));

  console.log("=== 3. H×H: a stale calibration is refused, not trusted ===");
  // The number describes a machine or a suite that no longer exists, and it is wrong
  // in the confident direction — the worst kind of wrong for an admission controller.
  const otherCpu = flowsThatFit({ memAvailableMb: 32000, cpuCount: 16, calibration: calibration(838, { cpuCount: 8 }), machine: { cpuCount: 16, totalRamMb: 7210 } });
  chk("a calibration from a different core count is refused", otherCpu.flows === 1, String(otherCpu.flows));
  chk("and the reason names both counts", otherCpu.reasons.some((r) => /8-core/.test(r) && /16/.test(r)), otherCpu.reasons.join(" | "));

  const otherRam = flowsThatFit({ memAvailableMb: 32000, cpuCount: 16, calibration: calibration(838, { totalRamMb: 16000 }), machine: { cpuCount: 4, totalRamMb: 7210 } });
  chk("a calibration from a different RAM size is refused", otherRam.flows === 1, String(otherRam.flows));
  chk("and the reason names both sizes", otherRam.reasons.some((r) => /16000 MB/.test(r) && /7210 MB/.test(r)), otherRam.reasons.join(" | "));

  const otherSuite = flowsThatFit({ memAvailableMb: 32000, cpuCount: 16, calibration: calibration(838, { suite: "old" }), suite: "new" });
  chk("a calibration from before a suite change is refused", otherSuite.flows === 1, String(otherSuite.flows));
  chk("and the reason says the suite changed", otherSuite.reasons.some((r) => /predates a change/.test(r)), otherSuite.reasons.join(" | "));

  console.log("=== 4. H×H: one flow is always allowed ===");
  const full = flowsThatFit({ memAvailableMb: 200, cpuCount: 4, calibration: calibration(838) });
  chk("200 MB still allows one flow", full.flows === 1, String(full.flows));
  chk("and says it is tight", full.reasons.some((r) => /tight/.test(r)), full.reasons.join(" | "));

  console.log("=== 5. M×M: unknown memory is conservative ===");
  const unknown = flowsThatFit({ memAvailableMb: null, cpuCount: 4, calibration: calibration(838) });
  chk("an unreadable MemAvailable gives one flow", unknown.flows === 1, String(unknown.flows));
  chk("and the reason says it could not read", unknown.reasons.some((r) => /could not read/.test(r)), unknown.reasons.join(" | "));

  // An unmeasured flow is not a free flow. A null or zero peak divides into an unbounded
  // flow count, which is the worst possible answer: it says "run everything at once".
  const unmeasured = flowsThatFit({ memAvailableMb: 8000, cpuCount: 8, calibration: calibration(null) });
  chk("a calibration with no peak gives one flow", unmeasured.flows === 1, String(unmeasured.flows));
  chk("and says the flow was never measured", unmeasured.reasons.some((r) => /no peak memory/.test(r)), unmeasured.reasons.join(" | "));
  const zero = flowsThatFit({ memAvailableMb: 8000, cpuCount: 8, calibration: calibration(0) });
  chk("a zero peak gives one flow, not infinity", zero.flows === 1, String(zero.flows));
  chk("NON-TRIGGER: a real peak still fans out", flowsThatFit({ memAvailableMb: 8000, cpuCount: 8, calibration: calibration(500) }).flows > 1);

  console.log("=== 6. the constants are policy, not this machine ===");
  // If these ever become 700 / 4 / 50, the module has drifted back to hardcoding.
  chk("USABLE is a fraction of available memory", USABLE > 0 && USABLE < 1, String(USABLE));
  chk("MARGIN is above one", MARGIN > 1, String(MARGIN));
  const src = fs.readFileSync(path.join(REPO, "lib", "capacity.mjs"), "utf-8");
  // A DEFINITION, not a mention: the module explains in prose why these constants were
  // removed, and a bare substring match failed on that explanation — the guard would
  // have forced the reason out of the file to stay green, which is the opposite of what
  // it is for. ADR-0018 is the decision this guards: the flow count comes from a measured
  // calibration of one real flow, so no per-machine megabyte constant may be defined.
  const defined = (name) => new RegExp(`(?:^|\\n)\\s*(?:export\\s+)?(?:const|let|var)\\s+${name}\\b`).test(src);
  chk("no per-machine megabyte constant is defined", !defined("DEFAULT_PER_FLOW_MB") && !defined("DEFAULT_MAX_FLOWS"));
  chk("no per-machine pressure threshold is defined", !defined("CPU_PRESSURE_BUSY") && !defined("CPU_PRESSURE_WARM"));
  chk("NON-TRIGGER: explaining why a constant was removed is allowed", /DEFAULT_PER_FLOW_MB/.test(src) && !defined("DEFAULT_PER_FLOW_MB"));

  console.log("=== 7. maxFlows is a ceiling, not a substitute for measuring ===");
  const capped = flowsThatFit({ memAvailableMb: 32000, cpuCount: 16, calibration: calibration(838), maxFlows: 3 });
  chk("maxFlows caps the result", capped.flows === 3, String(capped.flows));
  chk("and says so", capped.reasons.some((r) => /capped at 3 flow\(s\) by configuration/.test(r)), capped.reasons.join(" | "));

  console.log("=== 8. the calibration record round-trips ===");
  const dir = scratchDir("asf-capacity-test-");
  try {
    chk("a fresh root has no calibration", readCalibration(dir) === null);
    const file = writeCalibration(dir, { peakRssMb: 512, machine: machineKey(), suite: suiteHash(dir) });
    chk("the record is written under the state dir", file.includes("capacity.json"), file);
    const back = readCalibration(dir);
    chk("and reads back", back && back.peakRssMb === 512, JSON.stringify(back));
    chk("the path is the one the reader uses", calibrationPath(dir) === file, `${calibrationPath(dir)} vs ${file}`);

    // A record that is not a record must not be trusted.
    fs.writeFileSync(file, "{ not json", "utf-8");
    chk("a corrupt record reads as absent", readCalibration(dir) === null);
    fs.writeFileSync(file, JSON.stringify({ machine: {} }), "utf-8");
    chk("a record with no peak reads as absent", readCalibration(dir) === null);
  } finally {
    scratchRemove(dir);
  }

  console.log("=== 9. the suite hash changes with the suite, not with the docs ===");
  const h1 = suiteHash(REPO);
  chk("the hash is stable across calls", h1 === suiteHash(REPO), `${h1} vs ${suiteHash(REPO)}`);
  chk("it is a short hex string", /^[0-9a-f]{16}$/.test(h1), h1);
  // A README edit must not invalidate a calibration: a calibration that goes stale on
  // every docs commit is a calibration nobody keeps.
  const probe = scratchDir("asf-suitehash-");
  try {
    fs.mkdirSync(path.join(probe, "lib"), { recursive: true });
    fs.writeFileSync(path.join(probe, "lib", "a.mjs"), "export const a = 1;\n", "utf-8");
    const before = suiteHash(probe);
    fs.writeFileSync(path.join(probe, "README.md"), "docs\n", "utf-8");
    chk("a docs change does not change the hash", suiteHash(probe) === before);
    fs.writeFileSync(path.join(probe, "lib", "a.mjs"), "export const a = 2;\n", "utf-8");
    chk("a code change does", suiteHash(probe) !== before);
  } finally {
    scratchRemove(probe);
  }

  console.log("=== 10. the real probe reads this machine without throwing ===");
  const key = machineKey();
  chk("the machine key has a core count", Number.isFinite(key.cpuCount) && key.cpuCount > 0, String(key.cpuCount));
  chk("and a RAM size", Number.isFinite(key.totalRamMb) && key.totalRamMb > 0, String(key.totalRamMb));
  chk("MemAvailable is a positive number", memAvailableBytes() > 0, String(memAvailableBytes()));
  const cpu = pressureOf("cpu");
  chk("cpu pressure has a some avg60", cpu.some60 === null || Number.isFinite(cpu.some60), String(cpu.some60));
  // The kernel reports a `full` line for cpu, but it is always 0.00: CPU is not a
  // resource where every task stalls at once. `some` is the only usable CPU signal.
  chk("cpu pressure's full line is always zero", cpu.full60 === 0, String(cpu.full60));
  chk("memory pressure has a full avg60", pressureOf("memory").full60 === null || Number.isFinite(pressureOf("memory").full60));
  const real = machineCapacity({ root: REPO });
  chk("the machine capacity is at least one flow", real.flows >= 1, String(real.flows));
  chk("and it reports what it measured", typeof real.measured.memAvailableMb === "number", JSON.stringify(real.measured));

  console.log("=== 11. the instrument measures a real process tree ===");
  // The calibration is only as good as this. A sampler that reports 0 MB would make
  // every downstream number too small, and the machine would be over-subscribed.
  const alloc = await measureCommand(["node", "-e", "const a=[];for(let i=0;i<400000;i++)a.push({i});setTimeout(()=>{},200)"], {
    label: "test-alloc",
    stdio: ["ignore", "ignore", "ignore"],
  });
  chk("it reports a peak RSS above zero", alloc.peakRssMb > 0, String(alloc.peakRssMb));
  chk("the peak is at least a node process", alloc.peakRssMb > 20, String(alloc.peakRssMb));
  chk("it sampled more than once", alloc.samples > 1, String(alloc.samples));
  chk("it reports wall time", alloc.wallSeconds > 0, String(alloc.wallSeconds));
  chk("it reports the exit code", alloc.code === 0, String(alloc.code));

  const failing = await measureCommand(["node", "-e", "process.exit(3)"], { label: "test-fail", stdio: ["ignore", "ignore", "ignore"] });
  chk("a failing command reports its exit code", failing.code === 3, String(failing.code));

  // A flow shorter than the sample interval used to report peakRssMb 0 with samples 0,
  // and a 0 MB flow makes the probe compute an unbounded number of flows. The sampler
  // now takes one sample immediately, so "too fast to sample" is measured, not zero.
  const fast = await measureCommand(["node", "-e", ""], { label: "test-fast", stdio: ["ignore", "ignore", "ignore"] });
  chk("a flow shorter than the interval is still sampled", fast.samples >= 1, String(fast.samples));
  chk("and reports a real peak, not zero", fast.peakRssMb > 0, String(fast.peakRssMb));
  chk("NON-TRIGGER: an unsampled flow reports null, never 0", fast.peakRssMb !== 0, String(fast.peakRssMb));

  console.log("=== 12. the shell caller gets one number ===");
  // run-parallel.sh defaults ASF_JOBS from this, so it must print a bare integer and
  // nothing else — a stray log line becomes a job count of "capacity: ..." and xargs
  // fails with a message nobody can connect to the probe.
  const out = execFileSync("node", [path.join(REPO, "scripts", "capacity.mjs"), "--root", REPO], { encoding: "utf-8" }).trim();
  chk("the CLI prints a bare integer", /^[1-9][0-9]*$/.test(out), JSON.stringify(out));
  const verbose = execFileSync("node", [path.join(REPO, "scripts", "capacity.mjs"), "--root", REPO], {
    encoding: "utf-8",
    env: { ...process.env, ASF_CAPACITY_VERBOSE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  chk("verbose mode still prints only the number on stdout", /^[1-9][0-9]*$/.test(verbose), JSON.stringify(verbose));

  console.log(`\n${pass} passed, ${fail} failed`);
  return fail === 0;
}

export default run;
