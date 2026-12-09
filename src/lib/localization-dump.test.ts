import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { applyLocalizationDump, LocDumpIndex, type LocDump, type LocEntity } from "./localization-dump.js";

const BLESSING_ITEM = "content/items/traits/bespoke_arc_rifle_p1/ammo_refill_from_reserve_on_crit";
const BLESSING_TRAIT = "weapon_trait_bespoke_arc_rifle_p1_ammo_from_reserve_on_crit";

function entity(id: string, kind: string, internalName: string | null, uiName: string | null = null): LocEntity {
  return { id, kind, domain: id.split(".")[0], internal_name: internalName, loc_key: null, ui_name: uiName };
}

const dump: LocDump = {
  language: "en",
  talents: {
    cryptic_discharge: {
      display_name_key: "loc_talent_cryptic_discharge",
      display_name: "Discharge",
      description_key: "loc_talent_cryptic_discharge_desc",
      description: "Deal {damage:%s} damage.",
    },
    cryptic_chordclaw: { display_name_key: "loc_talent_cryptic_chordclaw", display_name: null },
    zealot_fanatic_rage: { display_name_key: "loc_talent_zealot_fanatic_rage", display_name: "Blazing Piety" },
    broker_stimm_celerity_2: {
      display_name_key: "loc_talent_broker_stimm_celerity_a",
      display_name: "Spur {tier:%s}",
      format_values: { tier: "II" },
    },
  },
  items: {
    // The item's own display_name differs from the lore parts HB names weapons by.
    "content/items/weapons/player/melee/powermaul_p2_m1": {
      display_name_key: "loc_powermaul_p2_m1",
      display_name: "Mk III Branx Pattern Arbites Shock Maul",
      weapon_family: "Arbites Shock Maul",
      weapon_pattern: "Branx",
      weapon_mark: "Mk III",
    },
    // An unfinished mark: the game ships its template code as pattern and mark.
    "content/items/weapons/player/melee/combatsword_p4_m2": {
      display_name_key: "loc_combatsword_p4_m2",
      display_name: "Combat Sword Pattern 4 Mark 2",
      weapon_family: "Combat Sword",
      weapon_pattern: "P4",
      weapon_mark: "M2",
    },
    // No `trait` field: the blessing must be found through the item-trait map.
    [BLESSING_ITEM]: {
      display_name_key: "loc_trait_bespoke_ammo_refill_from_reserve_on_crit",
      display_name: "Overflow",
    },
  },
};

function run(entities: LocEntity[]) {
  const index = new LocDumpIndex(dump, new Map([[BLESSING_ITEM, BLESSING_TRAIT]]));
  const edges = [{ type: "instance_of", from_entity_id: `shared.weapon_trait.${BLESSING_TRAIT}`, to_entity_id: "shared.name_family.blessing.overflow" }];
  return applyLocalizationDump(entities, edges, index);
}

