/**
 * Activated-mode and control action variants in the generated action maps,
 * and how the breakpoint and stagger calculators evaluate them.
 *
 * Expected values come from the pinned decompiled source (patch 1.13.4);
 * file:line references are relative to `scripts/`.
 */

import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { computeBreakpoints, loadCalculatorData } from "./damage-calculator.js";
import {
  computeRawStaggerStrength,
  computeStaggerMatrix,
  loadStaggerSettings,
} from "./stagger-calculator.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const GENERATED_DIR = join(__dirname, "..", "..", "data", "ground-truth", "generated");

interface Variant {
  key: string;
  action: string;
  mode: string;
  profile: string;
  aoe?: Record<string, unknown>;
}
interface ActionMap {
  weapon_template: string;
  actions: Record<string, string[]>;
  variants?: Variant[];
  weapon_special?: Record<string, unknown>;
}

const data = JSON.parse(readFileSync(join(GENERATED_DIR, "damage-profiles.json"), "utf-8")) as {
  action_maps: ActionMap[];
  profiles: Array<Record<string, unknown> & { id: string }>;
};

function weapon(name: string): ActionMap {
  const map = data.action_maps.find((m) => m.weapon_template === name);
  assert.ok(map, `missing action map for ${name}`);
  return map;
}

function variant(map: ActionMap, key: string, profile: string): Variant {
  const found = map.variants?.find((v) => v.key === key && v.profile === profile && (v.aoe || v.mode !== "base"))
    ?? map.variants?.find((v) => v.key === key && v.profile === profile);
  assert.ok(found, `${map.weapon_template}: no variant ${key} -> ${profile}`);
  return found;
}

function buildWith(template: string, slot: "melee" | "ranged") {
  return {
    class: { canonical_entity_id: "shared.class.veteran" },
    weapons: [{
      name: { canonical_entity_id: `shared.weapon.${template}`, resolution_status: "resolved" },
      slot,
      blessings: [],
      perks: [],
    }],
    talents: [],
    curios: [],
  };
}

const EMPTY_INDEX = { entities: new Map(), edges: [] };

describe("activated weapon specials (gap B)", () => {
  it("damage_profile_special_active: revved chainsword light attack", () => {
    // chainsword_p1_m1.lua: sweeps name damage_profile_special_active = light_chainsword_active.
    const map = weapon("chainsword_p1_m1");
    assert.ok(map.actions["light_attack:special_active"]?.includes("light_chainsword_active"));
    assert.equal(variant(map, "light_attack:special_active", "light_chainsword_active").mode, "special_active");
    assert.ok(!map.actions.light_attack.includes("light_chainsword_active"));
  });

  it("special-active stickiness: sticky profiles only while revved", () => {
    // Sticking starts only when always_sticky or the special is active (action_sweep.lua:666-680);
    // the chainsword light sticky settings have no always_sticky.
    const map = weapon("chainsword_p1_m1");
    assert.ok(map.actions["light_attack:special_active_sticky"]?.includes("light_chainsword_sticky"));
    assert.ok(!map.actions.light_attack.includes("light_chainsword_sticky"));
  });

  it("always_sticky through a local table: powermaul_p1 special action", () => {
    // powermaul_p1_m1.lua:55-62 local hit_stickyness settings with always_sticky.
    const map = weapon("powermaul_p1_m1");
    assert.ok(map.actions["weapon_special:sticky"]?.includes("powermaul_weapon_special"));
  });

  it("special-gated actions built by generate_action_overrides: crowbar claw mode", () => {
    // crowbar_p1_m1.lua: *_special actions gate on special_active via action_condition_func
    // and the *_from_activate actions come from _generate_action_overrides (1500+).
    const map = weapon("crowbar_p1_m1");
    assert.ok(map.actions["light_attack:special_active"]?.includes("light_crowbar_special"));
    assert.ok(map.actions["heavy_attack:special_active"]?.includes("heavy_crowbar_special"));
    assert.ok(map.actions.heavy_attack?.length > 0, "base heavies come from referenced BASE_ACTIONS");
  });

  it("toggle attunement and attuned moveset: transonic sword", () => {
    // transonic_sword_transonic_knife_p1_m1.lua:2011 action_special_activate is
    // toggle_special_with_block and chains into the special sweep (2097/2111).
    const map = weapon("transonic_sword_transonic_knife_p1_m1");
    assert.ok(map.actions["weapon_special:toggle"]?.includes("transonic_sword_transonic_knife_special_smiter_ap"));
    assert.ok(map.actions["light_attack:special_active"]?.includes("transonic_sword_transonic_knife_light_ninja_ap"));
    assert.ok(!map.actions.light_attack.includes("transonic_sword_transonic_knife_light_ninja_ap"));
  });

  it("special-gated action with its own active profile keeps the lapsed profile as base: chainaxe", () => {
    // chainaxe_p1_m1.lua:360-364: damage_profile heavy_chainaxe_smiter, damage_profile_special_active heavy_chainaxe_active.
    const map = weapon("chainaxe_p1_m1");
    assert.ok(map.actions.heavy_attack.includes("heavy_chainaxe_smiter"));
    assert.ok(map.actions["heavy_attack:special_active"]?.includes("heavy_chainaxe_active"));
  });

  it("weapon_special exposes activation limits", () => {
    // powersword_p1_m1.lua: WeaponSpecialDeactivateAfterNumActivations, active_duration 3, num_activations 1.
    assert.deepEqual(
      [weapon("powersword_p1_m1").weapon_special?.class, weapon("powersword_p1_m1").weapon_special?.active_duration, weapon("powersword_p1_m1").weapon_special?.num_activations],
      ["WeaponSpecialDeactivateAfterNumActivations", 3, 1],
    );
    // powermaul_p3_m1.lua:2218-2220 derives the per-sweep charge cost: 40 / 8 = 5.
    assert.equal(weapon("powermaul_p3_m1").weapon_special?.num_charges_to_consume_on_sweep, 5);
  });

  it("breakpoints evaluate activated variants as special hits", () => {
    const calcData = loadCalculatorData();
    const matrix = computeBreakpoints(buildWith("chainsword_p1_m1", "melee") as never, EMPTY_INDEX as never, calcData) as {
      weapons: Array<{ actions: Array<{ type: string; profileId: string }>; summary: { bestSpecial: { actionType: string } | null } }>;
    };
    const actions = matrix.weapons[0].actions;
    assert.ok(actions.some((a) => a.type === "light_attack:special_active" && a.profileId === "light_chainsword_active"));
    assert.ok(matrix.weapons[0].summary.bestSpecial?.actionType.includes(":"));
  });
});

