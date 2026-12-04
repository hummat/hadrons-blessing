// Weapon-scoped blessing family choice.
//
// A blessing label names one in-game blessing, but name families group trait templates
// by template suffix, so one label can belong to several families. "Superiority" is
// weapon_trait_bespoke_crowbar_p1_elite_kills_grants_stackable_power (family
// elite_kills_grants_stackable_power) on the crowbar and
// weapon_trait_bespoke_powersword_p3_elite_kills_grants_stackable_melee_power (family
// elite_kills_grants_stackable_melee_power) on the Mechanicus power sword. Both
// templates sit behind the same catalog item name, elite_kills_grants_stackable_power.
// A label-only resolve picks one family for every weapon; the weapon's source-backed
// trait pool decides which family the build actually holds.

import { EDGES_ROOT, listJsonFiles, loadJsonFile } from "./load.js";
import { loadItemTraitMap } from "./item-trait-map.js";

const BLESSING_ITEM_PREFIX = "content/items/traits/";
const WEAPON_TRAIT_PREFIX = "shared.weapon_trait.";

interface BlessingPoolIndex {
  /** weapon entity id → blessing families in its trait pool */
  familiesByWeapon: Map<string, Set<string>>;
  /** blessing family → catalog item names (last path segment) of its member traits */
  itemNamesByFamily: Map<string, Set<string>>;
}

let _index: BlessingPoolIndex | null = null;

function loadIndex(): BlessingPoolIndex {
  if (_index) {
    return _index;
  }

  const edges = listJsonFiles(EDGES_ROOT)
    .flatMap((path) => loadJsonFile(path) as Array<{ type: string; from_entity_id: string; to_entity_id: string }>);

  const familyByTrait = new Map<string, string>();
  for (const edge of edges) {
    if (edge.type === "instance_of" && edge.to_entity_id.includes(".name_family.blessing.")) {
      familyByTrait.set(edge.from_entity_id, edge.to_entity_id);
    }
  }

  const familiesByWeapon = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (edge.type !== "weapon_has_trait_pool") {
      continue;
    }
    const familyId = familyByTrait.get(edge.to_entity_id);
    if (familyId == null) {
      continue;
    }
    const families = familiesByWeapon.get(edge.from_entity_id) ?? new Set<string>();
    families.add(familyId);
    familiesByWeapon.set(edge.from_entity_id, families);
  }

  const itemNamesByFamily = new Map<string, Set<string>>();
  for (const [itemId, traitName] of loadItemTraitMap()) {
    if (!itemId.startsWith(BLESSING_ITEM_PREFIX)) {
      continue;
    }
    const familyId = familyByTrait.get(WEAPON_TRAIT_PREFIX + traitName);
    if (familyId == null) {
      continue;
    }
    const itemNames = itemNamesByFamily.get(familyId) ?? new Set<string>();
    itemNames.add(itemId.slice(itemId.lastIndexOf("/") + 1));
    itemNamesByFamily.set(familyId, itemNames);
  }

  _index = { familiesByWeapon, itemNamesByFamily };
  return _index;
}

/** True when the weapon has no source-backed pool to check against, or pools `familyId`. */
export function weaponAcceptsBlessingFamily(weaponEntityId: string, familyId: string): boolean {
  const pool = loadIndex().familiesByWeapon.get(weaponEntityId);
  return pool == null || pool.has(familyId);
}

/**
 * The blessing family a weapon carries for a resolved label.
 *
 * Keeps `familyId` when the weapon has no source-backed pool or already pools it.
 * Otherwise takes the first of `candidateFamilyIds` (resolver rank order) in the pool,
 * then the one pooled family that shares a catalog item name with `familyId`.
 * Returns `familyId` unchanged when neither finds a single family.
 */
export function blessingFamilyForWeapon(
  weaponEntityId: string,
  familyId: string,
  candidateFamilyIds: readonly string[],
): string {
  const { familiesByWeapon, itemNamesByFamily } = loadIndex();
  const pool = familiesByWeapon.get(weaponEntityId);
  if (pool == null || pool.has(familyId)) {
    return familyId;
  }

  const rankedMatch = candidateFamilyIds.find((candidate) => pool.has(candidate));
  if (rankedMatch != null) {
    return rankedMatch;
  }

  const itemNames = itemNamesByFamily.get(familyId);
  if (itemNames == null) {
    return familyId;
  }
  const sameItem = [...pool].filter((pooled) =>
    [...(itemNamesByFamily.get(pooled) ?? [])].some((itemName) => itemNames.has(itemName)));
  return sameItem.length === 1 ? sameItem[0] : familyId;
}
