import { describe, it } from "node:test";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { computeBotFlags, entityBotSignals } from "./bot-flags.js";
import { ENTITIES_ROOT } from "./load.js";
import { generateScorecard } from "./score-build.js";

function talentBuild(...ids: string[]) {
  return { talents: ids.map((canonical_entity_id) => ({ canonical_entity_id })) };
}

function entity(file: string, id: string) {
  const found = JSON.parse(readFileSync(`${ENTITIES_ROOT}/${file}`, "utf-8")).find((e: { id: string }) => e.id === id);
  assert.ok(found, `Expected entity ${id}`);
  return found;
}

describe("computeBotFlags", () => {
  it("flags DODGE_CENTRIC_PLAYSTYLE from two dodge-proc selections, not from one", () => {
    assert.deepEqual(computeBotFlags(talentBuild(
      "zealot.talent.zealot_stacking_melee_damage_after_dodge",
      "zealot.talent.zealot_toughness_on_dodge",
    ), []), ["BOT:DODGE_CENTRIC_PLAYSTYLE"]);
    assert.deepEqual(computeBotFlags(talentBuild("zealot.talent.zealot_stacking_melee_damage_after_dodge"), []), []);
  });

  it("reads every proc event: Float Like a Butterfly also procs on perfect block (broker_buff_templates.lua:1073-1074)", () => {
    const flags = computeBotFlags(talentBuild("hive_scum.talent.broker_passive_ninja_grants_crit_chance"), []);
    assert.deepEqual(flags, ["BOT:NO_BLOCK_TIMING"]);
  });

  it("flags NO_WEAKSPOT from two melee weakspot selections", () => {
    const flags = computeBotFlags(talentBuild(
      "ogryn.talent.ogryn_weakspot_damage",
      "hive_scum.talent.broker_passive_restore_toughness_on_weakspot_kill",
    ), []);
    assert.deepEqual(flags, ["BOT:NO_WEAKSPOT"]);
  });

  it("does not flag ranged weakspot dependence, which BetterBots head/spine aim covers", () => {
    const flags = computeBotFlags(talentBuild(
      "veteran.talent.veteran_increased_weakspot_damage",
      "veteran.keystone.veteran_snipers_focus",
    ), []);
    assert.deepEqual(flags, []);
  });

  it("reads a melee blessing's weakspot proc check, but not a non-weakspot one", () => {
    const rending = entity("shared-weapons.json", "shared.weapon_trait.weapon_trait_bespoke_combatknife_p1_stacking_rending_on_weakspot");
    const bleed = entity("shared-weapons.json", "shared.weapon_trait.weapon_trait_bespoke_combatknife_p1_bleed_on_non_weakspot_hit");
    assert.ok(entityBotSignals(rending, "melee").melee_weakspot);
    assert.equal(entityBotSignals(bleed, "melee").melee_weakspot, undefined);
  });

  it("flags NO_POSITIONING from backstab stats and keywords", () => {
    const flags = computeBotFlags(talentBuild("zealot.talent.zealot_backstab_damage"), []);
    assert.deepEqual(flags, ["BOT:NO_POSITIONING"]);
  });

  it("flags NO_BLOCK_TIMING from an on_perfect_block proc", () => {
    const flags = computeBotFlags(talentBuild("arbites.talent.adamant_perfect_block_damage_boost"), []);
    assert.deepEqual(flags, ["BOT:NO_BLOCK_TIMING"]);
  });

  it("does not flag peril-gated talents: BetterBots vents peril", () => {
    const flags = computeBotFlags(talentBuild("psyker.talent.psyker_block_costs_warp_charge"), []);
    assert.deepEqual(flags, []);
  });

  it("reads a blessing through the weapon trait the scorecard matched", () => {
    const build = {
      ...talentBuild("zealot.talent.zealot_toughness_on_dodge"),
      weapons: [{ blessings: [{ canonical_entity_id: "shared.name_family.blessing.riposte" }] }],
    };
    const flags = computeBotFlags(build, [{
      slot: "melee",
      blessings: { blessings: [{ internal: "shared.weapon_trait.weapon_trait_bespoke_forcesword_2h_p1_dodge_grants_critical_strike_chance" }] },
    }]);
    assert.deepEqual(flags, ["BOT:DODGE_CENTRIC_PLAYSTYLE"]);
  });

  it("marks ABILITY_OK with ability and blitz, ABILITY_MISSING with only one", () => {
    const ability = { canonical_entity_id: "zealot.ability.zealot_dash" };
    const blitz = { canonical_entity_id: "zealot.ability.zealot_throwing_knives" };
    assert.deepEqual(computeBotFlags({ ability, blitz }, []), ["BOT:ABILITY_OK"]);
    assert.deepEqual(computeBotFlags({ ability }, []), ["BOT:ABILITY_MISSING"]);
  });

  it("flags a dodge and melee weakspot zealot end to end", () => {
    const build = JSON.parse(readFileSync("data/builds/05-zealot-meta-havoc40.json", "utf-8"));
    const card = generateScorecard(build);

    assert.ok(card.bot_flags.includes("BOT:DODGE_CENTRIC_PLAYSTYLE"));
    assert.ok(card.bot_flags.includes("BOT:NO_WEAKSPOT"));
  });
});