describe("control actions (gap D)", () => {
  it("special-active chain lightning: arc maul", () => {
    // powermaul_p3_m1.lua:206, 284-288: trigger_chain_while_special_active_only with chain damage;
    // weapon_chain_lightning_templates.lua:5-29 powermaul_p3_arc radius {3, 7.5}, max_jumps 2.
    const map = weapon("powermaul_p3_m1");
    const arc = variant(map, "light_attack:special_active_arc", "powermaul_p3_arc_chain_lightning_link_damage");
    assert.deepEqual([arc.aoe?.kind, arc.aoe?.radius, arc.aoe?.max_jumps], ["chain", [3, 7.5], 2]);
    assert.ok(!map.actions.light_attack.includes("powermaul_p3_arc_chain_lightning_link_damage"));
  });

  it("ExplodeOnImpact special: 2h power maul heavy shockwave", () => {
    // powermaul_2h_p1_m1.lua:618 heavy sweep tweak -> human_heavy_powermaul_activated_impact
    // (player_weapon_explosion_templates.lua:266: radius {2.5, 5}, close_radius {1, 2}).
    const map = weapon("powermaul_2h_p1_m1");
    const close = variant(map, "heavy_attack:special_active_explosion", "powermaul_explosion");
    assert.deepEqual([close.aoe?.template, close.aoe?.zone, close.aoe?.radius, close.aoe?.close_radius],
      ["human_heavy_powermaul_activated_impact", "close", [2.5, 5], [1, 2]]);
    assert.ok(map.actions["heavy_attack:special_active_explosion"].includes("powermaul_explosion_outer"));
  });

  it("melee_explosive action: grenadier gauntlet punch", () => {
    // ogryn_gauntlet_p1_m1.lua:1237 explosion_template special_gauntlet_grenade
    // (grenadier_gauntlet_explosion_templates.lua:56-100).
    const map = weapon("ogryn_gauntlet_p1_m1");
    assert.deepEqual(
      [...map.actions["weapon_special:explosion"]].sort(),
      ["close_special_gauntlet_demolitions", "default_gauntlet_demolitions"],
    );
    assert.deepEqual(variant(map, "weapon_special:explosion", "default_gauntlet_demolitions").aoe?.radius, [2.5, 5]);
  });

  it("breakpoints put explosion hits on center_mass, never a weakspot", () => {
    // Explosions hit the center_mass actor whatever was aimed at (explosion.lua:146-151, 220-225).
    const calcData = loadCalculatorData();
    const matrix = computeBreakpoints(buildWith("ogryn_gauntlet_p1_m1", "ranged") as never, EMPTY_INDEX as never, calcData) as {
      weapons: Array<{ actions: Array<{ type: string; scenarios: Record<string, { breeds: Array<{ hitZone: string }> }> }> }>;
    };
    const explosion = matrix.weapons[0].actions.find((a) => a.type === "weapon_special:explosion");
    assert.ok(explosion, "gauntlet explosion missing from breakpoint matrix");
    for (const scenario of Object.values(explosion.scenarios)) {
      assert.ok(scenario.breeds.every((b) => b.hitZone === "center_mass"));
    }
  });

  it("push geometry: slab shield", () => {
    // ogryn_powermaul_slabshield_p1_m1.lua action_push: push_radius 4.
    const push = variant(weapon("ogryn_powermaul_slabshield_p1_m1"), "push", "ogryn_shield_push");
    assert.deepEqual([push.aoe?.kind, push.aoe?.radius, push.aoe?.zone], ["push", 4, "inner"]);
  });

  it("weapon shout: arbites shield block special", () => {
    // powermaul_shield_p1_m1.lua:1265-1327 weapon_shout; weapon_shout_templates.lua:6-17.
    const shout = variant(weapon("powermaul_shield_p1_m1"), "weapon_special", "powermaul_shield_block_special");
    assert.deepEqual([shout.aoe?.kind, shout.aoe?.shape, shout.aoe?.range, shout.aoe?.close_radius], ["shout", "cone", [8, 26.46], 2.5]);
    // power_maul_shield_damage_profile_templates.lua:1006-1073 only defines power_distribution_ranged.
    const profile = data.profiles.find((p) => p.id === "powermaul_shield_block_special");
    assert.deepEqual(profile?.power_distribution_ranged, { attack: { near: 1, far: 1 }, impact: { near: 20, far: 1 } });
  });

  it("stagger evaluates explosion zones with source power and melee stagger reduction", () => {
    const calcData = loadCalculatorData();
    const staggerSettings = loadStaggerSettings();
    const matrix = computeStaggerMatrix(buildWith("ogryn_gauntlet_p1_m1", "ranged") as never, EMPTY_INDEX as never, calcData as never, staggerSettings as never) as {
      weapons: Array<{ actions: Array<{ type: string; profileId: string; aoe?: Record<string, unknown>; breeds: Array<{ breed_id: string; difficulty: string; details: { raw_impact: number; reduction_applied: number } }> }> }>;
    };
    const outer = matrix.weapons[0].actions.find((a) => a.type === "weapon_special:explosion" && a.profileId === "default_gauntlet_demolitions");
    assert.ok(outer, "gauntlet explosion outer zone missing from stagger matrix");
    // Charge level 1 (action_melee_explosive.lua:73) -> radius lerp({2.5, 5}, 0.8) = 4.5.
    assert.ok(Math.abs((outer.aoe?.radius as number) - 4.5) < 1e-9);

    // Outer-zone hits pass a dropoff scalar, so impact power is the
    // power_distribution_ranged near entry lerp({25, 50}, 0.8) = 45 (damage_profile.lua:401-419).
    const breedRow = outer.breeds.find((b) => b.difficulty === "damnation")!;
    const breed = calcData.breeds.find((b: { id: string }) => b.id === breedRow.breed_id) as { hit_zones?: Record<string, { armor_type?: string }>; base_armor_type?: string };
    const armorType = breed.hit_zones?.torso?.armor_type ?? breed.base_armor_type ?? "unarmored";
    const expected = computeRawStaggerStrength({
      profile: { power_distribution: { impact: 45 } },
      armorType,
      constants: calcData.constants as never,
      isRanged: false,
    });
    assert.ok(Math.abs(breedRow.details.raw_impact - expected) < 1e-6, `raw impact ${breedRow.details.raw_impact} != ${expected}`);

    // Explosions use attack_type explosion, so ranged stagger reduction never applies (stagger_calculation.lua:104).
    const rangedOnly = calcData.breeds.find((b: { stagger?: { stagger_reduction?: number; stagger_reduction_ranged?: number } }) =>
      b.stagger?.stagger_reduction_ranged != null && b.stagger.stagger_reduction_ranged !== (b.stagger.stagger_reduction ?? 0)) as { id: string; stagger: { stagger_reduction?: number } } | undefined;
    assert.ok(rangedOnly, "fixture breed with a distinct ranged stagger reduction");
    const row = outer.breeds.find((b) => b.breed_id === rangedOnly.id && b.difficulty === "damnation")!;
    assert.equal(row.details.reduction_applied, rangedOnly.stagger.stagger_reduction ?? 0);
  });
});
