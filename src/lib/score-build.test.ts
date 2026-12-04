import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync, readdirSync } from "node:fs";
import { parsePerkString, scorePerk, scoreWeaponPerks, scoreBlessings, scoreCurios, generateScorecard } from "./score-build.js";
import { analyzeBuild, loadIndex } from "./synergy-model.js";
import { loadCalculatorData, computeBreakpoints } from "./damage-calculator.js";
import { computeSurvivability } from "./toughness-calculator.js";

describe("parsePerkString", () => {
  it("parses percentage range perk", () => {
    const result = parsePerkString("10-25% Damage (Flak Armoured)");
    assert.deepEqual(result, { min: 0.10, max: 0.25, name: "Damage (Flak Armoured)" });
  });

  it("parses plus-prefixed perk", () => {
    const result = parsePerkString("+1-2 Stamina");
    assert.deepEqual(result, { min: 1, max: 2, name: "Stamina" });
  });

  it("parses single-value perk", () => {
    const result = parsePerkString("+5% Toughness");
    assert.deepEqual(result, { min: 0.05, max: 0.05, name: "Toughness" });
  });

  it("parses single-value without plus prefix", () => {
    const result = parsePerkString("25% Damage (Flak Armoured)");
    assert.deepEqual(result, { min: 0.25, max: 0.25, name: "Damage (Flak Armoured)" });
  });

  it("returns null for unparseable string", () => {
    const result = parsePerkString("Some random text");
    assert.equal(result, null);
  });
});

describe("scorePerk", () => {
  it("returns tier 4 for max value match", () => {
    const result = scorePerk("Damage (Flak Armoured)", 0.25, "melee");
    assert.equal(result.tier, 4);
  });

  it("returns tier 1 for min value match", () => {
    const result = scorePerk("Damage (Flak Armoured)", 0.10, "melee");
    assert.equal(result.tier, 1);
  });

  it("returns tier 2 for second-tier value", () => {
    const result = scorePerk("Damage (Flak Armoured)", 0.15, "melee");
    assert.equal(result.tier, 2);
  });

  it("returns tier 3 for third-tier value", () => {
    const result = scorePerk("Damage (Flak Armoured)", 0.20, "melee");
    assert.equal(result.tier, 3);
  });

  it("returns null for unknown perk", () => {
    const result = scorePerk("Nonexistent Perk", 0.10, "melee");
    assert.equal(result, null);
  });

  it("returns null for unknown slot", () => {
    const result = scorePerk("Damage (Flak Armoured)", 0.10, "banana");
    assert.equal(result, null);
  });

  it("works with ranged slot", () => {
    const result = scorePerk("Reload Speed", 0.10, "ranged");
    assert.equal(result.tier, 4);
  });

  it("works with curio slot", () => {
    const result = scorePerk("DR vs Gunners", 0.20, "curio");
    assert.equal(result.tier, 4);
  });

  it("finds nearest tier for in-between values", () => {
    // 0.12 is between T1 (0.10) and T2 (0.15), closer to T1
    const result = scorePerk("Damage (Flak Armoured)", 0.12, "melee");
    assert.equal(result.tier, 1);
  });
});

describe("scoreWeaponPerks", () => {
  it("scores a weapon with T4 perks as 5/5", () => {
    const weapon = {
      name: "Some Melee Weapon",
      perks: ["20-25% Damage (Flak Armoured)", "8-10% Damage (Elites)"],
    };
    const result = scoreWeaponPerks(weapon, "melee");
    assert.equal(result.score, 5);
    assert.equal(result.perks.length, 2);
    assert.ok(result.perks.every((p) => p.tier === 4));
  });

  it("scores a weapon with T1 perks as 2/5", () => {
    const weapon = {
      name: "Some Melee Weapon",
      perks: ["10-10% Damage (Flak Armoured)", "4-4% Damage (Elites)"],
    };
    const result = scoreWeaponPerks(weapon, "melee");
    assert.equal(result.score, 2);
    assert.ok(result.perks.every((p) => p.tier === 1));
  });

  it("scores a weapon with mixed tiers", () => {
    const weapon = {
      name: "Some Melee Weapon",
      perks: ["20-25% Damage (Flak Armoured)", "4-4% Damage (Elites)"],
    };
    const result = scoreWeaponPerks(weapon, "melee");
    // T4 + T1 = average 2.5 → score 3
    assert.equal(result.score, 3);
  });

  it("scores a weapon with no perks as 1/5", () => {
    const weapon = {
      name: "Some Melee Weapon",
      perks: [],
    };
    const result = scoreWeaponPerks(weapon, "melee");
    assert.equal(result.score, 1);
  });

  it("scores a weapon with unparseable perks as 1/5", () => {
    const weapon = {
      name: "Some Melee Weapon",
      perks: ["gibberish text"],
    };
    const result = scoreWeaponPerks(weapon, "melee");
    assert.equal(result.score, 1);
  });

  it("drops unparseable or unknown perks from the emitted perk list", () => {
    const weapon = {
      name: "Some Ranged Weapon",
      perks: ["gibberish text", "5-10% Reload Speed"],
    };
    const result = scoreWeaponPerks(weapon, "ranged");
    assert.equal(result.score, 5);
    assert.deepEqual(result.perks, [
      {
        name: "Reload Speed",
        tier: 4,
        value: 0.1,
      },
    ]);
  });
});

