import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "./load.js";
import {
  BOT_BUILD_SLUGS,
  DEFAULT_BETTERBOTS_PROFILE_PATH,
  DEFAULT_BOT_BUILD_DIR,
  DEFAULT_BOT_WEAPON_EXPORT_PATH,
  generateBetterBotsArtifacts,
  loadBetterBotsProfileTemplates,
  parseBetterBotsProfileTemplates,
} from "./betterbots-sync.js";

const FIXED_GENERATED_AT = "2026-04-22T00:00:00.000Z";
const HAS_BETTERBOTS = existsSync(DEFAULT_BETTERBOTS_PROFILE_PATH);

function normalizeGeneratedBuildFields(value: unknown): unknown {
  const build = structuredClone(value) as {
    provenance?: {
      scraped_at?: string;
    };
  };
  if (build.provenance) {
    build.provenance.scraped_at = FIXED_GENERATED_AT;
  }
  return build;
}

describe("parseBetterBotsProfileTemplates", () => {
  it("extracts profile tables, loadouts, talents, gestalts, and overrides", () => {
    const profiles = parseBetterBotsProfileTemplates(`
      local DEFAULT_PROFILE_TEMPLATES = {
        veteran = {
          archetype = "veteran",
          loadout = {
            slot_primary = "content/items/weapons/player/melee/chainsword_p1_m1",
            slot_secondary = "content/items/weapons/player/ranged/lasgun_p3_m2",
          },
          bot_gestalts = {
            melee = "linesman",
            ranged = "killshot",
          },
          curios = {
            {
              name = "Blessed Bullet",
              traits = {
                { id = "gadget_innate_toughness_increase", rarity = 4 },
                { id = "gadget_cooldown_reduction", rarity = 4 },
              },
            },
          },
          talents = {
            veteran_combat_ability_stagger_nearby_enemies = 1,
            veteran_improved_tag = 1,
          },
          weapon_overrides = {
            slot_primary = {
              traits = {
                {
                  id = "content/items/traits/bespoke_ogryn_club_p2/staggered_targets_receive_increased_damage_debuff",
                  rarity = 4,
                  value = 1,
                },
              },
              perks = {
                { id = "content/items/perks/melee_common/wield_increase_super_armor_damage", rarity = 4 },
              },
            },
          },
        },
      }
    `);

    assert.deepEqual(Object.keys(profiles), ["veteran"]);
    assert.equal(profiles.veteran.className, "veteran");
    assert.equal(profiles.veteran.loadout.melee, "content/items/weapons/player/melee/chainsword_p1_m1");
    assert.equal(profiles.veteran.loadout.ranged, "content/items/weapons/player/ranged/lasgun_p3_m2");
    assert.equal(profiles.veteran.botGestalts.melee, "linesman");
    assert.equal(profiles.veteran.botGestalts.ranged, "killshot");
    assert.equal(profiles.veteran.curios[0]?.name, "Blessed Bullet");
    assert.equal(profiles.veteran.curios[0]?.traits[0]?.id, "gadget_innate_toughness_increase");
    assert.equal(profiles.veteran.curios[0]?.traits[1]?.id, "gadget_cooldown_reduction");
    assert.deepEqual(profiles.veteran.talents, [
      "veteran_combat_ability_stagger_nearby_enemies",
      "veteran_improved_tag",
    ]);
    assert.equal(
      profiles.veteran.weaponOverrides.melee?.traits?.[0]?.id,
      "content/items/traits/bespoke_ogryn_club_p2/staggered_targets_receive_increased_damage_debuff",
    );
    assert.equal(
      profiles.veteran.weaponOverrides.melee?.perks?.[0]?.id,
      "content/items/perks/melee_common/wield_increase_super_armor_damage",
    );
  });

  it("expands BetterBots helper calls for weapon overrides and curio gadget metadata", () => {
    const profiles = parseBetterBotsProfileTemplates(`
      local M = {}
      local BLESSED_BULLET_GADGET_ID = "content/items/gadgets/defensive_gadget_11"
      local BLESSED_BULLET_DISPLAY_NAME = "Blessed Bullet (Reliquary)"

      local function _trait_id(family, effect_name)
        return "content/items/traits/bespoke_" .. family .. "/" .. effect_name
      end

      local function _perk_id(category, perk_name)
        return "content/items/perks/" .. category .. "/" .. perk_name
      end

      local function _trait_override(id)
        return {
          id = id,
          rarity = 4,
          value = 1,
        }
      end

      local function _perk_override(id)
        return {
          id = id,
          rarity = 4,
          value = 1,
        }
      end

      local function _curio_entry(name, master_item_id, traits, perks)
        return {
          name = name,
          master_item_id = master_item_id,
          traits = traits,
          perks = perks,
        }
      end

      local function _default_curio_entry()
        return _curio_entry(BLESSED_BULLET_DISPLAY_NAME, BLESSED_BULLET_GADGET_ID, {
          _trait_override("content/items/traits/gadget_inate_trait/trait_inate_gadget_toughness"),
        }, {
          _perk_override(_perk_id("gadget_common", "trait_gadget_cooldown")),
        })
      end

      M.DEFAULT_PROFILE_TEMPLATES = {
        veteran = {
          archetype = "veteran",
          loadout = {
            slot_primary = "content/items/weapons/player/melee/chainsword_p1_m1",
            slot_secondary = "content/items/weapons/player/ranged/lasgun_p3_m2",
          },
          bot_gestalts = {
            melee = "linesman",
            ranged = "killshot",
          },
          curios = {
            _default_curio_entry(),
            _curio_entry("Laurel of the Just (Reliquary)", "content/items/gadgets/defensive_gadget_16", {
              _trait_override("content/items/traits/gadget_inate_trait/trait_inate_gadget_health_segment"),
            }, {
              _perk_override(_perk_id("gadget_common", "trait_gadget_dr_vs_gunners")),
            }),
          },
          talents = {
            veteran_combat_ability_stagger_nearby_enemies = 1,
          },
          weapon_overrides = {
            slot_primary = {
              traits = {
                _trait_override(_trait_id("chainsword_p1", "bleed_on_activated_hit")),
              },
              perks = {
                _perk_override(_perk_id("melee_common", "wield_increase_armored_damage")),
              },
            },
          },
        },
      }

      return M
    `);

    const [defaultCurio, laurel] = profiles.veteran.curios;
    assert.equal(defaultCurio?.name, "Blessed Bullet (Reliquary)");
    assert.equal(defaultCurio?.masterItemId, "content/items/gadgets/defensive_gadget_11");
    assert.deepEqual(
      [defaultCurio?.traits[0]?.id, defaultCurio?.perks[0]?.id],
      [
        "content/items/traits/gadget_inate_trait/trait_inate_gadget_toughness",
        "content/items/perks/gadget_common/trait_gadget_cooldown",
      ],
      "a helper returning another helper call expands to the curio table",
    );
    assert.equal(laurel?.masterItemId, "content/items/gadgets/defensive_gadget_16");
    assert.equal(laurel?.perks[0]?.id, "content/items/perks/gadget_common/trait_gadget_dr_vs_gunners");
    assert.equal(
      profiles.veteran.weaponOverrides.melee?.traits?.[0]?.id,
      "content/items/traits/bespoke_chainsword_p1/bleed_on_activated_hit",
    );
    assert.equal(
      profiles.veteran.weaponOverrides.melee?.perks?.[0]?.id,
      "content/items/perks/melee_common/wield_increase_armored_damage",
    );
  });
});

