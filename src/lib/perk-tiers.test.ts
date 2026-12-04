import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { extractPerkTiers, PERK_SOURCE_FILES } from "./perk-tiers.js";

const SOURCE_ROOT = process.env.GROUND_TRUTH_SOURCE_ROOT;

function rankBuff(stat: string, value: number): string {
  return `\t\t\t{\n\t\t\t\tstat_buffs = {\n\t\t\t\t\t[stat_buffs.${stat}] = ${value},\n\t\t\t\t},\n\t\t\t},\n`;
}

function perkTemplate(name: string, stat: string, values: number[], manipulation: string | null): string {
  return [
    `traits.${name} = {\n`,
    "\tformat_values = {\n",
    "\t\tshown = {\n",
    "\t\t\tformat_type = \"percentage\",\n",
    "\t\t\tfind_value = {\n",
    `\t\t\t\tbuff_template_name = "${name}",\n`,
    "\t\t\t\tfind_value_type = \"trait_override\",\n",
    "\t\t\t\tpath = {\n",
    "\t\t\t\t\t\"stat_buffs\",\n",
    `\t\t\t\t\tstat_buffs.${stat},\n`,
    "\t\t\t\t},\n",
    "\t\t\t},\n",
    manipulation == null ? "" : `\t\t\tvalue_manipulation = function (value)\n\t\t\t\t${manipulation}\n\t\t\tend,\n`,
    "\t\t},\n",
    "\t},\n",
    "\tbuffs = {\n",
    `\t\t${name} = {\n`,
    ...values.map((value) => rankBuff(stat, value)),
    "\t\t},\n",
    "\t},\n",
    "}\n",
  ].join("");
}

const SNIPPET = [
  "local traits = {}\n\n",
  perkTemplate("trait_impact", "impact_modifier", [0.05, 0.06, 0.07, 0.08], null),
  perkTemplate("trait_block_cost", "block_cost_multiplier", [0.95, 0.9, 0.85, 0.8], "return 100 - value * 100"),
  "traits.trait_innate = {\n\tbuffs = {\n\t\ttrait_innate = {\n\t\t\t{},\n\t\t\t{},\n\t\t\t{},\n\t\t\t{},\n\t\t},\n\t},\n}\n",
  "\nreturn traits\n",
].join("");

describe("extractPerkTiers", () => {
  const perks = extractPerkTiers(SNIPPET, "melee", "test.lua");

  it("reads percentage ranks as displayed fractions", () => {
    assert.deepEqual(perks.trait_impact.tiers, [0.05, 0.06, 0.07, 0.08]);
    assert.equal(perks.trait_impact.stat, "stat_buffs.impact_modifier");
  });

  it("applies value_manipulation before scaling, so multipliers become reductions", () => {
    assert.deepEqual(perks.trait_block_cost.tiers, [0.05, 0.1, 0.15, 0.2]);
  });

  it("records templates without format_values as untiered, with their source line", () => {
    assert.equal(perks.trait_innate.tiers, null);
    assert.equal(perks.trait_innate.source, `test.lua:${SNIPPET.split("\n").findIndex((line) => line.startsWith("traits.trait_innate")) + 1}`);
  });

  it("rejects a value_manipulation it cannot evaluate", () => {
    const bad = SNIPPET.replace("return 100 - value * 100", "return math.floor(value)");
    assert.throws(() => extractPerkTiers(bad, "melee", "test.lua"), /Unsupported value_manipulation/);
  });
});

describe("extractPerkTiers on pinned source", { skip: SOURCE_ROOT ? false : "GROUND_TRUTH_SOURCE_ROOT not set" }, () => {
  const bySlot = new Map(
    PERK_SOURCE_FILES.map(({ slot, path }) => [slot, extractPerkTiers(readFileSync(join(SOURCE_ROOT!, path), "utf8"), slot, path)]),
  );

  it("reads every weapon perk with four ascending tiers", () => {
    for (const slot of ["melee", "ranged"] as const) {
      for (const [name, entry] of Object.entries(bySlot.get(slot)!)) {
        assert.ok(entry.tiers, `${slot} ${name} has no tiers`);
        assert.ok(entry.tiers.every((value, index) => index === 0 || value > entry.tiers![index - 1]), `${name} tiers not ascending`);
      }
    }
  });

  it("leaves only the empty-buff curio traits untiered", () => {
    const untiered = Object.entries(bySlot.get("curio")!).filter(([, entry]) => entry.tiers == null).map(([name]) => name).sort();
    assert.deepEqual(untiered, [
      "gadget_innate_health_increase",
      "gadget_innate_max_wounds_increase",
      "gadget_innate_toughness_increase",
      "gadget_stamina_increase",
    ]);
  });
});
