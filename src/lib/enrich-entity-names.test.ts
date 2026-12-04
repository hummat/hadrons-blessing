import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildGlAliases,
  enrichBlessingNamesFromSlugs,
  mergeAliases,
  generateWeaponAliases,
} from "../cli/enrich-entity-names.js";

describe("buildGlAliases", () => {
  it("writes high-confidence shared aliases and keeps ambiguous entries in review output", async () => {
    const result = await buildGlAliases({
      corpus: [
        {
          domain: "weapon_perk",
          raw_label: "4-10% Ranged Weak Spot Damage",
          normalized_label: "4 10 ranged weak spot damage",
          source_url: "perk-url",
          source_kind: "gl-perk",
          slot: "ranged",
        },
        {
          domain: "weapon_trait",
          raw_label: "Generic Fury",
          normalized_label: "generic fury",
          source_url: "blessing-url",
          source_kind: "gl-blessing",
          description: "+5% Damage. Stacks 5 times.",
          weapon_type_labels: ["Autopistol", "Bolter"],
        },
      ],
    });

    assert.ok(result.sharedAliases.some((alias) => alias.text === "4-10% Ranged Weak Spot Damage"));
    assert.equal(result.review.matched.length, 1);
    assert.equal(result.review.required.length, 1);
    assert.equal(result.review.unmatched.length, 0);
  });
});

describe("mergeAliases", () => {
  it("appends new aliases", () => {
    const existing = [
      { candidate_entity_id: "a", alias_kind: "guide_name", text: "old" },
    ];
    const newAliases = [
      { candidate_entity_id: "b", alias_kind: "community_name", text: "new" },
    ];
    const { merged, added, updated } = mergeAliases(existing, newAliases);
    assert.equal(merged.length, 2);
    assert.equal(added, 1);
    assert.equal(updated, 0);
  });

  it("updates existing aliases with matching entity+kind+text", () => {
    const existing = [
      { candidate_entity_id: "a", alias_kind: "community_name", text: "same" },
    ];
    const newAliases = [
      { candidate_entity_id: "a", alias_kind: "community_name", text: "same", notes: "updated" },
    ];
    const { merged, added, updated } = mergeAliases(existing, newAliases);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].notes, "updated");
    assert.equal(added, 0);
    assert.equal(updated, 1);
  });

  it("does not overwrite aliases with different kind", () => {
    const existing = [
      { candidate_entity_id: "a", alias_kind: "guide_name", text: "guide" },
    ];
    const newAliases = [
      { candidate_entity_id: "a", alias_kind: "community_name", text: "community" },
    ];
    const { merged, added, updated } = mergeAliases(existing, newAliases);
    assert.equal(merged.length, 2);
    assert.equal(added, 1);
    assert.equal(updated, 0);
  });

  it("keeps distinct GamesLantern labels for the same entity", () => {
    const existing = [
      {
        candidate_entity_id: "veteran.keystone.veteran_improved_tag",
        alias_kind: "gameslantern_name",
        text: "Focus Target!",
        normalized_text: "focus target",
      },
    ];
    const newAliases = [
      {
        candidate_entity_id: "veteran.keystone.veteran_improved_tag",
        alias_kind: "gameslantern_name",
        text: "Focus Target",
        normalized_text: "focus target",
      },
    ];

    const { merged } = mergeAliases(existing, newAliases);
    assert.equal(merged.length, 2);
  });

  it("deduplicates repeated new aliases in the same merge", () => {
    const existing: any[] = [];
    const newAliases = [
      { candidate_entity_id: "a", alias_kind: "gameslantern_name", text: "same", notes: "old" },
      { candidate_entity_id: "a", alias_kind: "gameslantern_name", text: "same", notes: "new" },
    ];

    const { merged, added, updated } = mergeAliases(existing, newAliases);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].notes, "new");
    assert.equal(added, 1);
    assert.equal(updated, 1);
  });
});

