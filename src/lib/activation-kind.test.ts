/**
 * Activation kinds of action-map hits and the checklist rule that decides
 * which entries each kind may answer. Matrices are computed from the
 * generated data for real weapons, then narrowed to one kind so the rule,
 * not another action, decides each entry.
 */

import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { computeBreakpoints, loadCalculatorData } from "./damage-calculator.js";
import { computeStaggerMatrix, loadStaggerSettings } from "./stagger-calculator.js";
import { computeCleaveMatrix } from "./cleave-calculator.js";
import { scoreBreakpointRelevance, scoreCleaveRelevance, scoreStaggerRelevance } from "./breakpoint-checklist.js";
import { activationCounts, hitActivation } from "./activation-kind.js";

const calcData = loadCalculatorData();
const staggerSettings = loadStaggerSettings();
const EMPTY_INDEX = { entities: new Map(), edges: [] };

interface Action { type: string; profileId: string; activation?: string }
interface Matrix { weapons: Array<{ actions: Action[] }> }

function buildWith(template: string) {
  return {
    class: { canonical_entity_id: "shared.class.zealot" },
    weapons: [{
      name: { canonical_entity_id: `shared.weapon.${template}`, resolution_status: "resolved" },
      slot: "melee",
      blessings: [],
      perks: [],
    }],
    talents: [],
    curios: [],
  };
}

/** The matrix restricted to one activation kind; `strip` drops the kind so every hit counts as base. */
function only(matrix: unknown, kind: string, strip = false): Matrix {
  const m = matrix as Matrix;
  return {
    ...m,
    weapons: m.weapons.map((w) => ({
      ...w,
      actions: w.actions
        .filter((a) => a.activation === kind)
        .map((a) => (strip ? { ...a, activation: undefined } : a)),
    })),
  };
}

function matrices(template: string) {
  const build = buildWith(template) as never;
  return {
    damage: computeBreakpoints(build, EMPTY_INDEX as never, calcData),
    stagger: computeStaggerMatrix(build, EMPTY_INDEX as never, calcData as never, staggerSettings as never),
    cleave: computeCleaveMatrix(build, EMPTY_INDEX as never, calcData as never),
  };
}

type Breakdown = Array<{ label: string; best_htk?: number | null; best_killed?: number; best_tier?: string }>;
const entry = (b: unknown, label: string) => (b as Breakdown).find((e) => e.label === label)!;

function actionMap(template: string) {
  return calcData.actionMaps.find((m: { weapon_template: string }) => m.weapon_template === template)!;
}