describe("scoreBlessings", () => {
  it("validates known blessing on known weapon", () => {
    const weapon = {
      name: "M35 Magnacore Mk II Plasma Gun",
      blessings: [{ name: "Rising Heat", description: "..." }],
    };
    const result = scoreBlessings(weapon);
    assert.equal(result.valid, true);
    assert.equal(result.blessings[0].known, true);
  });

  it("flags unknown blessing", () => {
    const weapon = {
      name: "M35 Magnacore Mk II Plasma Gun",
      blessings: [{ name: "Fake Blessing", description: "..." }],
    };
    const result = scoreBlessings(weapon);
    assert.equal(result.blessings[0].known, false);
  });

  it("returns valid=null for unknown weapon", () => {
    const weapon = {
      name: "Totally Unknown Weapon XYZ",
      blessings: [{ name: "Something", description: "..." }],
    };
    const result = scoreBlessings(weapon);
    assert.equal(result.valid, null);
    assert.deepEqual(result.blessings, []);
  });

  it("validates all blessings and sets valid=true when all known", () => {
    const weapon = {
      name: "M35 Magnacore Mk II Plasma Gun",
      blessings: [
        { name: "Rising Heat", description: "..." },
        { name: "Gets Hot!", description: "..." },
      ],
    };
    const result = scoreBlessings(weapon);
    assert.equal(result.valid, true);
    assert.equal(result.blessings.length, 2);
    assert.ok(result.blessings.every((b) => b.known === true));
  });

  it("sets valid=false when any blessing is unknown", () => {
    const weapon = {
      name: "M35 Magnacore Mk II Plasma Gun",
      blessings: [
        { name: "Rising Heat", description: "..." },
        { name: "Fake One", description: "..." },
      ],
    };
    const result = scoreBlessings(weapon);
    assert.equal(result.valid, false);
  });

  it("matches a weapon by its ground-truth ui_name", () => {
    const weapon = {
      name: "Improvised Mk I Shivs",
      blessings: [{ name: "Uncanny Strike", description: "..." }],
    };
    const result = scoreBlessings(weapon);
    assert.equal(result.valid, true);
    assert.equal(result.blessings[0].known, true);
  });

  it("includes internal name in blessing result", () => {
    const weapon = {
      name: "M35 Magnacore Mk II Plasma Gun",
      blessings: [{ name: "Rising Heat", description: "..." }],
    };
    const result = scoreBlessings(weapon);
    assert.ok(result.blessings[0].internal != null, "internal should be populated");
    assert.ok(
      result.blessings[0].internal.includes("power_bonus_scaled_on_heat"),
      `expected internal to contain power_bonus_scaled_on_heat, got ${result.blessings[0].internal}`
    );
  });

  // GL names verified against https://darktide.gameslantern.com/blessings/gets-hot;
  // traits in weapon_traits_bespoke_plasmagun_p1.lua:201,257,300 and
  // weapon_traits_bespoke_boltpistol_p1.lua:128,428 (e46b892).
  for (const [weaponName, blessingName, traitSuffix] of [
    ["boltpistol_p1_m1", "Lethal Proximity", "weapon_trait_bespoke_boltpistol_p1_close_explosion"],
    ["boltpistol_p1_m1", "Deadly Accurate", "weapon_trait_bespoke_boltpistol_p1_crit_weakspot_finesse"],
    ["plasmagun_p1_m1", "Rising Heat", "weapon_trait_bespoke_plasmagun_p1_power_bonus_scaled_on_heat"],
    ["plasmagun_p1_m1", "Gets Hot!", "weapon_trait_bespoke_plasmagun_p1_crit_chance_scaled_on_heat"],
    ["plasmagun_p1_m1", "Focused Cooling", "weapon_trait_bespoke_plasmagun_p1_reduced_overheat_on_critical_strike"],
  ]) {
    it(`maps ${blessingName} on ${weaponName} to ${traitSuffix}`, () => {
      const result = scoreBlessings({ name: weaponName, blessings: [{ name: blessingName, description: "..." }] });
      assert.equal(result.blessings[0].internal?.split(".").pop(), traitSuffix);
    });
  }

  it("matches weapon internal names through ground-truth aliases", () => {
    const weapon = {
      name: "dual_shivs_p1_m1",
      blessings: [{ name: "Uncanny Strike", description: "..." }],
    };
    const result = scoreBlessings(weapon);
    assert.equal(result.valid, true);
    assert.equal(result.blessings[0].known, true);
  });

  it("validates blessings for formerly-provisional weapons via edge derivation", () => {
    const weapon = {
      name: "Foe-Rend Mk V Ripper Gun",
      blessings: [
        { name: "Inspiring Barrage", description: "..." },
        { name: "Blaze Away", description: "..." },
      ],
    };
    const result = scoreBlessings(weapon);
    assert.notEqual(result.valid, null);
    assert.ok(result.blessings.length > 0);
  });

  it("validates blessings via edge-derived pool when scoring data lacks blessing entries", () => {
    const weapon = {
      name: "Nomanus Mk VI Electrokinetic Force Staff",
      blessings: [{ name: "Warp Nexus", description: "..." }],
    };
    const result = scoreBlessings(weapon);
    assert.equal(result.valid, true);
    assert.equal(result.blessings[0].known, true);
  });

  it("validates Tenderiser on the Ogryn combat blade via the edge-derived family pool", () => {
    const weapon = {
      name: "Branx Pattern Battle Cleaver",
      blessings: [{ name: "Tenderiser", description: "..." }],
    };
    const result = scoreBlessings(weapon, {
      canonical_entity_id: "shared.weapon.ogryn_combatblade_p1_m3",
      internal_name: "ogryn_combatblade_p1_m3",
      weapon_family: "ogryn_combatblade_p1",
      slot: "melee",
      resolution_source: "ground_truth",
    });
    assert.equal(result.valid, true);
    assert.deepEqual(result.blessings, [
      {
        name: "Tenderiser",
        known: true,
        internal: "shared.weapon_trait.weapon_trait_bespoke_ogryn_combatblade_p1_increased_power_on_weapon_special_follow_up_hits",
      },
    ]);
  });

  it("validates blessings by canonical_entity_id when available", () => {
    const weapon = {
      name: {
        raw_label: "Surge Staff",
        canonical_entity_id: "shared.weapon.forcestaff_p3_m1",
      },
      blessings: [
        {
          name: {
            raw_label: "Warp Nexus",
            canonical_entity_id: "shared.name_family.blessing.warp_nexus",
          },
          description: "...",
        },
      ],
    };
    const result = scoreBlessings(weapon);
    assert.equal(result.valid, true);
    assert.equal(result.blessings[0].known, true);
  });

  it("rejects invalid blessing for weapon via edge-derived pool", () => {
    const weapon = {
      name: "Nomanus Mk VI Electrokinetic Force Staff",
      blessings: [{ name: "Bloodthirsty", description: "..." }],
    };
    const result = scoreBlessings(weapon);
    assert.equal(result.valid, false);
    assert.equal(result.blessings[0].known, false);
  });
});