describe("generateWeaponAliases", () => {
  const meleeEntity = {
    id: "shared.weapon.combatknife_p1_m1",
    kind: "weapon",
    internal_name: "combatknife_p1_m1",
    ui_name: "Catachan Mk I Combat Blade",
    attributes: { slot: "melee" },
  };
  const rangedEntity = {
    id: "shared.weapon.autogun_p1_m1",
    kind: "weapon",
    internal_name: "autogun_p1_m1",
    ui_name: "Agripinaa Mk I Infantry Autogun",
    attributes: { slot: "ranged" },
  };
  const mapping = [
    { gl_name: "Catachan Mk I Combat Blade", template_id: "combatknife_p1_m1", source: "manual" },
    { gl_name: "Agripinaa Mk I Infantry Autogun", template_id: "autogun_p1_m1", source: "manual" },
    { gl_name: "Orphaned Entry", template_id: "nonexistent_weapon", source: "manual" },
  ];
  const entities = [meleeEntity, rangedEntity];

  it("generates alias with correct shape (gameslantern_name alias_kind, gl-catalog provenance, rank_weight 120)", () => {
    const aliases = generateWeaponAliases(mapping, entities);
    const alias = aliases.find((a) => a.candidate_entity_id === "shared.weapon.combatknife_p1_m1");
    assert.ok(alias, "alias for combatknife_p1_m1 not found");
    assert.equal(alias.text, "Catachan Mk I Combat Blade");
    assert.equal(alias.normalized_text, "catachan mk i combat blade");
    assert.equal(alias.alias_kind, "gameslantern_name");
    assert.equal(alias.match_mode, "fuzzy_allowed");
    assert.equal(alias.provenance, "gl-catalog");
    assert.equal(alias.confidence, "high");
    assert.equal(alias.rank_weight, 120);
    assert.equal(alias.notes, "");
  });

  it("uses melee slot constraint for melee weapons", () => {
    const aliases = generateWeaponAliases(mapping, entities);
    const alias = aliases.find((a) => a.candidate_entity_id === "shared.weapon.combatknife_p1_m1");
    assert.deepEqual(alias.context_constraints, {
      require_all: [{ key: "slot", value: "melee" }],
      prefer: [],
    });
  });

  it("uses ranged slot constraint for ranged weapons", () => {
    const aliases = generateWeaponAliases(mapping, entities);
    const alias = aliases.find((a) => a.candidate_entity_id === "shared.weapon.autogun_p1_m1");
    assert.deepEqual(alias.context_constraints, {
      require_all: [{ key: "slot", value: "ranged" }],
      prefer: [],
    });
  });

  it("skips mapping entries with no matching entity", () => {
    const aliases = generateWeaponAliases(mapping, entities);
    const orphaned = aliases.find((a) => a.text === "Orphaned Entry");
    assert.equal(orphaned, undefined);
    assert.equal(aliases.length, 2);
  });
});

describe("enrichBlessingNamesFromSlugs", () => {
  it("title-cases community-named slug as ui_name when matched in GL", () => {
    const entities = [
      { id: "shared.name_family.blessing.bloodthirsty", kind: "name_family", ui_name: null },
      { id: "shared.name_family.blessing.blaze_away", kind: "name_family", ui_name: null },
      { id: "shared.name_family.blessing.brutal_momentum", kind: "name_family", ui_name: null },
    ];
    const glBlessings = [
      { display_name: "Bloodthirsty", effect: "...", weapon_types: [] },
      { display_name: "Blaze Away", effect: "...", weapon_types: [] },
      { display_name: "Brutal Momentum", effect: "...", weapon_types: [] },
    ];
    const count = enrichBlessingNamesFromSlugs(entities, glBlessings);
    assert.equal(count, 3);
    assert.equal(entities[0].ui_name, "Bloodthirsty");
    assert.equal(entities[1].ui_name, "Blaze Away");
    assert.equal(entities[2].ui_name, "Brutal Momentum");
  });

  it("does not set ui_name for concept slugs with no GL match", () => {
    const entities = [
      { id: "shared.name_family.blessing.consecutive_hits_increases_close_damage", kind: "name_family", ui_name: null },
    ];
    const glBlessings = [
      { display_name: "Bloodthirsty", effect: "...", weapon_types: [] },
    ];
    const count = enrichBlessingNamesFromSlugs(entities, glBlessings);
    assert.equal(count, 0);
    assert.equal(entities[0].ui_name, null);
  });

  it("preserves existing ui_name", () => {
    const entities = [
      { id: "shared.name_family.blessing.bloodthirsty", kind: "name_family", ui_name: "Already Set" },
    ];
    const glBlessings = [
      { display_name: "Bloodthirsty", effect: "...", weapon_types: [] },
    ];
    const count = enrichBlessingNamesFromSlugs(entities, glBlessings);
    assert.equal(count, 0);
    assert.equal(entities[0].ui_name, "Already Set");
  });

  it("handles multi-word slugs with articles correctly", () => {
    const entities = [
      { id: "shared.name_family.blessing.all_or_nothing", kind: "name_family", ui_name: null },
    ];
    const glBlessings = [
      { display_name: "All or Nothing", effect: "...", weapon_types: [] },
    ];
    const count = enrichBlessingNamesFromSlugs(entities, glBlessings);
    assert.equal(count, 1);
    assert.equal(entities[0].ui_name, "All or Nothing");
  });
});

const __test_dirname = dirname(fileURLToPath(import.meta.url));

describe("integration: real data coverage", () => {
  const ENTITIES_ROOT = resolve(__test_dirname, "..", "..", "data", "ground-truth", "entities");
  const nameEntities = JSON.parse(readFileSync(resolve(ENTITIES_ROOT, "shared-names.json"), "utf8"));

  it("enrichBlessingNamesFromSlugs enriches 40+ name_families from real GL data", () => {
    const catalogPath = resolve(__test_dirname, "..", "..", "data", "ground-truth", "generated", "gl-catalog.json");
    if (!existsSync(catalogPath)) {
      return;
    }
    const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
    const copy = JSON.parse(JSON.stringify(nameEntities));
    for (const e of copy) {
      if (e.kind === "name_family") e.ui_name = null;
    }
    const count = enrichBlessingNamesFromSlugs(copy, catalog.blessings);
    assert.ok(count >= 40, `Expected at least 40 slug-enriched name families, got ${count}`);
  });
});
