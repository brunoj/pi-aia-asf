/**
 * The capacity probe, tested.
 *
 * The failure this exists for: `parallel-estimate.mjs` recommended three concurrent
 * packages on a box with 1.2 GB free, where three flows cost about 2.1 GB. The
 * estimator reasons about minutes and files; it cannot see the machine. Measured on
 * that machine, four jobs were *slower* than serial (269.4 s vs 286.6 s serial, 223.7 s
 * at two) — so the ceiling is memory, not `nproc`.
 *
 * Risk derivation (06g §1):
 *   H×H  the probe recommends more flows than fit → the machine swaps, everything
 *        slows, and the slowdown is attributed to the code.
 *   H×H  the probe recommends zero flows → parallelism is silently disabled forever.
 *        One flow is the serial case and must always be allowed.
 *   M×M  an unreadable /proc is treated as "lots of memory" → the worst possible
 *        default. Unknown must mean conservative.
 *   M×M  CPU pressure is ignored → memory says two, the CPU says one, and the
 *        arithmetic wins over the measurement.
 *
 * Deterministic (06g §2): the decision function takes every reading as an argument, so
 * the cases below are fixed numbers. Only the last section reads /proc, and it asserts
 * a shape rather than a value — this machine's free memory is not a test fixture.
 */
import path from "node:path";
import { execFileSync } from "node:child_process";
import { flowsThatFit, memAvailableBytes, pressureOf, machineCapacity, DEFAULT_PER_FLOW_MB } from "../lib/capacity.mjs";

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

export async function run() {
  console.log("=== 1. the arithmetic is memory / per-flow cost ===");
  const roomy = flowsThatFit({ memAvailableMb: 7000, perFlowMb: 700, cpuPressureSome60: 0 });
  chk("7 GB fits ten flows before the cap", roomy.flows === 4, String(roomy.flows));
  chk("and the cap is stated as a reason", roomy.reasons.some((r) => /capped at 4/.test(r)), roomy.reasons.join(" | "));

  const tight = flowsThatFit({ memAvailableMb: 1500, perFlowMb: 700, cpuPressureSome60: 0 });
  chk("1.5 GB fits two flows", tight.flows === 2, String(tight.flows));
  chk("and says the arithmetic", tight.reasons.some((r) => /1500 MB available \/ 700 MB per flow = 2/.test(r)), tight.reasons.join(" | "));

  console.log("=== 2. H×H: one flow is always allowed ===");
  // Zero flows would disable parallelism permanently on a busy machine, which is a
  // worse failure than one slow flow: nobody would ever notice it was off.
  const full = flowsThatFit({ memAvailableMb: 200, perFlowMb: 700, cpuPressureSome60: 0 });
  chk("200 MB still allows one flow", full.flows === 1, String(full.flows));
  chk("and says it is tight", full.reasons.some((r) => /tight/.test(r)), full.reasons.join(" | "));

  console.log("=== 3. M×M: unknown memory is conservative, not optimistic ===");
  const unknown = flowsThatFit({ memAvailableMb: null, perFlowMb: 700 });
  chk("an unreadable MemAvailable gives one flow", unknown.flows === 1, String(unknown.flows));
  chk("and the reason says it could not read", unknown.reasons.some((r) => /could not read/.test(r)), unknown.reasons.join(" | "));

  console.log("=== 4. M×M: CPU pressure overrides the memory arithmetic ===");
  // Memory says four; the CPU says the machine is already saturated. The measurement
  // wins, because the whole point of measuring is to not be overruled by arithmetic.
  const busy = flowsThatFit({ memAvailableMb: 7000, perFlowMb: 700, cpuPressureSome60: 60 });
  chk("60% cpu pressure forces one flow", busy.flows === 1, String(busy.flows));
  chk("and names the pressure", busy.reasons.some((r) => /cpu\.pressure some avg60 is 60%/.test(r)), busy.reasons.join(" | "));

  const warm = flowsThatFit({ memAvailableMb: 7000, perFlowMb: 700, cpuPressureSome60: 41 });
  chk("41% cpu pressure allows two, not four", warm.flows === 2, String(warm.flows));
  chk("and names the pressure", warm.reasons.some((r) => /warm/.test(r)), warm.reasons.join(" | "));

  const cool = flowsThatFit({ memAvailableMb: 7000, perFlowMb: 700, cpuPressureSome60: 10 });
  chk("10% cpu pressure does not constrain", cool.flows === 4, String(cool.flows));

  console.log("=== 5. the non-trigger: a quiet machine is not throttled ===");
  const quiet = flowsThatFit({ memAvailableMb: 7000, perFlowMb: 700, cpuPressureSome60: 0, maxFlows: 2 });
  chk("maxFlows caps it", quiet.flows === 2, String(quiet.flows));
  chk("with no pressure reason", !quiet.reasons.some((r) => /pressure/.test(r)), quiet.reasons.join(" | "));

  console.log("=== 6. the default per-flow cost is the measured one ===");
  // 700 MB is the middle of 470 MB (floor) to 1.4 GB (worst case). An admission
  // controller that plans for the floor is one that OOMs.
  chk("the default is 700 MB", DEFAULT_PER_FLOW_MB === 700, String(DEFAULT_PER_FLOW_MB));

  console.log("=== 7. the real probe reads this machine without throwing ===");
  // Shape, not value: this machine's free memory is not a fixture.
  const bytes = memAvailableBytes();
  chk("MemAvailable is a positive number", Number.isFinite(bytes) && bytes > 0, String(bytes));
  const cpu = pressureOf("cpu");
  chk("cpu pressure has a some avg60", cpu.some60 === null || Number.isFinite(cpu.some60), String(cpu.some60));
  // The kernel reports a `full` line for cpu, but it is always 0.00: CPU is not a
  // resource where every task stalls at once the way memory is. `some` is the only
  // useful CPU signal, which is why the decision above reads some60 and nothing else.
  chk("cpu pressure's full line is always zero, so some is the signal", cpu.full60 === 0, String(cpu.full60));
  const mem = pressureOf("memory");
  chk("memory pressure has a full avg60", mem.full60 === null || Number.isFinite(mem.full60), String(mem.full60));
  const io = pressureOf("io");
  chk("io pressure is readable", io.some60 === null || Number.isFinite(io.some60), String(io.some60));
  const real = machineCapacity();
  chk("the machine capacity is at least one flow", real.flows >= 1, String(real.flows));
  chk("and it reports what it measured", typeof real.measured.memAvailableMb === "number", JSON.stringify(real.measured));

  console.log("=== 8. the shell caller gets one number ===");
  // run-parallel.sh defaults ASF_JOBS from this, so it must print a bare integer and
  // nothing else — a stray log line becomes a job count of "capacity: ..." and xargs
  // fails with a message nobody can connect to the probe.
  const out = execFileSync("node", [path.join(REPO, "scripts", "capacity.mjs")], { encoding: "utf-8" }).trim();
  chk("the CLI prints a bare integer", /^[1-9][0-9]*$/.test(out), JSON.stringify(out));
  chk("and it agrees with the library", Number(out) === real.flows, `${out} vs ${real.flows}`);
  const verbose = execFileSync("node", [path.join(REPO, "scripts", "capacity.mjs")], {
    encoding: "utf-8",
    env: { ...process.env, ASF_CAPACITY_VERBOSE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  chk("verbose mode still prints only the number on stdout", /^[1-9][0-9]*$/.test(verbose), JSON.stringify(verbose));

  console.log(`\n${pass} passed, ${fail} failed`);
  return fail === 0;
}

export default run;