describe("generateBetterBotsArtifacts", () => {
  it("resolves item ids through the catalog trait map when the id and template names differ", () => {
    const profiles = parseBetterBotsProfileTemplates(`
      local DEFAULT_PROFILE_TEMPLATES = {
        zealot = {
          archetype = "zealot",
          loadout = {
            slot_primary = "content/items/weapons/player/melee/thunderhammer_2h_p1_m1",
            slot_secondary = "content/items/weapons/player/ranged/flamer_p1_m1",
          },
          bot_gestalts = {
            melee = "linesman",
            ranged = "killshot",
          },
          weapon_overrides = {
            slot_primary = {
              traits = {
                {
                  id = "content/items/traits/bespoke_thunderhammer_2h_p1/power_bonus_based_on_charge_time",
                  rarity = 4,
                  value = 1,
                },
              },
              perks = {
                {
                  id = "content/items/perks/melee_common/wield_increase_elite_enemy_damage",
                  rarity = 4,
                  value = 1,
                },
              },
            },
            slot_secondary = {
              traits = {
                {
                  id = "content/items/traits/bespoke_flamer_p1/armor_rending_from_dot_burning",
                  rarity = 4,
                  value = 1,
                },
              },
              perks = {
                {
                  id = "content/items/perks/ranged_common/wield_increase_elite_enemy_damage",
                  rarity = 4,
                  value = 1,
                },
              },
            },
          },
          curios = {
            {
              name = "Blessed Bullet (Reliquary)",
              traits = {
                { id = "content/items/traits/gadget_inate_trait/trait_inate_gadget_toughness", rarity = 4 },
              },
              perks = {
                { id = "content/items/perks/gadget_common/trait_gadget_cooldown", rarity = 4 },
              },
            },
          },
          talents = {
            zealot_bolstering_prayer = 1,
            zealot_throwing_knives = 1,
            zealot_toughness_damage_reduction_coherency_improved = 1,
            zealot_martyrdom = 1,
          },
        },
      }
    `);

    const artifacts = generateBetterBotsArtifacts(profiles, { generatedAt: FIXED_GENERATED_AT });
    const zealotBuild = artifacts.builds["bot-zealot"];
    const melee = zealotBuild.weapons.find((weapon) => weapon.slot === "melee");
    const ranged = zealotBuild.weapons.find((weapon) => weapon.slot === "ranged");

    assert.equal(
      melee?.blessings[0]?.canonical_entity_id,
      "shared.name_family.blessing.thunderous",
      "power_bonus_based_on_charge_time is the windup_increases_power template",
    );
    assert.equal(melee?.perks[0]?.canonical_entity_id, "shared.weapon_perk.melee.weapon_trait_increase_damage_elites");
    assert.equal(ranged?.blessings[0]?.canonical_entity_id, "shared.name_family.blessing.penetrating_flame");
    assert.equal(
      ranged?.perks[0]?.canonical_entity_id,
      "shared.weapon_perk.ranged.weapon_trait_ranged_increase_damage_elites",
    );
    assert.deepEqual(
      zealotBuild.curios[0]?.perks.map((perk) => perk.canonical_entity_id),
      ["shared.gadget_trait.gadget_innate_toughness_increase", "shared.gadget_trait.gadget_cooldown_reduction"],
      "curio traits and perks both resolve, innate trait first",
    );
  });

  it("resolves trait templates whose HB entity carries the _parent buff name", () => {
    const profiles = parseBetterBotsProfileTemplates(`
      local DEFAULT_PROFILE_TEMPLATES = {
        adamant = {
          archetype = "adamant",
          loadout = {
            slot_primary = "content/items/weapons/player/melee/powermaul_p2_m1",
            slot_secondary = "content/items/weapons/player/ranged/shotgun_p4_m1",
          },
          bot_gestalts = {
            melee = "linesman",
            ranged = "killshot",
          },
          weapon_overrides = {
            slot_primary = {
              traits = {
                {
                  id = "content/items/traits/bespoke_powermaul_p2/power_bonus_on_same_enemy_attacks",
                  rarity = 4,
                  value = 1,
                },
              },
            },
          },
          talents = {
            adamant_charge = 1,
            adamant_shock_mine = 1,
            adamant_damage_vs_staggered_aura = 1,
            adamant_forceful = 1,
          },
        },
      }
    `);

    const artifacts = generateBetterBotsArtifacts(profiles, { generatedAt: FIXED_GENERATED_AT });
    const melee = artifacts.builds["bot-adamant"].weapons.find((weapon) => weapon.slot === "melee");
    assert.equal(melee?.blessings[0]?.canonical_entity_id, "shared.name_family.blessing.relentless_strikes");
  });

  it("slots Sister ability choices by talent_slots and fills the rest from base talents", () => {
    const sister = (talentSlots: string, talents: string) => `
      {
        archetype = "dauntless",
        loadout = {
          slot_primary = "content/items/weapons/player/melee/maul_2h_p1_m1",
          slot_secondary = "content/items/weapons/player/ranged/meltagun_p1_m1",
        },
        bot_gestalts = { melee = "linesman", ranged = "killshot" },
        talent_slots = { ${talentSlots} },
        talents = { ${talents} },
      }`;
    const profiles = parseBetterBotsProfileTemplates(`
      local DEFAULT_PROFILE_TEMPLATES = {
        dauntless_banner = ${sister(
          `dauntless_ability_banner = "slot_combat_ability", dauntless_ability_holy_grenade = "slot_grenade_ability"`,
          "dauntless_ability_banner = 1, dauntless_ability_holy_grenade = 1",
        )},
        dauntless_prayer = ${sister(`dauntless_ability_prayer = "slot_combat_ability"`, "dauntless_ability_prayer = 1")},
      }
    `);

    const { builds } = generateBetterBotsArtifacts(profiles, { generatedAt: FIXED_GENERATED_AT });
    const slots = (slug: string) => [builds[slug].ability, builds[slug].blitz, builds[slug].aura]
      .map((selection) => selection?.canonical_entity_id);
    assert.deepEqual(slots("bot-dauntless-banner"), [
      "sister_novitiate.ability.dauntless_ability_banner",
      "sister_novitiate.ability.dauntless_ability_holy_grenade",
      "sister_novitiate.aura.dauntless_aura_base_02",
    ], "talent_slots puts the holy grenade in the blitz slot; the aura is a base talent");
    assert.deepEqual(slots("bot-dauntless-prayer"), [
      "sister_novitiate.ability.dauntless_ability_prayer",
      "sister_novitiate.ability.dauntless_dummy_grenade_ability_pool",
      "sister_novitiate.aura.dauntless_aura_base_02",
    ], "an empty blitz slot gets the archetype's base grenade talent");
  });

  it("keeps checked-in bot artifacts in sync with BetterBots when the repo is present", { skip: !HAS_BETTERBOTS }, () => {
    const profiles = loadBetterBotsProfileTemplates(DEFAULT_BETTERBOTS_PROFILE_PATH);
    const artifacts = generateBetterBotsArtifacts(profiles, { generatedAt: FIXED_GENERATED_AT });

    const checkedInExport = JSON.parse(readFileSync(DEFAULT_BOT_WEAPON_EXPORT_PATH, "utf8")) as Record<string, unknown>;
    checkedInExport.generated_at = FIXED_GENERATED_AT;
    assert.deepEqual(artifacts.weaponExport, checkedInExport);
    assert.deepEqual(Object.keys(artifacts.builds).sort(), [...BOT_BUILD_SLUGS].sort(), "BOT_BUILD_SLUGS matches BetterBots templates");

    for (const slug of BOT_BUILD_SLUGS) {
      const checkedInBuild = normalizeGeneratedBuildFields(
        JSON.parse(readFileSync(join(DEFAULT_BOT_BUILD_DIR, `${slug}.json`), "utf8")),
      );
      assert.deepEqual(normalizeGeneratedBuildFields(artifacts.builds[slug]), checkedInBuild, `drift for ${slug}`);
    }
  });
});

describe("betterbots sync paths", () => {
  it("keeps the expected repo-relative BetterBots source contract", () => {
    assert.equal(
      DEFAULT_BETTERBOTS_PROFILE_PATH,
      join(REPO_ROOT, "..", "BetterBots", "scripts", "mods", "BetterBots", "bot_profile_templates.lua"),
    );
  });
});
