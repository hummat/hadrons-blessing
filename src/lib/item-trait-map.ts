// Darktide item ids for weapon blessings, weapon perks and curio traits each name a trait
// template, and the two names often differ: the item
// content/items/traits/bespoke_thunderhammer_2h_p1/power_bonus_based_on_charge_time carries
// weapon_trait_bespoke_thunderhammer_2h_p1_windup_increases_power. Only the backend item catalog
// holds that mapping (the decompiled source has no item definitions), so a checked-in copy is
// built from the catalog Darktide caches locally (src/cli/build-item-trait-map.ts).

import { join } from "node:path";
import { loadJsonFile, REPO_ROOT } from "./load.js";

export const DEFAULT_ITEM_TRAIT_MAP_PATH = join(REPO_ROOT, "data", "ground-truth", "item-trait-map.json");

const TRAIT_ITEM_PREFIXES = ["content/items/traits/", "content/items/perks/"];

export interface ItemTraitMap {
  catalog_version: string;
  items: Record<string, string>;
}

export function itemTraitMapFromCatalog(catalogVersion: string, catalogItems: Record<string, unknown>): ItemTraitMap {
  const entries: Array<[string, string]> = [];
  for (const [itemId, item] of Object.entries(catalogItems)) {
    const trait = (item as { trait?: unknown } | null)?.trait;
    if (typeof trait === "string" && TRAIT_ITEM_PREFIXES.some((prefix) => itemId.startsWith(prefix))) {
      entries.push([itemId, trait]);
    }
  }
  entries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));

  return {
    catalog_version: catalogVersion,
    items: Object.fromEntries(entries),
  };
}

export function loadItemTraitMap(path: string = DEFAULT_ITEM_TRAIT_MAP_PATH): Map<string, string> {
  const map = loadJsonFile(path) as ItemTraitMap;
  return new Map(Object.entries(map.items));
}
