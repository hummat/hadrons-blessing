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

  it("reports a loc key the game could not localize and an entity the dump lacks", () => {
    const entities = [
      entity("skitarii.ability.cryptic_chordclaw", "ability", "cryptic_chordclaw"),
      entity("shared.weapon.galvanic_rifle_p1_m1", "weapon", "galvanic_rifle_p1_m1"),
    ];

    const result = run(entities);

    assert.deepEqual(entities.map((e) => e.ui_name), [null, null]);
    assert.deepEqual(result.unresolved, [
      { id: "skitarii.ability.cryptic_chordclaw", reason: "missing_localization" },
      { id: "shared.weapon.galvanic_rifle_p1_m1", reason: "no_catalog_item" },
    ]);
    assert.equal(result.stats["skitarii/ability"].unresolved, 1);
    assert.equal(result.changedIds.size, 0);
  });

  it("keeps an existing ui_name and reports the differing dump name as a conflict", () => {
    const talent = entity("zealot.talent.zealot_fanatic_rage", "talent", "zealot_fanatic_rage", "Fanatic Rage");

    const result = run([talent]);

    assert.equal(talent.ui_name, "Fanatic Rage");
    assert.equal(talent.loc_key, "loc_talent_zealot_fanatic_rage");
    assert.deepEqual(result.conflicts, [
      { id: "zealot.talent.zealot_fanatic_rage", ui_name: "Fanatic Rage", dump_name: "Blazing Piety" },
    ]);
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
});
