/**
 * DoT model against hand-computed source values (Darktide 1.13.4).
 *
 * Tick damage = 20 * (PL * attack / 10000) * ADM, with PL from the stack curve
 * (damage_calculation.lua:219-227, damage_profile.lua:386-446, power_level.lua:21-23).
 */
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { loadCalculatorData } from "./damage-calculator.js";
import { dotForAction, loadDotData } from "./dot-model.js";

const calcData = loadCalculatorData();
const dotData = loadDotData();

function close(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-6, `expected ${expected}, got ${actual}`);
}

describe("needle pistol toxin (neurotoxin_interval_buff3)", () => {
  // needlepistol_p1_toxins: 6 stacks per ranged hit (weapon_buff_templates.lua:1333-1412).
  // Linear PL = stacks / 30 * 500; toxin_variant_3 attack 350; toxin ADM disgustingly_resilient 0.9.
  const [result] = dotForAction("needlepistol_p1_m1", "shoot_hip", "chaos_poxwalker", calcData, dotData);

  it("applies 6 toxin stacks per ranged hit", () => {
    assert.equal(result.buff, "neurotoxin_interval_buff3");
    assert.equal(result.dot_type, "toxin");
    assert.equal(result.stacks_per_application, 6);
  });

  it("sums one application over 7 full ticks then 6 decaying ticks", () => {
    // duration 2.6 / interval 0.35: ticks at 0.35..2.45 keep 6 stacks (7 ticks),
    // later ticks deal damage then drop one stack: 6,5,4,3,2,1.
    // Per stack 10.5: 7 * 63 + (6+5+4+3+2+1) * 10.5 = 661.5
    assert.equal(result.ticks_per_application, 13);
    close(result.damage_per_application, 661.5);
  });

  it("sustains 30 stacks: 315 per tick, 900 DPS", () => {
    // PL 500 * 350 / 10000 * 20 = 350 * 0.9 = 315 every 0.35 s
    assert.equal(result.steady_stacks, 30);
    close(result.tick_damage_steady, 315);
    close(result.sustained_dps, 315 / 0.35);
  });

  it("adds crit and weakspot stacks to the application", () => {
    const [aimed] = dotForAction("needlepistol_p1_m1", "shoot_hip", "chaos_poxwalker", calcData, dotData, { crit: true, weakspot: true });
    assert.equal(aimed.stacks_per_application, 10);
  });
});

describe("flamer braced fire (flamer_assault)", () => {
  // Burninating stat 0.8 -> lerp t 0.25 + 0.5 * 0.8 = 0.65; max_stacks ceil(4 + 16 * 0.65) = 15;
  // stack_application_rate 0.5 - 0.25 * 0.65 = 0.3375 (weapon_burninating_templates.lua:4-14).
  const [result] = dotForAction("flamer_p1_m1", "shoot_braced", "chaos_poxwalker", calcData, dotData);

  it("caps at the lerped burninating stack count and application rate", () => {
    assert.equal(result.buff, "flamer_assault");
    assert.equal(result.application_cap, 15);
    close(result.application_interval!, 0.3375);
    assert.equal(result.steady_stacks, 15);
  });

  it("ticks with the smoothstep power curve and burning ADM", () => {
    // x = 15/31; PL = x^2 (3 - 2x) * 500; burning attack 400; disgustingly_resilient ADM 1.25
    const x = 15 / 31;
    const tick = (x * x * (3 - 2 * x) * 500 * 400 / 10000) * 20 * 1.25;
    close(result.tick_damage_steady, tick);
    close(result.sustained_dps, tick / 0.5);
  });

  it("deals 9 ticks at one stack from a single application", () => {
    // duration 4 / interval 0.5: 8 full ticks, then one tick that removes the stack.
    const x = 1 / 31;
    const tick = (x * x * (3 - 2 * x) * 500 * 400 / 10000) * 20 * 1.25;
    assert.equal(result.ticks_per_application, 9);
    close(result.damage_per_application, 9 * tick);
  });
});
