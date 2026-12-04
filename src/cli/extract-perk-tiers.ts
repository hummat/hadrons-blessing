/**
 * Extract weapon perk and curio trait tier tables from Darktide source.
 *
 * Reads weapon_perks_melee.lua, weapon_perks_ranged.lua and gadget_traits_common.lua
 * and writes perk-tiers.json (see src/lib/perk-tiers.ts for the value rules). The
 * build scorer reads it to place a perk's rolled value on its rank 1-4.
 *
 * Usage: npm run perks:build
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCliMain } from "../lib/cli.js";
import { GENERATED_ROOT } from "../lib/paths.js";
import { extractPerkTiers, PERK_SOURCE_FILES, PERK_TIERS_PATH, type PerkTierData } from "../lib/perk-tiers.js";
import { validateSourceSnapshot } from "../lib/validate.js";

await runCliMain("perks:build", async () => {
  const snapshot = validateSourceSnapshot();

  const perks: PerkTierData["perks"] = {};
  for (const { slot, path } of PERK_SOURCE_FILES) {
    const extracted = extractPerkTiers(readFileSync(join(snapshot.source_root, path), "utf8"), slot, path);
    for (const [name, entry] of Object.entries(extracted)) {
      if (perks[name]) throw new Error(`Perk template ${name} is defined in more than one source file`);
      perks[name] = entry;
    }
  }

  const output: PerkTierData = {
    source_snapshot_id: snapshot.id,
    generated_at: new Date().toISOString(),
    perks,
  };

  mkdirSync(GENERATED_ROOT, { recursive: true });
  writeFileSync(PERK_TIERS_PATH, JSON.stringify(output, null, 2) + "\n");
  const untiered = Object.entries(perks).filter(([, entry]) => entry.tiers == null).map(([name]) => name);
  console.log(`Wrote perk-tiers.json: ${Object.keys(perks).length} perks, ${untiered.length} without source tiers (${untiered.join(", ")})`);
});