describe("scoreCurios", () => {
  it("scores optimal curio perks higher", () => {
    const curios = [
      { name: "Blessed Bullet", perks: ["+15-20% DR vs Gunners", "+4-5% Toughness"] },
    ];
    const result = scoreCurios(curios, "veteran");
    assert.ok(result.score >= 4);
  });

  it("penalizes XP/docket perks", () => {
    const curios = [
      { name: "Blessed Bullet", perks: ["+6-10% Experience", "+4-10% Ordo Dockets"] },
    ];
    const result = scoreCurios(curios, "veteran");
    assert.ok(result.score <= 2);
  });

  it("returns perk details with rating", () => {
    const curios = [
      { name: "Blessed Bullet", perks: ["+15-20% DR vs Gunners"] },
    ];
    const result = scoreCurios(curios, "veteran");
    assert.equal(result.perks.length, 1);
    assert.equal(result.perks[0].name, "DR vs Gunners");
    assert.equal(result.perks[0].rating, "optimal");
    assert.ok(result.perks[0].tier >= 1 && result.perks[0].tier <= 4);
  });

  it("rates universal_avoid perks as avoid", () => {
    const curios = [
      { name: "Blessed Bullet", perks: ["+5-20% Curio Drop Chance"] },
    ];
    const result = scoreCurios(curios, "veteran");
    assert.equal(result.perks[0].rating, "avoid");
  });

  it("rates class good perks as good", () => {
    const curios = [
      { name: "Blessed Bullet", perks: ["+6-12% Stamina Regeneration"] },
    ];
    const result = scoreCurios(curios, "veteran");
    assert.equal(result.perks[0].rating, "good");
  });

  it("rates unclassified perks as neutral", () => {
    const curios = [
      { name: "Blessed Bullet", perks: ["+1-3% Max Stamina"] },
    ];
    const result = scoreCurios(curios, "veteran");
    assert.equal(result.perks[0].rating, "neutral");
  });

  it("rates Revive Speed as good (universal)", () => {
    const curios = [
      { name: "Blessed Bullet", perks: ["+6-12% Revive Speed"] },
    ];
    const result = scoreCurios(curios, "veteran");
    assert.equal(result.perks[0].rating, "good");
  });

  it("scores multiple curios together", () => {
    const curios = [
      { name: "C1", perks: ["+15-20% DR vs Gunners", "+4-5% Toughness"] },
      { name: "C2", perks: ["+15-20% DR vs Snipers", "+3-4% Combat Ability Regen"] },
    ];
    const result = scoreCurios(curios, "veteran");
    assert.ok(result.score >= 4);
    assert.equal(result.perks.length, 4);
  });

  it("does not grade traits whose source tiers are empty, but still rates them", () => {
    const curios = [
      {
        name: "C1",
        perks: [
          { raw_label: "+13-17% Toughness", canonical_entity_id: "shared.gadget_trait.gadget_innate_toughness_increase" },
          "+15-20% DR vs Gunners",
        ],
      },
    ];
    const result = scoreCurios(curios, "veteran");
    assert.deepEqual(result.perks.map((perk) => [perk.tier, perk.rating]), [[0, "optimal"], [4, "optimal"]]);
    assert.equal(result.score, 5);
  });

  it("rates canonical traits listed without a value and lets the ratings decide", () => {
    const curios = [
      {
        name: "C1",
        perks: [
          { raw_label: "Ferrocrete Hide", canonical_entity_id: "shared.gadget_trait.gadget_innate_toughness_increase" },
          { raw_label: "DR vs Gunners", canonical_entity_id: "shared.gadget_trait.gadget_damage_reduction_vs_gunners" },
        ],
      },
    ];
    const result = scoreCurios(curios, "veteran");
    assert.deepEqual(result.perks.map((perk) => [perk.name, perk.tier, perk.rating]), [
      ["Ferrocrete Hide", 0, "optimal"],
      ["DR vs Gunners", 0, "optimal"],
    ]);
    assert.equal(result.score, 5);
  });
});

