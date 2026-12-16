import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { loadJsonFile, REPO_ROOT } from "./load.js";
import {
  buildToUserProfile,
  loadProfileExportContext,
  mergeUserProfile,
  profileIdFromPath,
  type CanonicalBuild,
} from "./betterbots-user-profile.js";

const ctx = loadProfileExportContext();
const SQUAD_LEADER = join(REPO_ROOT, "data", "builds", "28-veteran-squad-leader.json");

describe("buildToUserProfile", () => {
  it("maps a veteran build to item ids and talent tree names", () => {
    const build = loadJsonFile(SQUAD_LEADER) as CanonicalBuild;
    const { profile, warnings } = buildToUserProfile(build, { id: profileIdFromPath(SQUAD_LEADER) }, ctx);

    assert.equal(profile.id, "veteran_squad_leader");
    assert.equal(profile.class, "veteran");
    assert.equal(profile.weapons.melee.id, "content/items/weapons/player/melee/powersword_p1_m2");
    assert.deepEqual(profile.weapons.melee.blessings, [
      "content/items/traits/bespoke_powersword_p1/extended_activation_duration_on_chained_attacks",
      "content/items/traits/bespoke_powersword_p1/infinite_melee_cleave_on_weakspot_kill",
    ]);
    assert.deepEqual(profile.weapons.ranged.blessings, [
      "content/items/traits/bespoke_plasmagun_p1/power_bonus_scaled_on_heat",
      "content/items/traits/bespoke_plasmagun_p1/crit_chance_scaled_on_heat",
    ]);
    assert.deepEqual(profile.weapons.melee.perks, [
      "content/items/perks/melee_common/wield_increase_super_armor_damage",
      "content/items/perks/melee_common/wield_increase_elite_enemy_damage",
    ]);
    // Generic stat nodes land on the veteran tree's numbered copies.
    assert.ok(profile.talents.includes("base_toughness_node_buff_medium_2"));
    assert.ok(profile.talents.includes("base_melee_damage_node_buff_high_2"));
    assert.ok(profile.talents.includes("veteran_improved_tag"));
    assert.ok(profile.talents.includes("veteran_combat_ability_stagger_nearby_enemies"));
    assert.ok(!profile.talents.some((name) => name.includes(".")));
    assert.equal(profile.talent_slots, undefined);
    assert.ok(warnings.some((warning) => warning.startsWith("curios are not exported")));
  });

  it("rejects disconnected legacy builds rather than writing a profile the mod skips", () => {
    const build = loadJsonFile(join(REPO_ROOT, "data/builds/07-zealot-hammer-flamer.json")) as CanonicalBuild;
    assert.throws(() => buildToUserProfile(build, { id: "hammer" }, ctx), /not connected.*zealot_martyrdom/);
  });

  it("connects the published Zealot knife build through both melee stat nodes", () => {
    const build = loadJsonFile(join(REPO_ROOT, "data/builds/05-zealot-meta-havoc40.json")) as CanonicalBuild;
    const { profile } = buildToUserProfile(build, { id: "knives" }, ctx);
    assert.ok(profile.talents.includes("zealot_throwing_knives"));
    assert.ok(profile.talents.includes("zealot_bolstering_prayer"));
    assert.equal(new Set(profile.talents).size, 30);
  });

  it("gives a Sisters ability-choice blitz its grenade slot", () => {
    const build: CanonicalBuild = {
      class: { canonical_entity_id: "shared.class.dauntless", resolution_status: "resolved" },
      ability: { canonical_entity_id: "sister_novitiate.ability.dauntless_ability_banner", resolution_status: "resolved" },
      blitz: { canonical_entity_id: "sister_novitiate.ability.dauntless_ability_whip", resolution_status: "resolved" },
      weapons: [
        { slot: "melee", name: { canonical_entity_id: "shared.weapon.powersword_p1_m2", resolution_status: "resolved" } },
        { slot: "ranged", name: { canonical_entity_id: "shared.weapon.plasmagun_p1_m1", resolution_status: "resolved" } },
      ],
    };

    const { profile } = buildToUserProfile(build, { id: "banner" }, ctx);

    assert.equal(profile.class, "dauntless");
    assert.deepEqual(profile.talent_slots, {
      dauntless_ability_banner: "slot_combat_ability",
      dauntless_ability_whip: "slot_grenade_ability",
    });
  });

  it("rejects a build without a resolved ranged weapon", () => {
    const build: CanonicalBuild = {
      class: { canonical_entity_id: "shared.class.veteran", resolution_status: "resolved" },
      weapons: [{ slot: "melee", name: { canonical_entity_id: "shared.weapon.powersword_p1_m2", resolution_status: "resolved" } }],
    };

    assert.throws(() => buildToUserProfile(build, { id: "x" }, ctx), /no ranged weapon/);
  });
});

describe("mergeUserProfile", () => {
  const profile = {
    id: "a",
    name: "A",
    class: "veteran",
    weapons: { melee: { id: "m" }, ranged: { id: "r" } },
    talents: [],
  };

  it("replaces a profile with the same id and keeps the others", () => {
    const merged = mergeUserProfile({ version: 1, profiles: [{ id: "a", name: "old" }, { id: "b" }] }, profile);

    assert.deepEqual(merged.profiles, [profile, { id: "b" }]);
  });

  it("refuses a file of another format", () => {
    assert.throws(() => mergeUserProfile({ version: 2, profiles: [] }, profile), /version 1/);
  });
});
