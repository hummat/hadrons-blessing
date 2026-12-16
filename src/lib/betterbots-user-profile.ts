// Turns a canonical build (data/builds/*.json) into a BetterBots custom bot profile: one entry
// of the betterbots_profiles.json file BetterBots reads (BetterBots user_profiles.lua, format
// version 1). Talent entities map to talent names through the class tree manifest, blessing
// name families and perks map to item ids through the item trait map. Build curios carry no
// item ids, so the profile leaves curios out and BetterBots keeps its base template's curios.

import { join } from "node:path";
import { resolveClassDomain } from "./class-domain.js";
import { loadItemTraitMap } from "./item-trait-map.js";
import { EDGES_ROOT, ENTITIES_ROOT, GENERATED_ROOT, listJsonFiles, loadJsonFile } from "./load.js";

export const BETTERBOTS_PROFILE_FILE_VERSION = 1;
const MAX_ID_LENGTH = 40;
const MAX_NAME_LENGTH = 60;

interface Selection {
  raw_label?: string;
  canonical_entity_id?: string | null;
  resolution_status?: string;
}

interface BuildWeapon {
  slot?: string;
  name?: Selection;
  perks?: Selection[];
  blessings?: Selection[];
}

export interface CanonicalBuild {
  title?: string;
  class?: Selection;
  ability?: Selection;
  blitz?: Selection;
  aura?: Selection;
  keystone?: Selection;
  talents?: Selection[];
  weapons?: BuildWeapon[];
  curios?: unknown[];
  provenance?: { source_url?: string };
}

interface ManifestEntry {
  class: string;
  tree_type: string;
  widget_name: string;
  internal_name: string;
  entity_id: string;
}

interface Entity {
  id: string;
  kind?: string;
  internal_name?: string;
  attributes?: Record<string, unknown>;
}

interface Edge {
  type: string;
  from_entity_id: string;
  to_entity_id: string;
}

export interface ProfileExportContext {
  manifest: ManifestEntry[];
  entities: Map<string, Entity>;
  /** name family id -> weapon_trait entity ids (instance_of edges) */
  familyTraits: Map<string, string[]>;
  /** Tree node id -> parent ids from the layout (including links back up the tree). */
  parents: Map<string, string[]>;
  /** trait template name -> item ids carrying it, sorted */
  traitItems: Map<string, string[]>;
}

export interface WeaponEntry {
  id: string;
  blessings?: string[];
  perks?: string[];
}

export interface BetterBotsUserProfile {
  id: string;
  name: string;
  class: string;
  weapons: { melee: WeaponEntry; ranged: WeaponEntry };
  talents: string[];
  talent_slots?: Record<string, string>;
  source?: string;
  notes?: string;
}

export interface BetterBotsProfileFile {
  version: number;
  profiles: unknown[];
}

export interface ProfileExportResult {
  profile: BetterBotsUserProfile;
  warnings: string[];
}

function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) {
    list.push(value);
  } else {
    map.set(key, [value]);
  }
}

function lastSegment(id: string): string {
  return id.slice(id.lastIndexOf(".") + 1);
}

export function loadProfileExportContext(): ProfileExportContext {
  const manifest = loadJsonFile(join(GENERATED_ROOT, "class-tree-manifest.json")) as ManifestEntry[];

  const entities = new Map<string, Entity>();
  const parents = new Map<string, string[]>();
  for (const file of listJsonFiles(ENTITIES_ROOT)) {
    for (const entity of loadJsonFile(file) as Entity[]) {
      entities.set(entity.id, entity);
      if (entity.kind === "tree_node" && Array.isArray(entity.attributes?.parents)) {
        const prefix = entity.id.slice(0, entity.id.lastIndexOf(".") + 1);
        parents.set(entity.id, entity.attributes.parents.map((widget) => prefix + widget));
      }
    }
  }

  const familyTraits = new Map<string, string[]>();
  for (const file of listJsonFiles(EDGES_ROOT)) {
    for (const edge of loadJsonFile(file) as Edge[]) {
      if (edge.type === "instance_of") {
        pushTo(familyTraits, edge.to_entity_id, edge.from_entity_id);
      }
    }
  }

  const traitItems = new Map<string, string[]>();
  for (const [itemId, trait] of loadItemTraitMap()) {
    pushTo(traitItems, trait, itemId);
  }
  for (const items of traitItems.values()) {
    items.sort();
  }

  return { manifest, entities, familyTraits, parents, traitItems };
}

function label(selection: Selection | undefined): string {
  return selection?.raw_label ?? selection?.canonical_entity_id ?? "?";
}

function resolvedId(selection: Selection | undefined): string | null {
  if (!selection || selection.resolution_status !== "resolved") return null;
  return selection.canonical_entity_id ?? null;
}

/** A weapon template name without its mark: powersword_p1_m2 -> powersword_p1. */
function weaponFamily(template: string): string {
  return template.replace(/_m\d+$/, "");
}