describe("generateScorecard", () => {
  it("does not emit null weapon perk placeholders in scorecard payloads", () => {
    const result = generateScorecard({
      title: "Null perk regression",
      class: "zealot",
      weapons: [
        {
          name: "Artemia Mk III Purgation Flamer",
          perks: ["Unknown perk 1", "20-25% Damage (Unyielding)"],
          blessings: [],
        },
      ],
      curios: [],
      talents: {},
    });

    assert.deepEqual(result.weapons[0].perks.perks, [
      {
        name: "Damage (Unyielding)",
        tier: 4,
        value: 0.25,
      },
    ]);
  });

  it("preserves canonical metadata for BetterBots content item paths", () => {
    const result = generateScorecard({
      title: "BetterBots profile sample",
      class: "veteran",
      weapons: [
        {
          name: "content/items/weapons/player/melee/chainsword_p1_m1",
          perks: [],
          blessings: [],
        },
        {
          name: "content/items/weapons/player/ranged/bot_lasgun_killshot",
          perks: [],
          blessings: [],
        },
      ],
      curios: [],
      talents: {},
    });

    assert.equal(result.weapons[0].canonical_entity_id, "shared.weapon.chainsword_p1_m1");
    assert.equal(result.weapons[0].internal_name, "chainsword_p1_m1");
    assert.equal(result.weapons[0].resolution_source, "ground_truth");
    assert.equal(result.weapons[1].canonical_entity_id, "shared.weapon.bot_lasgun_killshot");
    assert.equal(result.weapons[1].internal_name, "bot_lasgun_killshot");
    assert.equal(result.weapons[1].resolution_source, "ground_truth");
  });

  it("scores canonical build fixtures with selection objects", () => {
    const result = generateScorecard({
      title: "Canonical fixture sample",
      class: {
        raw_label: "psyker",
        canonical_entity_id: "shared.class.psyker",
        resolution_status: "resolved",
      },
      weapons: [
        {
          name: {
            raw_label: "Covenant Mk VI Blaze Force Greatsword",
            canonical_entity_id: "shared.weapon.forcesword_2h_p1_m1",
            resolution_status: "resolved",
          },
          perks: [
            {
              raw_label: "20-25% Damage (Carapace)",
              canonical_entity_id: "shared.weapon_perk.melee.weapon_trait_melee_common_wield_increased_super_armor_damage",
              resolution_status: "resolved",
            },
          ],
          blessings: [
            {
              raw_label: "Blazing Spirit",
              canonical_entity_id: "shared.name_family.blessing.blazing_spirit",
              resolution_status: "resolved",
            },
          ],
        },
        {
          name: {
            raw_label: "Equinox Mk III Voidblast Force Staff",
            canonical_entity_id: "shared.weapon.forcestaff_p4_m1",
            resolution_status: "resolved",
          },
          perks: [],
          blessings: [],
        },
      ],
      curios: [
        {
          name: {
            raw_label: "Blessed Bullet",
            canonical_entity_id: null,
            resolution_status: "non_canonical",
          },
          perks: [
            {
              raw_label: "+4-5% Toughness",
              canonical_entity_id: "shared.gadget_trait.gadget_toughness_increase",
              resolution_status: "resolved",
            },
          ],
        },
      ],
      talents: [],
    });

    assert.equal(result.class, "psyker");
    assert.equal(result.weapons[0].name, "Covenant Mk VI Blaze Force Greatsword");
    assert.equal(result.weapons[0].canonical_entity_id, "shared.weapon.forcesword_2h_p1_m1");
    assert.equal(result.weapons[0].blessings.valid, true);
    assert.equal(result.curios.perks[0].name, "Toughness");
  });

  it("preserves canonical weapon metadata for runtime-style selection labels", () => {
    const result = generateScorecard({
      title: "Runtime canonical sample",
      class: {
        raw_label: "zealot",
        canonical_entity_id: "shared.class.zealot",
        resolution_status: "resolved",
      },
      weapons: [
        {
          slot: "melee",
          name: {
            raw_label: "Combat Blade Catachan Mk VI",
            canonical_entity_id: "shared.weapon.combatknife_p1_m2",
            resolution_status: "resolved",
          },
          perks: [],
          blessings: [
            {
              raw_label: "Lacerate",
              canonical_entity_id: "shared.name_family.blessing.bleed_on_non_weakspot_hit",
              resolution_status: "resolved",
            },
            {
              raw_label: "Uncanny Strike",
              canonical_entity_id: "shared.name_family.blessing.uncanny_strike",
              resolution_status: "resolved",
            },
          ],
        },
      ],
      curios: [],
      talents: [],
    });

    assert.equal(result.weapons[0].name, "Combat Blade Catachan Mk VI");
    assert.equal(result.weapons[0].canonical_entity_id, "shared.weapon.combatknife_p1_m2");
    assert.equal(result.weapons[0].internal_name, "combatknife_p1_m2");
    assert.equal(result.weapons[0].weapon_family, "combatknife_p1");
    assert.equal(result.weapons[0].slot, "melee");
    assert.equal(result.weapons[0].resolution_source, "ground_truth");
    assert.equal(result.weapons[0].blessings.valid, true);
  });
});