describe("activation kinds", () => {
  it("are read from mode, aoe and weapon_special metadata", () => {
    // thunderhammer_2h_p1_m1.lua: WeaponSpecialSelfDisorientation, active_duration 5.
    assert.equal(hitActivation(actionMap("thunderhammer_2h_p1_m1"), "light_attack:special_active", "thunderhammer_light_active"), "limited");
    // powersword_2h_p1_m1.lua:1905 special_charge_template: the active state builds heat.
    assert.equal(actionMap("powersword_2h_p1_m1").weapon_special?.special_charge_template, "powersword_2h_p1_m1_weapon_special");
    assert.ok(actionMap("powersword_2h_p1_m1").variants!.filter((v: { mode: string }) => v.mode === "special_active")
      .every((v: { key: string; profile: string }) => hitActivation(actionMap("powersword_2h_p1_m1"), v.key, v.profile) === "limited"));
    // Explosion on impact (weapon_special_explode_on_impact.lua:58-85).
    assert.equal(hitActivation(actionMap("powermaul_2h_p1_m1"), "heavy_attack:special_active_explosion", "powermaul_explosion"), "area");
    // Always-sticky hits need no special (powermaul_p1_m1.lua:55-62).
    assert.ok(actionMap("powermaul_p1_m1").variants!.filter((v: { mode: string }) => v.mode === "sticky")
      .every((v: { key: string; profile: string }) => hitActivation(actionMap("powermaul_p1_m1"), v.key, v.profile) === "base"));
    // Block-special shout on a plain weapon_special key (powermaul_shield_p1_m1.lua:1265-1327).
    assert.equal(hitActivation(actionMap("powermaul_shield_p1_m1"), "weapon_special", "powermaul_shield_block_special"), "area");
    // Arc rifle primary fire chains without any activation.
    const arc = actionMap("arc_rifle_p1_m1");
    const shot = arc.variants!.find((v: { key: string; aoe?: { kind: string } }) => v.key === "shoot_hip" && v.aoe?.kind === "chain")!;
    assert.equal(hitActivation(arc, "shoot_hip", shot.profile), "base");
    // WeaponSpecialActivateToggle has no duration, activation count or charges.
    assert.ok(actionMap("crowbar_p1_m1").variants!.filter((v: { mode: string }) => v.mode === "toggle").length > 0);
    assert.ok(actionMap("crowbar_p1_m1").variants!.filter((v: { mode: string }) => v.mode === "toggle" || v.mode.startsWith("special_active"))
      .every((v: { key: string; profile: string }) => hitActivation(actionMap("crowbar_p1_m1"), v.key, v.profile) === "sustained"));
  });

  it("limited activation answers elite entries, never Poxwalker or cleave entries", () => {
    // thunderhammer_2h_p1_m1: WeaponSpecialSelfDisorientation, active_duration 5.
    const { damage, cleave } = matrices("thunderhammer_2h_p1_m1");
    const limited = scoreBreakpointRelevance(only(damage, "limited") as never)!;
    const asBase = scoreBreakpointRelevance(only(damage, "limited", true) as never)!;
    assert.equal(entry(limited.breakdown, "One-shot Scab Shotgunner head").best_htk, 1);
    assert.equal(entry(limited.breakdown, "One-shot Poxwalker body").best_htk, null);
    assert.equal(entry(asBase.breakdown, "One-shot Poxwalker body").best_htk, 1);

    const cleaveLimited = scoreCleaveRelevance(only(cleave, "limited") as never)!;
    const cleaveAsBase = scoreCleaveRelevance(only(cleave, "limited", true) as never)!;
    assert.equal(entry(cleaveLimited.breakdown, "Heavy kills 3+ in mixed horde").best_killed, 0);
    assert.ok(entry(cleaveAsBase.breakdown, "Heavy kills 3+ in mixed horde").best_killed! > 0);
  });

  it("area activation answers horde, cleave and stagger entries, never head checks", () => {
    // powermaul_2h_p1_m2: explosion on impact while active (WeaponSpecialExplodeOnImpactCooldown).
    const { damage, stagger, cleave } = matrices("powermaul_2h_p1_m2");
    const area = only(damage, "area");
    assert.ok(area.weapons[0].actions.length > 0);
    const score = scoreBreakpointRelevance(area as never)!;
    assert.notEqual(entry(score.breakdown, "One-shot Poxwalker body").best_htk, null);
    // Cleave: the close-zone explosion hits all 6 targets with no hit-mass budget and kills 2.
    const heavyCleave = entry(scoreCleaveRelevance(only(cleave, "area") as never)!.breakdown, "Heavy kills 3+ in mixed horde");
    assert.equal(heavyCleave.best_killed, 2);
    assert.equal(entry(scoreStaggerRelevance(only(stagger, "area") as never)!.breakdown, "Stagger Scab Rager").best_tier, "explosion");

    // Head checks: even if an area hit were evaluated on the head, the rule rejects it.
    const onHead = (strip: boolean) => {
      const m = only(damage, "area", strip) as unknown as { weapons: Array<{ actions: Array<{ scenarios: Record<string, { breeds: Array<{ hitZone: string }> }> }> }> };
      for (const a of m.weapons[0].actions) {
        a.scenarios = Object.fromEntries(Object.entries(a.scenarios).map(([k, s]) => [k, { breeds: s.breeds.map((b) => ({ ...b, hitZone: "head" })) }]));
      }
      return entry(scoreBreakpointRelevance(m as never)!.breakdown, "Two-hit Scab Rager head").best_htk;
    };
    assert.equal(onHead(false), null);
    assert.notEqual(onHead(true), null);
  });

  it("toggle answers elite, horde and cleave entries", () => {
    // ogryn_club_p1_m2: WeaponSpecialShovels, a fold toggle with no limit fields.
    const { damage, cleave } = matrices("ogryn_club_p1_m2");
    const score = scoreBreakpointRelevance(only(damage, "sustained") as never)!;
    assert.notEqual(entry(score.breakdown, "One-shot Poxwalker body").best_htk, null);
    assert.notEqual(entry(score.breakdown, "Two-hit Scab Rager head").best_htk, null);
    assert.equal(entry(scoreCleaveRelevance(only(cleave, "sustained") as never)!.breakdown, "Heavy kills 3+ in mixed horde").best_killed, 1);
  });
});
