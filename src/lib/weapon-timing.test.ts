/**
 * Throughput from generated weapon-timing.json, checked against values
 * worked out by hand from the pinned decompiled source (patch 1.13.4,
 * paths relative to `scripts/`). Weapon stat lerp 0.8; tick rate 52.
 */

import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { loadWeaponTiming, weaponThroughput } from "./weapon-timing.js";

const data = loadWeaponTiming();
const TICK = 1 / 52;
const approx = (actual: number, expected: number, label: string) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${label}: expected ${expected}, got ${actual}`);

describe("weaponThroughput", () => {
  it("fast: dual autopistols auto fire", () => {
    const t = weaponThroughput(data, "dual_autopistols_p1_m1");
    assert.ok(t);
    assert.equal(t.pattern, "auto_fire");
    // weapon_handling_templates.lua:686-694: auto_fire_time lerp {0.05, 0.03} -> 0.034,
    // clamped to the fixed step (action_shoot.lua:115-117, fixed_frame.lua:13-17): 2 ticks.
    approx(t.timePerAttack, 2 * TICK, "shot interval");
    approx(t.attacksPerSecond, 26, "shots per second");
    // weapon_ammo_templates.lua:202-213: clip lerp {40, 64} -> 59.2, force_even_numbers -> 60;
    // reserve lerp {400, 660} -> 608 (player_unit_weapon_extension.lua:573-600).
    assert.equal(t.magazine?.clip, 60);
    assert.equal(t.magazine?.reserve, 608);
    // dual_autopistols_reload_template.lua:10-12: eject_mag time 3, reload action has no time scale.
    approx(t.magazine!.reloadTime, 3, "reload");
    approx(t.sustainedPerSecond, 60 / (60 * 2 * TICK + 3), "sustained rate");
    assert.equal(t.heat, null);
  });

  it("slow: plasma gun charge-and-release loop with heat", () => {
    const t = weaponThroughput(data, "plasmagun_p1_m1");
    assert.ok(t);
    assert.equal(t.pattern, "chain");
    assert.deepEqual([...t.cycle.actions].sort(), ["action_charge_direct", "action_shoot"]);
    // weapon_charge_templates.lua:34-43: charge_duration lerp {1, 0.5} -> 0.6; reaching
    // fully_charged_charge_level 0.525 from min_charge 0.05 takes 0.6 * 0.475 / 0.95 = 0.3 s
    // (charge_action_module.lua:36-45, overheat_action_module.lua:53-57) -> 16 ticks.
    // plasmagun_p1_m1.lua:374: shoot chains back to the charge at 0.45 s -> 24 ticks.
    approx(t.timePerAttack, 40 * TICK, "time per shot");
    // weapon_ammo_templates.lua:415-425 clip lerp {75, 150} -> 135; 3 ammo per shot
    // (plasmagun_p1_m1.lua:319-320); plasma_rifle_reload_template.lua:10-13 lift_weapon time 9.
    assert.equal(t.magazine?.clip, 135);
    assert.equal(t.magazine?.attacksPerMagazine, 45);
    approx(t.magazine!.reloadTime, 9, "reload");
    approx(t.sustainedPerSecond, 45 / (45 * 40 * TICK + 9), "sustained rate");
    // weapon_charge_templates.lua:49-55: overheat_percent lerp {0.3, 0.15} -> 0.18 per shot.
    assert.equal(t.heat?.kind, "overheat");
    approx(t.heat!.perAttack, 0.18, "heat per shot");
    assert.equal(t.heat?.attacksToCap, 5);
  });

  it("timed beam: meltagun fires ticks for the beam's total_time on one ammo cost", () => {
    const t = weaponThroughput(data, "meltagun_p1_m1");
    assert.ok(t);
    // meltagun_p1_m1.lua:425,469-470: the long charge ends after 0.2 s (11 ticks) and chains to the
    // long beam on action_end; :510 the beam runs 2.5 s (130 ticks); :620 the winddown 0.35 s
    // (19 ticks) and then the weapon is idle, so the charge can start again.
    assert.deepEqual([...t.cycle.actions].sort(), ["action_charge_long", "action_shoot_braced_winddown", "action_shoot_long_beam"]);
    // weapon_handling_templates.lua:1016-1020: auto_fire_time 0.025 rounds to one tick, so 130 hits per beam.
    assert.equal(t.cycle.attacks, 130);
    approx(t.timePerAttack, (160 * TICK) / 130, "time per beam tick");
    // meltagun_p1_m1.lua:29,508: 5 ammo on the first shot only; weapon_ammo_templates.lua:715-720 clip 20.
    assert.equal(t.magazine?.clip, 20);
    assert.equal(t.magazine?.attacksPerMagazine, 4 * 130);
  });
});