describe("generateScorecard", () => {
  it("produces scorecard from sample build", () => {
    const build = {
      title: "Test Build",
      class: "veteran",
      weapons: [
        { name: "M35 Magnacore Mk II Plasma Gun", perks: ["20-25% Damage (Unyielding)", "8-10% Damage (Elites)"], blessings: [{ name: "Rising Heat" }, { name: "Gets Hot!" }] },
        { name: "Lawbringer Mk IIb Power Falchion", perks: ["20-25% Damage (Flak Armoured)", "20-25% Damage (Maniacs)"], blessings: [{ name: "Cranial Grounding" }, { name: "Heatsink" }] },
      ],
      curios: [
        { name: "Blessed Bullet", perks: ["+15-20% DR vs Gunners", "+4-5% Toughness"] },
        { name: "Blessed Bullet", perks: ["+15-20% DR vs Snipers", "+4-5% Toughness"] },
        { name: "Blessed Bullet", perks: ["+2-5% Health", "+3-4% Combat Ability Regen"] },
      ],
      talents: { active: [], inactive: [] },
    };
    const card = generateScorecard(build);
    assert.ok(card.title === "Test Build");
    assert.ok(card.perk_optimality >= 1 && card.perk_optimality <= 5);
    assert.ok(card.curio_efficiency >= 1 && card.curio_efficiency <= 5);
    assert.ok(card.weapons.length === 2);
    assert.ok(card.curios);
  });

  it("includes weapon slot from the ground-truth weapon entity", () => {
    const build = {
      title: "Slot Test",
      class: "veteran",
      weapons: [
        { name: "M35 Magnacore Mk II Plasma Gun", perks: [], blessings: [] },
      ],
      curios: [],
      talents: { active: [], inactive: [] },
    };
    const card = generateScorecard(build);
    assert.equal(card.weapons[0].slot, "ranged");
  });

  it("defaults slot to null for unknown weapon", () => {
    const build = {
      title: "Unknown Weapon",
      class: "veteran",
      weapons: [
        { name: "Totally Fake Weapon XYZ", perks: [], blessings: [] },
      ],
      curios: [],
      talents: { active: [], inactive: [] },
    };
    const card = generateScorecard(build);
    assert.equal(card.weapons[0].slot, null);
  });

  it("includes qualitative and bot_flags fields", () => {
    const build = {
      title: "Structure Test",
      class: "zealot",
      weapons: [],
      curios: [],
      talents: { active: [], inactive: [] },
    };
    const card = generateScorecard(build);
    assert.ok(card.qualitative !== undefined);
    assert.equal(card.qualitative.blessing_synergy, null);
    assert.equal(card.qualitative.talent_coherence, null);
    assert.equal(card.qualitative.breakpoint_relevance, null);
    assert.equal(card.qualitative.role_coverage, null);
    assert.equal(card.qualitative.difficulty_scaling, null);
    assert.equal(card.qualitative.survivability, null);
    assert.deepEqual(card.bot_flags, []);
  });

  it("marks shipped BetterBots bot builds as ability-capable", () => {
    const veteranBuild = JSON.parse(readFileSync("data/builds/bot/bot-veteran.json", "utf-8"));
    const psykerBuild = JSON.parse(readFileSync("data/builds/bot/bot-psyker.json", "utf-8"));

    const veteranCard = generateScorecard(veteranBuild);
    const psykerCard = generateScorecard(psykerBuild);

    assert.ok(veteranCard.bot_flags.includes("BOT:ABILITY_OK"));
    assert.ok(!veteranCard.bot_flags.includes("BOT:ABILITY_MISSING"));
    assert.ok(veteranCard.curio_efficiency >= 4);
    assert.ok(veteranCard.curios.perks.length > 0);
    assert.ok(psykerCard.bot_flags.includes("BOT:ABILITY_OK"));
    assert.ok(!psykerCard.bot_flags.includes("BOT:ABILITY_MISSING"));
    assert.ok(!psykerCard.bot_flags.includes("BOT:NO_PERIL_MGT"));
  });

  it("keeps non-BetterBots empty curios at the punitive baseline", () => {
    const build = {
      title: "No Curios",
      class: "veteran",
      weapons: [],
      curios: [],
      talents: [],
    };

    const card = generateScorecard(build);

    assert.equal(card.curio_efficiency, 1);
  });

  it("flags weakspot- and aim-dependent sharpshooter builds", () => {
    const build = JSON.parse(readFileSync("data/builds/03-veteran-sharpshooter-2026.json", "utf-8"));
    const card = generateScorecard(build);

    assert.ok(card.bot_flags.includes("BOT:NO_WEAKSPOT"));
    assert.ok(card.bot_flags.includes("BOT:AIM_DEPENDENT"));
  });

  it("flags dodge-dependent mechanics from canonical ids", () => {
    const build = {
      title: "Dodge Dependency",
      class: "zealot",
      ability: { raw_label: "Fury Of The Faithful", canonical_entity_id: "zealot.ability.zealot_dash", resolution_status: "resolved" },
      blitz: { raw_label: "Throwing Knives", canonical_entity_id: "zealot.ability.zealot_throwing_knives", resolution_status: "resolved" },
      aura: { raw_label: "Benediction", canonical_entity_id: "zealot.aura.zealot_toughness_damage_reduction_coherency_improved", resolution_status: "resolved" },
      keystone: null,
      talents: [
        {
          raw_label: "Dance Of Death",
          canonical_entity_id: "zealot.talent.zealot_stacking_melee_damage_after_dodge",
          resolution_status: "resolved",
        },
      ],
      weapons: [],
      curios: [],
    };
    const card = generateScorecard(build);

    assert.ok(card.bot_flags.includes("BOT:NO_DODGE"));
  });

  it("flags positioning-dependent mechanics from canonical ids", () => {
    const build = {
      title: "Backstab Dependency",
      class: "zealot",
      ability: { raw_label: "Fury Of The Faithful", canonical_entity_id: "zealot.ability.zealot_dash", resolution_status: "resolved" },
      blitz: { raw_label: "Throwing Knives", canonical_entity_id: "zealot.ability.zealot_throwing_knives", resolution_status: "resolved" },
      aura: { raw_label: "Benediction", canonical_entity_id: "zealot.aura.zealot_toughness_damage_reduction_coherency_improved", resolution_status: "resolved" },
      keystone: null,
      talents: [
        {
          raw_label: "Backstabber",
          canonical_entity_id: "zealot.talent.zealot_backstab_damage",
          resolution_status: "resolved",
        },
      ],
      weapons: [],
      curios: [],
    };
    const card = generateScorecard(build);

    assert.ok(card.bot_flags.includes("BOT:NO_POSITIONING"));
  });

  it("flags block-timing-dependent blessings", () => {
    const build = {
      title: "Riposte Dependency",
      class: "psyker",
      ability: { raw_label: "Scrier's Gaze", canonical_entity_id: "psyker.ability.psyker_combat_ability_stance", resolution_status: "resolved" },
      blitz: { raw_label: "Brain Rupture", canonical_entity_id: "psyker.ability.psyker_brain_burst_improved", resolution_status: "resolved" },
      aura: { raw_label: "Seers Presence", canonical_entity_id: "psyker.aura.psyker_cooldown_aura_improved", resolution_status: "resolved" },
      keystone: null,
      talents: [],
      weapons: [
        {
          name: {
            raw_label: "Deimos Mk IV Blaze Force Sword",
            canonical_entity_id: "shared.weapon.forcesword_p1_m1",
            resolution_status: "resolved",
          },
          perks: [],
          blessings: [
            {
              raw_label: "Riposte",
              canonical_entity_id: "shared.name_family.blessing.riposte",
              resolution_status: "resolved",
            },
          ],
        },
      ],
      curios: [],
    };
    const card = generateScorecard(build);

    assert.ok(card.bot_flags.includes("BOT:NO_BLOCK_TIMING"));
  });

  it("includes canonical weapon metadata from ground-truth resolution", () => {
    const build = {
      title: "Canonical Metadata Test",
      class: "broker",
      weapons: [
        { name: "dual_shivs_p1_m1", perks: [], blessings: [] },
      ],
      curios: [],
      talents: { active: [], inactive: [] },
    };
    const card = generateScorecard(build);
    assert.equal(card.weapons[0].canonical_entity_id, "shared.weapon.dual_shivs_p1_m1");
    assert.equal(card.weapons[0].internal_name, "dual_shivs_p1_m1");
    assert.equal(card.weapons[0].weapon_family, "dual_shivs");
    assert.equal(card.weapons[0].slot, "melee");
    assert.equal(card.weapons[0].resolution_source, "ground_truth");
  });

  it("resolves formerly-provisional weapons via ground-truth with edge-derived blessings", () => {
    const build = {
      title: "Edge-Derived Fallthrough Test",
      class: "zealot",
      weapons: [
        {
          name: "Munitorum Mk II Relic Blade",
          perks: ["20-25% Damage (Flak Armoured)", "20-25% Damage (Maniacs)"],
          blessings: [{ name: "Wrath" }, { name: "Overload" }],
        },
      ],
      curios: [],
      talents: { active: [], inactive: [] },
    };
    const card = generateScorecard(build);
    assert.equal(card.weapons[0].weapon_family, "powersword_2h");
    assert.equal(card.weapons[0].slot, "melee");
    assert.equal(card.weapons[0].resolution_source, "ground_truth");
    assert.notEqual(card.weapons[0].blessings.valid, null);
  });
});