describe("applyLocalizationDump", () => {
  it("names a talent, a weapon and a blessing family; the blessing itself gets only its loc key", () => {
    const entities = [
      entity("skitarii.ability.cryptic_discharge", "ability", "cryptic_discharge"),
      entity("hive_scum.talent.broker_stimm_celerity_2", "talent", "broker_stimm_celerity_2"),
      entity("shared.weapon.powermaul_p2_m1", "weapon", "powermaul_p2_m1"),
      entity(`shared.weapon_trait.${BLESSING_TRAIT}`, "weapon_trait", BLESSING_TRAIT),
      entity("shared.name_family.blessing.overflow", "name_family", null),
    ];

    const result = run(entities);

    assert.deepEqual(
      entities.map((e) => [e.ui_name, e.loc_key]),
      [
        ["Discharge", "loc_talent_cryptic_discharge"],
        ["Spur II", "loc_talent_broker_stimm_celerity_a"],
        ["Branx Mk III Arbites Shock Maul", "loc_powermaul_p2_m1"],
        [null, "loc_trait_bespoke_ammo_refill_from_reserve_on_crit"],
        ["Overflow", "loc_trait_bespoke_ammo_refill_from_reserve_on_crit"],
      ],
    );
    assert.equal(result.changedIds.size, 5);
    assert.deepEqual(result.unresolved, []);
  });

  it("reports a loc key the game could not localize, an unfinished weapon mark and an entity the dump lacks", () => {
    const entities = [
      entity("skitarii.ability.cryptic_chordclaw", "ability", "cryptic_chordclaw"),
      entity("shared.weapon.combatsword_p4_m2", "weapon", "combatsword_p4_m2"),
      entity("shared.weapon.galvanic_rifle_p1_m1", "weapon", "galvanic_rifle_p1_m1"),
    ];

    const result = run(entities);

    assert.deepEqual(entities.map((e) => e.ui_name), [null, null, null]);
    assert.deepEqual(result.unresolved, [
      { id: "skitarii.ability.cryptic_chordclaw", reason: "missing_localization" },
      { id: "shared.weapon.combatsword_p4_m2", reason: "placeholder_text" },
      { id: "shared.weapon.galvanic_rifle_p1_m1", reason: "no_catalog_item" },
    ]);
    assert.equal(result.stats["skitarii/ability"].unresolved, 1);
    assert.equal(result.changedIds.size, 0);
  });

  it("replaces an existing ui_name with the dump name and reports the rename", () => {
    const talent = entity("zealot.talent.zealot_fanatic_rage", "talent", "zealot_fanatic_rage", "Fanatic Rage");

    const result = run([talent]);

    assert.equal(talent.ui_name, "Blazing Piety");
    assert.equal(talent.loc_key, "loc_talent_zealot_fanatic_rage");
    assert.deepEqual(result.renamed, [
      { id: "zealot.talent.zealot_fanatic_rage", previous: "Fanatic Rage", ui_name: "Blazing Piety" },
    ]);
  });

  it("lets a renamed entity free its old name for the entity the dump gives it to", () => {
    const family = entity("shared.name_family.blessing.overflow", "name_family", null);
    const talent = entity("zealot.talent.zealot_fanatic_rage", "talent", "zealot_fanatic_rage", "Overflow");

    const result = run([entity(`shared.weapon_trait.${BLESSING_TRAIT}`, "weapon_trait", BLESSING_TRAIT), family, talent]);

    assert.deepEqual([family.ui_name, talent.ui_name], ["Overflow", "Blazing Piety"]);
    assert.deepEqual(result.duplicates, []);
  });

  it("reports a name another entity already carries instead of setting it", () => {
    const family = entity("shared.name_family.blessing.overflow", "name_family", null);
    const namesake = entity("shared.name_family.blessing.ammo_refill", "name_family", null, "overflow");

    const result = run([entity(`shared.weapon_trait.${BLESSING_TRAIT}`, "weapon_trait", BLESSING_TRAIT), family, namesake]);

    assert.equal(family.ui_name, null);
    assert.equal(family.loc_key, null);
    assert.deepEqual(result.duplicates, [
      { id: "shared.name_family.blessing.overflow", name: "Overflow", other_ids: ["shared.name_family.blessing.ammo_refill"] },
    ]);
    assert.deepEqual(result.unresolved, [{ id: "shared.name_family.blessing.overflow", reason: "duplicate_name" }]);
  });

  it("leaves a family whose blessings differ in name unnamed and names it per weapon family", () => {
    const knife = "weapon_trait_bespoke_combatknife_p1_bleed_on_crit";
    const shotgun = "weapon_trait_bespoke_shotgun_p1_bleed_on_crit";
    const splitDump: LocDump = {
      language: "en",
      talents: {},
      items: {
        "content/items/traits/bespoke_combatknife_p1/bleed_on_crit": {
          display_name_key: "loc_trait_bespoke_bleed_on_crit_melee", display_name: "Flesh Tearer", trait: knife,
        },
        "content/items/traits/bespoke_shotgun_p1/bleed_on_crit": {
          display_name_key: "loc_trait_bespoke_bleed_on_crit_ranged", display_name: "Flechette", trait: shotgun,
        },
      },
    };
    const family = entity("shared.name_family.blessing.bleed_on_crit", "name_family", null);
    const result = applyLocalizationDump(
      [
        entity(`shared.weapon_trait.${knife}`, "weapon_trait", knife),
        entity(`shared.weapon_trait.${shotgun}`, "weapon_trait", shotgun),
        entity("shared.weapon.combatknife_p1_m1", "weapon", "combatknife_p1_m1"),
        entity("shared.weapon.shotgun_p1_m1", "weapon", "shotgun_p1_m1"),
        family,
      ],
      [knife, shotgun].map((trait) => ({ type: "instance_of", from_entity_id: `shared.weapon_trait.${trait}`, to_entity_id: family.id })),
      new LocDumpIndex(splitDump, new Map()),
    );

    assert.equal(family.ui_name, null);
    assert.deepEqual(result.unresolved.filter((entry) => entry.id === family.id), [{ id: family.id, reason: "ambiguous" }]);
    assert.deepEqual(result.scopedNames, [
      { id: family.id, name: "Flesh Tearer", locKey: "loc_trait_bespoke_bleed_on_crit_melee", scope: { key: "weapon_family", value: "combatknife_p1" } },
      { id: family.id, name: "Flechette", locKey: "loc_trait_bespoke_bleed_on_crit_ranged", scope: { key: "weapon_family", value: "shotgun_p1" } },
    ]);
  });

  it("drops a split family's ui_name that none of its blessings carry", () => {
    const thrust = "weapon_trait_bespoke_combataxe_p1_thrust";
    const pinpoint = "weapon_trait_bespoke_ogryn_gauntlet_p1_pinpoint";
    const splitDump: LocDump = {
      language: "en",
      talents: {},
      items: {
        "content/items/traits/bespoke_combataxe_p1/thrust": { display_name_key: "loc_thrust", display_name: "Thrust", trait: thrust },
        "content/items/traits/bespoke_ogryn_gauntlet_p1/pinpoint": {
          display_name_key: "loc_pinpoint", display_name: "Pinpointing target", trait: pinpoint,
        },
      },
    };
    const family = entity("shared.name_family.blessing.thunderous", "name_family", null, "Thunderous");
    const result = applyLocalizationDump(
      [entity(`shared.weapon_trait.${thrust}`, "weapon_trait", thrust), entity(`shared.weapon_trait.${pinpoint}`, "weapon_trait", pinpoint), family],
      [thrust, pinpoint].map((trait) => ({ type: "instance_of", from_entity_id: `shared.weapon_trait.${trait}`, to_entity_id: family.id })),
      new LocDumpIndex(splitDump, new Map()),
    );

    assert.equal(family.ui_name, null);
    assert.deepEqual(result.renamed, [{ id: family.id, previous: "Thunderous", ui_name: null }]);
  });

  it("names a perk by its description template and scopes names shared across slots", () => {
    const perkDump: LocDump = {
      language: "en",
      talents: {},
      items: {
        "content/items/perks/melee_common/wield_increase_finesse_modifier": {
          display_name_key: null, display_name: null, trait: "weapon_trait_increase_finesse",
          description_key: "loc_melee_finesse_desc", description: "{finesse_modifier:%s} Finesse",
        },
        "content/items/perks/ranged_common/wield_increase_finesse_modifier": {
          display_name_key: null, display_name: null, trait: "weapon_trait_ranged_increase_finesse",
          description_key: "loc_ranged_finesse_desc", description: "{finesse_modifier:%s} Finesse",
        },
        "content/items/perks/gadget_common/trait_gadget_dr_vs_bursters": {
          display_name_key: null, display_name: null, trait: "gadget_damage_reduction_vs_bombers",
          description_key: "loc_dr_vs_bursters_desc", description: "{damage_reduction:%s}  Damage Resistance (Poxbursters).",
        },
        "content/items/perks/ranged_common/wield_increase_crit_chance": {
          display_name_key: null, display_name: null, trait: "weapon_trait_ranged_increase_crit_chance",
          description_key: "loc_ranged_crit_desc", description: "Increase Ranged Critical Strike Chance by {crit_chance:%s}",
        },
      },
    };
    const perk = (id: string, internalName: string, slot: string, uiName: string | null = null): LocEntity =>
      ({ ...entity(id, id.includes("gadget") ? "gadget_trait" : "weapon_perk", internalName, uiName), attributes: { slot } });
    const melee = perk("shared.weapon_perk.melee.weapon_trait_increase_finesse", "weapon_trait_increase_finesse", "melee", "Finesse");
    const ranged = perk("shared.weapon_perk.ranged.weapon_trait_ranged_increase_finesse", "weapon_trait_ranged_increase_finesse", "ranged");
    const bursters = perk("shared.gadget_trait.gadget_damage_reduction_vs_bombers", "gadget_damage_reduction_vs_bombers", "curio", "DR vs Bombers");
    const crit = perk("shared.weapon_perk.ranged.weapon_trait_ranged_increase_crit_chance", "weapon_trait_ranged_increase_crit_chance", "ranged");
    const result = applyLocalizationDump([melee, ranged, bursters, crit], [], new LocDumpIndex(perkDump, new Map()));

    assert.deepEqual([bursters.ui_name, bursters.loc_key], ["Damage Resistance (Poxbursters)", "loc_dr_vs_bursters_desc"]);
    assert.equal(crit.ui_name, "Increase Ranged Critical Strike Chance by");
    assert.deepEqual([melee.ui_name, ranged.ui_name], [null, null]);
    assert.deepEqual([melee.loc_key, ranged.loc_key], ["loc_melee_finesse_desc", "loc_ranged_finesse_desc"]);
    assert.deepEqual(result.scopedNames, [
      { id: melee.id, name: "Finesse", locKey: "loc_melee_finesse_desc", scope: { key: "slot", value: "melee" } },
      { id: ranged.id, name: "Finesse", locKey: "loc_ranged_finesse_desc", scope: { key: "slot", value: "ranged" } },
    ]);
    assert.deepEqual(result.duplicates, []);
    assert.deepEqual(result.renamed, [
      { id: melee.id, previous: "Finesse", ui_name: null },
      { id: bursters.id, previous: "DR vs Bombers", ui_name: "Damage Resistance (Poxbursters)" },
    ]);
  });

  it("reports a name two perks of one slot share as a duplicate instead of scoping it", () => {
    const sameSlotDump: LocDump = {
      language: "en",
      talents: {},
      items: {
        "content/items/perks/melee_common/a": { display_name_key: null, description_key: "loc_a_desc", description: "{x:%s} Finesse", trait: "trait_a" },
        "content/items/perks/melee_common/b": { display_name_key: null, description_key: "loc_b_desc", description: "{x:%s} Finesse", trait: "trait_b" },
      },
    };
    const a = { ...entity("shared.weapon_perk.melee.trait_a", "weapon_perk", "trait_a"), attributes: { slot: "melee" } };
    const b = { ...entity("shared.weapon_perk.melee.trait_b", "weapon_perk", "trait_b"), attributes: { slot: "melee" } };
    const result = applyLocalizationDump([a, b], [], new LocDumpIndex(sameSlotDump, new Map()));

    assert.deepEqual(result.scopedNames, []);
    assert.deepEqual(result.duplicates.map((duplicate) => duplicate.id), [a.id, b.id]);
    assert.deepEqual([a.ui_name, b.ui_name], [null, null]);
  });
});
