/**
 * The gate authority ladder, driven.
 *
 * `checkPromotion` and `checkDemotion` were tested by source-text assertions only:
 * "checkPromotion is defined and called" is a claim about a string, not about a
 * gate earning power. The ladder logic underneath (`createAuthority`) was tested,
 * so the wrapper that decides WHEN to call it was the untested half — and a wrapper
 * that never promotes looks exactly like a ladder with no rungs.
 *
 * jiti hands every import its own module instance, so a suite cannot populate the
 * handler's `gateStats` from outside. The two functions take their dependencies as
 * an optional argument for that reason; production passes nothing and gets the
 * module state.
 */
import { createAuthority } from "../lib/gates/authority.mjs";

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

/** A `pi` that records what the handler persists, which is its only output. */
function recorder() {
  const seen = [];
  return { pi: { appendEntry: (type, data) => seen.push({ type, data }) }, seen };
}

export async function run({ loadTs }) {
  const { checkPromotion, checkDemotion } = await loadTs("lib/extension/handlers/gate-authority.ts");

  console.log("=== 1. a gate earns power by catching something ===");
  {
    const { pi, seen } = recorder();
    const stats = { g: { verdicts: 10, fired: 3, examinedNothing: 0, confirmedFalse: 0, blocks: 0 } };
    checkPromotion(pi, "g", { stats, authority: createAuthority() });
    chk("a gate that was quiet and caught cases is promoted", seen.length === 1, JSON.stringify(seen));
    chk("the transition is recorded as a gate transition", seen[0]?.type === "asf-gate-transition");
    chk("it moves to active", seen[0]?.data?.to === "active", JSON.stringify(seen[0]?.data));
    chk("and says what earned it", /earned: 10 verdicts, 3 caught/.test(String(seen[0]?.data?.reason)), String(seen[0]?.data?.reason));
  }

  console.log("=== 2. a gate that never fired does not earn power ===");
  {
    // The non-trigger that matters: quiet is not proof. A gate that examined nothing
    // and caught nothing looks identical to a gate that works, so it stays on
    // probation — promotion proves power, not silence.
    const { pi, seen } = recorder();
    const stats = { g: { verdicts: 10, fired: 0, examinedNothing: 0, confirmedFalse: 0, blocks: 0 } };
    checkPromotion(pi, "g", { stats, authority: createAuthority() });
    chk("NEGATIVE: a gate that caught nothing is not promoted", seen.length === 0, JSON.stringify(seen));
  }

  console.log("=== 3. an unknown gate is not promoted ===");
  {
    const { pi, seen } = recorder();
    checkPromotion(pi, "never-seen", { stats: {}, authority: createAuthority() });
    chk("NEGATIVE: no stats means no transition", seen.length === 0, JSON.stringify(seen));
  }

  console.log("=== 4. a gate that keeps blocking is demoted, and says from where ===");
  {
    const { pi, seen } = recorder();
    const auth = createAuthority();
    auth.transition({ gate: "g", to: "active", reason: "earned" });
    const stats = { g: { verdicts: 20, fired: 5, examinedNothing: 0, confirmedFalse: 0, blocks: 0 } };
    for (let i = 0; i < 4; i++) checkDemotion(pi, "g", { config: { "gate.blocksPerRunBudget": 3 }, stats, authority: auth });
    chk("four blocks in one run demotes the gate", seen.length >= 1, JSON.stringify(seen));
    const last = seen[seen.length - 1];
    chk("the record says what it was demoted FROM", last?.data?.from === "active", JSON.stringify(last?.data));
    chk("and where it went", last?.data?.to === "demoted", JSON.stringify(last?.data));
    chk("the authority state actually moved", auth.currentState("g") === "demoted", auth.currentState("g"));
  }

  console.log("=== 5. one block is not a demotion ===");
  {
    const { pi, seen } = recorder();
    const auth = createAuthority();
    auth.transition({ gate: "g", to: "active", reason: "earned" });
    const stats = { g: { verdicts: 20, fired: 5, examinedNothing: 0, confirmedFalse: 0, blocks: 0 } };
    checkDemotion(pi, "g", { config: { "gate.blocksPerRunBudget": 3 }, stats, authority: auth });
    chk("NEGATIVE: a single block records no demotion", seen.length === 0, JSON.stringify(seen));
    chk("and the gate stays active", auth.currentState("g") === "active", auth.currentState("g"));
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  return fail === 0;
}