describe("end-to-end", () => {
  it("scores sample Veteran Squad Leader build", () => {
    const build = JSON.parse(readFileSync(new URL("../../data/sample-build.json", import.meta.url)));
    const card = generateScorecard(build);
    assert.equal(card.class, "veteran");
    assert.ok(card.perk_optimality >= 3, "Veteran Squad Leader should score well on perks");
    assert.ok(card.curio_efficiency >= 3, "Live sample curios should still score above neutral");
    assert.equal(card.weapons.length, 2);
  });
});

describe("generateScorecard composite score", () => {
  it("includes composite_score and letter_grade without synergy", () => {
    const build = {
      title: "Composite Test",
      class: "veteran",
      weapons: [
        { name: "M35 Magnacore Mk II Plasma Gun", perks: ["20-25% Damage (Unyielding)"], blessings: [] },
      ],
      curios: [],
      talents: [],
    };
    const card = generateScorecard(build);
    assert.ok(typeof card.composite_score === "number");
    assert.ok(typeof card.letter_grade === "string");
    assert.ok(["S", "A", "B", "C", "D"].includes(card.letter_grade));
  });
});

const HAS_SOURCE = !!process.env.GROUND_TRUTH_SOURCE_ROOT;

describe("generateScorecard qualitative scores", { skip: !HAS_SOURCE && "requires GROUND_TRUTH_SOURCE_ROOT" }, () => {
  let index;
  let calcData;
  function getSynergy(build) {
    if (!index) index = loadIndex();
    return analyzeBuild(build, index);
  }
  function getIndex() {
    if (!index) index = loadIndex();
    return index;
  }
  function getCalcData() {
    if (!calcData) calcData = loadCalculatorData();
    return calcData;
  }
  function getSurvivability(build) {
    const idx = getIndex();
    return {
      profile: computeSurvivability(build, idx, { difficulty: "damnation" }),
      baseline: computeSurvivability(
        {
          class: build.class,
          ability: null,
          blitz: null,
          aura: null,
          keystone: null,
          talents: [],
          weapons: [],
          curios: [],
        },
        idx,
        { difficulty: "damnation" },
      ),
    };
  }

  it("populates talent_coherence, blessing_synergy, role_coverage when synergy passed", () => {
    const build = JSON.parse(readFileSync("data/builds/09-psyker-2026.json", "utf-8"));
    const synergy = getSynergy(build);
    const card = generateScorecard(build, synergy);
    assert.notEqual(card.qualitative.talent_coherence, null);
    assert.notEqual(card.qualitative.blessing_synergy, null);
    assert.notEqual(card.qualitative.role_coverage, null);
    assert.ok(card.qualitative.talent_coherence.score >= 1);
    assert.ok(card.qualitative.talent_coherence.score <= 5);
  });

  it("keeps qualitative null when no synergy passed", () => {
    const build = JSON.parse(readFileSync("data/builds/09-psyker-2026.json", "utf-8"));
    const card = generateScorecard(build);
    assert.equal(card.qualitative.talent_coherence, null);
    assert.equal(card.qualitative.blessing_synergy, null);
  });

  it("keeps breakpoint_relevance and difficulty_scaling null", () => {
    const build = JSON.parse(readFileSync("data/builds/09-psyker-2026.json", "utf-8"));
    const synergy = getSynergy(build);
    const card = generateScorecard(build, synergy);
    assert.equal(card.qualitative.breakpoint_relevance, null);
    assert.equal(card.qualitative.difficulty_scaling, null);
  });

  it("populates survivability when survivability output is passed", () => {
    const build = JSON.parse(readFileSync("data/builds/05-zealot-meta-havoc40.json", "utf-8"));
    const idx = getIndex();
    const synergy = getSynergy(build);
    const matrix = computeBreakpoints(build, idx, getCalcData());
    const card = generateScorecard(build, synergy, { matrix }, getSurvivability(build));

    assert.notEqual(card.qualitative.survivability, null);
    assert.ok(card.qualitative.survivability.score >= 1);
    assert.ok(card.qualitative.survivability.score <= 5);
  });

  it("includes composite score and letter grade", () => {
    const build = JSON.parse(readFileSync("data/builds/09-psyker-2026.json", "utf-8"));
    const synergy = getSynergy(build);
    const card = generateScorecard(build, synergy);
    assert.ok(typeof card.composite_score === "number");
    assert.ok(typeof card.letter_grade === "string");
    assert.ok(["S", "A", "B", "C", "D"].includes(card.letter_grade));
  });

  it("does not change perk_optimality or curio_efficiency", () => {
    const build = JSON.parse(readFileSync("data/builds/09-psyker-2026.json", "utf-8"));
    const synergy = getSynergy(build);
    const card = generateScorecard(build, synergy);
    assert.ok(typeof card.perk_optimality === "number");
    assert.ok(typeof card.curio_efficiency === "number");
  });
});