function blessingItem(
  ctx: ProfileExportContext,
  selection: Selection,
  family: string,
  warnings: string[],
  weaponLabel: string,
): string | null {
  const id = resolvedId(selection);
  if (!id) {
    warnings.push(`${weaponLabel}: blessing "${label(selection)}" is not resolved, skipped`);
    return null;
  }
  const traitIds = id.startsWith("shared.weapon_trait.") ? [id] : ctx.familyTraits.get(id) ?? [];
  const prefix = `content/items/traits/bespoke_${family}/`;
  for (const traitId of traitIds) {
    const traitName = ctx.entities.get(traitId)?.internal_name ?? lastSegment(traitId);
    // Match on the trait name: entity weapon_family attributes are not uniform
    // (weapon_trait_bespoke_plasmagun_p1_crit_chance_scaled_on_heat says "plasmagun").
    if (!traitName.startsWith(`weapon_trait_bespoke_${family}_`)) {
      continue;
    }
    const item = (ctx.traitItems.get(traitName) ?? []).find((itemId) => itemId.startsWith(prefix));
    if (item) return item;
  }
  warnings.push(`${weaponLabel}: blessing "${label(selection)}" has no ${family} item, skipped`);
  return null;
}

function perkItem(
  ctx: ProfileExportContext,
  selection: Selection,
  slot: string,
  warnings: string[],
  weaponLabel: string,
): string | null {
  const id = resolvedId(selection);
  if (!id) {
    warnings.push(`${weaponLabel}: perk "${label(selection)}" is not resolved, skipped`);
    return null;
  }
  const items = ctx.traitItems.get(lastSegment(id)) ?? [];
  const item = items.find((itemId) => itemId.startsWith(`content/items/perks/${slot}_common/`))
    ?? items.find((itemId) => itemId.startsWith("content/items/perks/"));
  if (!item) {
    warnings.push(`${weaponLabel}: perk "${label(selection)}" has no perk item, skipped`);
    return null;
  }
  return item;
}

function exportWeapon(ctx: ProfileExportContext, weapon: BuildWeapon, slot: string, warnings: string[]): WeaponEntry {
  const id = resolvedId(weapon.name);
  if (!id || !id.startsWith("shared.weapon.")) {
    throw new Error(`${slot} weapon "${label(weapon.name)}" is not resolved to a weapon entity`);
  }
  const template = lastSegment(id);
  const family = weaponFamily(template);
  const entry: WeaponEntry = { id: `content/items/weapons/player/${slot}/${template}` };
  const blessings = (weapon.blessings ?? [])
    .map((selection) => blessingItem(ctx, selection, family, warnings, template))
    .filter((item): item is string => item !== null);
  const perks = (weapon.perks ?? [])
    .map((selection) => perkItem(ctx, selection, slot, warnings, template))
    .filter((item): item is string => item !== null);
  if (blessings.length > 0) entry.blessings = blessings;
  if (perks.length > 0) entry.perks = perks;
  return entry;
}

const ROLE_SLOTS: Record<string, string> = {
  ability: "slot_combat_ability",
  blitz: "slot_grenade_ability",
};

/** Talent names on the class trees, plus the ability slot each Sisters ability choice fills. */
function exportTalents(
  ctx: ProfileExportContext,
  build: CanonicalBuild,
  domain: string,
  warnings: string[],
): { talents: string[]; talentSlots: Record<string, string> } {
  const classEntries = ctx.manifest.filter((entry) => entry.class === domain);
  const byEntityId = new Map(classEntries.map((entry) => [entry.entity_id, entry]));
  const chosen = new Map<string, ManifestEntry>();
  const talentSlots: Record<string, string> = {};
  const statSelections: Selection[] = [];

  const roles: Array<[string, Selection | undefined]> = [
    ["ability", build.ability],
    ["blitz", build.blitz],
    ["aura", build.aura],
    ["keystone", build.keystone],
    ...(build.talents ?? []).map((selection): [string, Selection] => ["talent", selection]),
  ];
  for (const [role, selection] of roles) {
    if (!selection) continue;
    const id = resolvedId(selection);
    if (!id) {
      warnings.push(`${role} "${label(selection)}" is not resolved, skipped`);
      continue;
    }
    if (id.startsWith("shared.stat_node.")) {
      statSelections.push(selection);
      continue;
    }
    const entry = byEntityId.get(id);
    if (!entry) {
      warnings.push(`${role} "${label(selection)}" (${id}) is not a ${domain} tree node, skipped`);
      continue;
    }
    chosen.set(entry.widget_name, entry);
    if (entry.tree_type === "ability_choice" && ROLE_SLOTS[role]) {
      talentSlots[entry.internal_name] = ROLE_SLOTS[role];
    }
  }

  // Generic stat labels can refer to several numbered copies. A chosen parent may
  // itself be disconnected, so check the whole selection from the start node.
  const stats = classEntries.filter((entry) => entry.tree_type === "stat");
  const choices: ManifestEntry[][] = [];
  for (const selection of statSelections) {
    const base = ctx.entities.get(selection.canonical_entity_id!)?.internal_name;
    const copies = stats.filter((entry) => base && !chosen.has(entry.widget_name)
      && (entry.internal_name === base || entry.internal_name.startsWith(`${base}_`)));
    if (choices.filter((group) => group[0] === copies[0]).length < copies.length) {
      choices.push(copies);
    } else {
      warnings.push(`stat node "${label(selection)}" has no free ${domain} tree node, skipped`);
    }
  }

  const prefix = `${domain}.tree_node.`;
  function disconnected(): string[] {
    // The stimm builder is a separate layout, absent from the class tree graph.
    const pending = new Map<string, string>();
    for (const entry of chosen.values()) {
      if (entry.tree_type !== "broker_stimm") pending.set(prefix + entry.widget_name, entry.internal_name);
    }
    const reached = new Set<string>();
    let previousSize;
    do {
      previousSize = pending.size;
      for (const id of pending.keys()) {
        if (ctx.parents.get(id)?.some((p) => reached.has(p) || ctx.entities.get(p)?.attributes?.tree_type === "start")) {
          reached.add(id);
          pending.delete(id);
        }
      }
    } while (pending.size < previousSize);
    return [...pending.values()];
  }

  let missing: string[] = [];
  function connect(index: number): boolean {
    if (index === choices.length) {
      missing = disconnected();
      return missing.length === 0;
    }
    for (const entry of choices[index]) {
      if (chosen.has(entry.widget_name)) continue;
      chosen.set(entry.widget_name, entry);
      if (connect(index + 1)) return true;
      chosen.delete(entry.widget_name);
    }
    return false;
  }
  if (!connect(0)) {
    throw new Error(`Talents not connected to the start of the ${domain} tree: ${missing.join(", ")}`);
  }
  return { talents: [...chosen.values()].map((entry) => entry.internal_name), talentSlots };
}

