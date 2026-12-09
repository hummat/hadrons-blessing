import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { main } from "./build-item-trait-map.js";

describe("build-item-trait-map", () => {
  it("builds the trait map from a darktide-devkit item catalog export", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "hb-item-trait-map-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const catalogPath = join(dir, "item-catalog.json");
    const outputPath = join(dir, "item-trait-map.json");
    writeFileSync(
      catalogPath,
      JSON.stringify({
        catalog_version: "139617",
        source_url: "https://cdn.example/items/versions/139617/x.json",
        items: {
          "content/items/traits/bespoke_powermaul_shield_p1/damage_bonus_vs_electrocuded": {
            trait: "weapon_trait_bespoke_powermaul_shield_p1_damage_bonus_vs_electrocuted",
          },
          "content/items/perks/gadget_common/trait_gadget_cooldown": { trait: "gadget_cooldown_reduction" },
          "content/items/weapons/player/ranged/plasmagun_p1_m1": { trait: "not_a_trait_item" },
          "content/items/traits/no_trait": {},
        },
      }),
    );

    const originalWrite = process.stderr.write;
    process.stderr.write = (() => true) as typeof process.stderr.write;
    try {
      main([catalogPath, outputPath]);
    } finally {
      process.stderr.write = originalWrite;
    }

    assert.deepEqual(JSON.parse(readFileSync(outputPath, "utf8")), {
      catalog_version: "139617",
      items: {
        "content/items/perks/gadget_common/trait_gadget_cooldown": "gadget_cooldown_reduction",
        "content/items/traits/bespoke_powermaul_shield_p1/damage_bonus_vs_electrocuded":
          "weapon_trait_bespoke_powermaul_shield_p1_damage_bonus_vs_electrocuted",
      },
    });
  });

  it("requires the catalog path", () => {
    assert.throws(() => main([]), /item-catalog\.json/);
  });
});