// ── Integration: real build data → scoring pipeline ─────────────────

describe("real build perk normalization (integration)", () => {
  // These perks represent the full GL naming convention as scraped from live pages.
  // If normalizePerkName() regresses, these tests catch it with real data.

  const WEAPON_PERK_EXPECTATIONS = [
    ["10-25% Damage (Flak Armoured Enemies)", "Damage (Flak Armoured)", "melee"],
    ["10-25% Damage (Carapace Armoured Enemies)", "Damage (Carapace)", "ranged"],
    ["10-25% Damage (Unarmoured Enemies)", "Damage (Unarmoured)", "melee"],
    ["10-25% Damage (Unyielding Enemies)", "Damage (Unyielding)", "ranged"],
    ["10-25% Damage (Infested Enemies)", "Damage (Infested)", "melee"],
    ["10-25% Damage (Maniacs)", "Damage (Maniacs)", "melee"],
    ["4-10% Melee Damage (Elites)", "Damage (Elites)", "melee"],
    ["5-10% Reload Speed", "Reload Speed", "ranged"],
  ];

  for (const [raw, expectedName, slot] of WEAPON_PERK_EXPECTATIONS) {
    it(`weapon perk "${raw}" → scorePerk match`, () => {
      const parsed = parsePerkString(raw);
      assert.ok(parsed, `parsePerkString failed for "${raw}"`);
      assert.equal(parsed.name, expectedName);
      const scored = scorePerk(parsed.name, parsed.max, slot);
      assert.ok(scored, `scorePerk returned null for "${expectedName}" in ${slot} catalog`);
      assert.ok(scored.tier >= 1 && scored.tier <= 4, `tier ${scored.tier} out of range`);
    });
  }

  const CURIO_PERK_EXPECTATIONS = [
    ["+5-20% Damage Resistance (Gunners)", "DR vs Gunners"],
    ["+5-20% Damage Resistance (Snipers)", "DR vs Snipers"],
    ["+5-20% Damage Resistance (Bombers)", "DR vs Bombers"],
    ["+5-20% Damage Resistance (Tox Flamers)", "DR vs Flamers"],
    ["+1-4% Combat Ability Regeneration", "Combat Ability Regen"],
    ["+4-10% Revive Speed (Ally)", "Revive Speed"],
    ["+17-21% Max Health", "Health"],
    ["+2-5% Toughness", "Toughness"],
    ["+6-12% Stamina Regeneration", "Stamina Regeneration"],
    ["+6-15% Corruption Resistance", "Corruption Resistance"],
    ["+6-12% Block Efficiency", "Block Efficiency"],
    ["6-15% Sprint Efficiency", "Sprint Efficiency"],
  ];

  for (const [raw, expectedName] of CURIO_PERK_EXPECTATIONS) {
    it(`curio perk "${raw}" → scorePerk match`, () => {
      const parsed = parsePerkString(raw);
      assert.ok(parsed, `parsePerkString failed for "${raw}"`);
      assert.equal(parsed.name, expectedName);
      const scored = scorePerk(parsed.name, parsed.max, "curio");
      assert.ok(scored, `scorePerk returned null for "${expectedName}" in curio catalog`);
      assert.ok(scored.tier >= 1 && scored.tier <= 4, `tier ${scored.tier} out of range`);
    });
  }

  const RUNTIME_WEAPON_PERK_EXPECTATIONS = [
    ["+25% Damage vs Flak Armoured Enemies", "Damage (Flak Armoured)", "melee"],
    ["+25% Damage vs Carapace Enemies", "Damage (Carapace)", "melee"],
    ["+25% Damage vs Unarmoured Enemies", "Damage (Unarmoured)", "melee"],
    ["+25% Damage vs Unyielding Enemies", "Damage (Unyielding)", "melee"],
    ["+25% Damage vs Maniacs", "Damage (Maniacs)", "melee"],
  ];

  for (const [raw, expectedName, slot] of RUNTIME_WEAPON_PERK_EXPECTATIONS) {
    it(`runtime weapon perk "${raw}" → scorePerk match`, () => {
      const parsed = parsePerkString(raw);
      assert.ok(parsed, `parsePerkString failed for "${raw}"`);
      assert.equal(parsed.name, expectedName);
      const scored = scorePerk(parsed.name, parsed.max, slot);
      assert.ok(scored, `scorePerk returned null for "${expectedName}" in ${slot} catalog`);
      assert.ok(scored.tier >= 1 && scored.tier <= 4, `tier ${scored.tier} out of range`);
    });
  }

  const RUNTIME_CURIO_PERK_EXPECTATIONS = [
    ["+20% Damage Resistance vs Gunners", "DR vs Gunners"],
    ["+20% Damage Resistance vs Snipers", "DR vs Snipers"],
    ["+20% Damage Resistance vs Bombers", "DR vs Bombers"],
    ["+20% Damage Resistance vs Tox Flamers", "DR vs Flamers"],
  ];

  for (const [raw, expectedName] of RUNTIME_CURIO_PERK_EXPECTATIONS) {
    it(`runtime curio perk "${raw}" → scorePerk match`, () => {
      const parsed = parsePerkString(raw);
      assert.ok(parsed, `parsePerkString failed for "${raw}"`);
      assert.equal(parsed.name, expectedName);
      const scored = scorePerk(parsed.name, parsed.max, "curio");
      assert.ok(scored, `scorePerk returned null for "${expectedName}" in curio catalog`);
      assert.ok(scored.tier >= 1 && scored.tier <= 4, `tier ${scored.tier} out of range`);
    });
  }
});