export function profileIdFromPath(buildPath: string): string {
  const base = buildPath.replace(/^.*[\\/]/, "").replace(/\.json$/i, "").replace(/^\d+-/, "");
  return base.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, MAX_ID_LENGTH) || "build";
}

export function buildToUserProfile(
  build: CanonicalBuild,
  options: { id: string; name?: string; source?: string },
  ctx: ProfileExportContext,
): ProfileExportResult {
  if (!/^[A-Za-z0-9_]+$/.test(options.id) || options.id.length > MAX_ID_LENGTH) {
    throw new Error(`profile id "${options.id}" must be 1-${MAX_ID_LENGTH} letters, digits or underscores`);
  }
  const classId = resolvedId(build.class);
  const domain = resolveClassDomain(classId);
  if (!classId || !domain) {
    throw new Error(`build class "${label(build.class)}" is not resolved to a class`);
  }

  const warnings: string[] = [];
  const weaponFor = (slot: string): WeaponEntry => {
    const weapon = (build.weapons ?? []).find((candidate) => candidate.slot === slot);
    if (!weapon) throw new Error(`build has no ${slot} weapon`);
    return exportWeapon(ctx, weapon, slot, warnings);
  };
  const weapons = { melee: weaponFor("melee"), ranged: weaponFor("ranged") };
  const { talents, talentSlots } = exportTalents(ctx, build, domain, warnings);
  if ((build.curios ?? []).length > 0) {
    warnings.push("curios are not exported (builds name curios, not item ids); BetterBots keeps the base template's curios");
  }

  const profile: BetterBotsUserProfile = {
    id: options.id,
    name: (options.name ?? build.title ?? options.id).slice(0, MAX_NAME_LENGTH),
    class: lastSegment(classId),
    weapons,
    talents,
  };
  if (Object.keys(talentSlots).length > 0) profile.talent_slots = talentSlots;
  const source = build.provenance?.source_url ?? options.source;
  if (source) profile.source = source;
  profile.notes = "Exported by hadrons-blessing export-betterbots-profile";

  return { profile, warnings };
}

/** Adds the profile to a profile file, replacing a profile with the same id. */
export function mergeUserProfile(existing: unknown, profile: BetterBotsUserProfile): BetterBotsProfileFile {
  if (existing === undefined) {
    return { version: BETTERBOTS_PROFILE_FILE_VERSION, profiles: [profile] };
  }
  const file = existing as Partial<BetterBotsProfileFile> | null;
  if (!file || file.version !== BETTERBOTS_PROFILE_FILE_VERSION || !Array.isArray(file.profiles)) {
    throw new Error(`existing profile file is not a version ${BETTERBOTS_PROFILE_FILE_VERSION} BetterBots profile file`);
  }
  const profiles = [...file.profiles];
  const index = profiles.findIndex((entry) => (entry as { id?: unknown } | null)?.id === profile.id);
  if (index >= 0) {
    profiles[index] = profile;
  } else {
    profiles.push(profile);
  }
  return { ...file, version: BETTERBOTS_PROFILE_FILE_VERSION, profiles };
}