describe("curated scoring opinion", () => {
  const opinion = JSON.parse(readFileSync("data/curated-scoring-opinion.json", "utf-8"));
  const entities = readdirSync("data/ground-truth/entities")
    .filter((file) => file.endsWith(".json"))
    .flatMap((file) => JSON.parse(readFileSync(`data/ground-truth/entities/${file}`, "utf-8")));

  it("rates only curio traits that exist as gadget_trait entities", () => {
    const traits = new Set(entities.filter((entity) => entity.kind === "gadget_trait").map((entity) => entity.internal_name));
    const ratings = opinion.curio_ratings;
    const rated = [ratings.universal, ...Object.values(ratings.classes)]
      .flatMap((set) => [...(set.optimal ?? []), ...(set.good ?? []), ...(set.avoid ?? [])]);
    assert.deepEqual(rated.filter((trait) => !traits.has(trait)), []);
  });

  it("assigns roles only to weapon patterns that exist", () => {
    const patterns = new Set(
      entities.filter((entity) => entity.kind === "weapon").map((entity) => entity.internal_name.replace(/_m\d+$/, "")),
    );
    assert.deepEqual(Object.keys(opinion.weapon_roles).filter((pattern) => !patterns.has(pattern)), []);
  });
});

describe("real build end-to-end scoring (integration)", () => {
  const builds = readdirSync("data/builds")
    .filter((f) => f.endsWith(".json"))
    .sort()
    .slice(0, 5); // test 5 builds for speed

  const index = loadIndex();

  for (const f of builds) {
    it(`${f}: all weapon perks resolve to non-null tier`, () => {
      const build = JSON.parse(readFileSync(`data/builds/${f}`, "utf-8"));
      const synergy = analyzeBuild(build, index);
      const card = generateScorecard(build, synergy);

      for (const w of card.weapons) {
        for (const p of w.perks.perks) {
          if (p === null) continue; // unparseable — checked separately
          assert.ok(
            p.tier > 0,
            `${f}: weapon perk "${p.name}" has tier ${p.tier} (expected > 0)`,
          );
        }
      }
    });

    it(`${f}: curio DR/toughness perks resolve to correct ratings`, () => {
      const build = JSON.parse(readFileSync(`data/builds/${f}`, "utf-8"));
      const synergy = analyzeBuild(build, index);
      const card = generateScorecard(build, synergy);

      for (const p of card.curios.perks) {
        // DR perks should be "optimal", Toughness should be "optimal"
        if (p.name === "DR vs Gunners" || p.name === "DR vs Snipers" || p.name === "Toughness") {
          assert.equal(
            p.rating,
            "optimal",
            `${f}: "${p.name}" should be optimal, got ${p.rating}`,
          );
        }
        // Health, Stamina Regen should be "good" (or "optimal" if class overrides)
        if (p.name === "Health" || p.name === "Stamina Regeneration") {
          assert.ok(
            p.rating === "good" || p.rating === "optimal",
            `${f}: "${p.name}" should be good or optimal, got ${p.rating}`,
          );
        }
        // These should never be "neutral" or "avoid" — they're in universal good/optimal lists
        if (p.name === "Combat Ability Regen") {
          assert.ok(
            p.rating === "good" || p.rating === "optimal",
            `${f}: "${p.name}" should be good or optimal, got ${p.rating}`,
          );
        }
      }
    });
  }
});
