// Fills entity ui_name / loc_key from the in-game localization dump written by the loc_dump mod
// (darktide-devkit mods/loc_dump). The decompiled source carries only loc keys; the dump holds the English
// text the running game resolved for them.

import { normalizeText } from "./normalize.js";

export interface LocDumpText {
  display_name_key?: string | null;
  display_name?: string | null;
  description_key?: string | null;
  description?: string | null;
  // Talent format_values with scalar values, e.g. { tier: "II" } for "Spur {tier:%s}".
  format_values?: Record<string, string | number>;
}

export interface LocDumpItem extends LocDumpText {
  trait?: string;
  weapon_template?: string;
  weapon_family_key?: string;
  weapon_family?: string | null;
  weapon_pattern_key?: string;
  weapon_pattern?: string | null;
  weapon_mark_key?: string;
  weapon_mark?: string | null;
}

export interface LocDumpArchetype {
  archetype_name_key?: string | null;
  archetype_name?: string | null;
  archetype_title_key?: string | null;
  archetype_title?: string | null;
}

export interface LocDump {
  format?: number;
  language?: string | null;
  game_version?: string | null;
  content_revision?: string | null;
  engine_revision?: string | null;
  catalog_version?: string | null;
  archetypes?: Record<string, LocDumpArchetype>;
  items: Record<string, LocDumpItem>;
  talents: Record<string, LocDumpText>;
  // Talent tree terms by loc key; dumps before this section existed lack it.
  ui?: Record<string, { text: string | null }>;
}

export interface LocEntity {
  id: string;
  kind: string;
  domain: string;
  internal_name: string | null;
  loc_key: string | null;
  ui_name: string | null;
  [field: string]: unknown;
}

export interface LocEdge {
  type: string;
  from_entity_id: string;
  to_entity_id: string;
}

export type UnresolvedReason =
  | "no_dump_entry" // the dump has no talent / item / archetype for this internal name
  | "no_catalog_item" // no catalog item names this weapon or trait
  | "missing_localization" // the loc key exists but the game had no English string for it
  | "templated_text" // the string still carries {param} or $macro$ placeholders
  | "duplicate_name" // another blessing name family already has or would get this name
  | "placeholder_text" // unfinished game text: dev markers like "*Arc rifle" or "++REDACTED++"
  | "ambiguous"; // several different names map to this entity

export interface LocRename {
  id: string;
  previous: string;
  // null: the name now holds only within a scope (`scopedNames`), or matched none of the
  // in-game names of a split family's blessings.
  ui_name: string | null;
}

export interface LocKindStats {
  ui_name_set: number;
  loc_key_set: number;
  already_named: number;
  renamed: number;
  scoped: number;
  unresolved: number;
}

// A name that holds only within one scope, written as an alias that requires it:
// - weapon_family: a name_family whose blessings carry different in-game names ("Flesh Tearer"
//   on knives, "Flechette" on shotguns) gets no ui_name; each name holds on its weapon family;
// - slot: perks and curio traits of different slots sharing one in-game name ("Finesse" on
//   melee and ranged weapons, "Block Efficiency" on melee weapons and curios).
export interface LocScopedName {
  id: string;
  name: string;
  locKey: string | null;
  scope: { key: "weapon_family" | "slot"; value: string };
}

export interface LocApplyResult {
  stats: Record<string, LocKindStats>;
  // Existing ui_names the dump replaced: the game's English text wins over any other source.
  renamed: LocRename[];
  unresolved: Array<{ id: string; reason: UnresolvedReason }>;
  // Names not set because another entity has, gets, or is aliased to the same normalized text.
  duplicates: Array<{ id: string; name: string; other_ids: string[] }>;
  scopedNames: LocScopedName[];
  changedIds: Set<string>;
}

// Provenance of the scoped aliases loc:apply writes for `scopedNames`.
export const LOC_ALIAS_PROVENANCE = "loc-dump";

type NameMatch = { name: string; locKey: string | null } | { reason: UnresolvedReason };

const TALENT_KINDS: Record<string, true> = { talent: true, ability: true, keystone: true, aura: true, talent_modifier: true };
const TRAIT_KINDS: Record<string, true> = { weapon_trait: true, weapon_perk: true, gadget_trait: true };
const WEAPON_ITEM_PREFIX = "content/items/weapons/player/";
const PLACEHOLDER = /[{$]/;
// Dev text the game ships for unfinished strings: "*Transonic Knife", "++ PERDITUM SANCTUS ++".
const DEV_TEXT = /\*|\+\+/;
// Unfinished weapon marks ship their template code as pattern and mark: "P4" "M2" for combatsword_p4_m2.
const DEV_WEAPON_PATTERN = /^P\d+$/;
// {name} or {name:%s}, the interpolation syntax LocalizationManager._process_string substitutes.
const PARAM = /\{([A-Za-z0-9_]*):?([A-Za-z0-9.%]*)\}/g;
// weapon_trait_bespoke_<weapon family>_<blessing>: "combatknife_p1" in
// weapon_trait_bespoke_combatknife_p1_bleed_on_crit, matching weapon templates combatknife_p1_m*.
const BESPOKE_TRAIT = /^weapon_trait_bespoke_(.+?_p\d+)_/;

function textMatch(
  key: string | null | undefined,
  text: string | null | undefined,
  formatValues?: Record<string, string | number>,
): NameMatch {
  let name = text;
  if (name && formatValues) {
    name = name.replace(PARAM, (param, field: string, format: string) =>
      field in formatValues && (format === "" || format === "%s") ? String(formatValues[field]) : param,
    );
  }
  name = name?.trim();
  if (!name) return { reason: "missing_localization" };
  if (PLACEHOLDER.test(name)) return { reason: "templated_text" };
  if (DEV_TEXT.test(name)) return { reason: "placeholder_text" };
  return { name, locKey: key?.startsWith("loc_") ? key : null };
}

// Perk and curio-trait items have no display name; the card shows the description template,
// "{damage:%s} Damage (Maniacs)". Without its value placeholders that is the perk's name.
function templateName(template: string | null | undefined): string | undefined {
  return template?.replace(PARAM, " ").replace(/\s+/g, " ").trim().replace(/\.$/, "");
}

// Several catalog items (or blessings in a family) may carry one name; they must agree.
function agreeOn(matches: NameMatch[], emptyReason: UnresolvedReason): NameMatch {
  const named = matches.filter((match): match is { name: string; locKey: string | null } => "name" in match);
  if (named.length === 0) return matches[0] ?? { reason: emptyReason };
  const names = new Set(named.map((match) => match.name));
  if (names.size > 1) return { reason: "ambiguous" };
  const locKeys = new Set(named.map((match) => match.locKey));
  return { name: named[0].name, locKey: locKeys.size === 1 ? named[0].locKey : null };
}

export class LocDumpIndex {
  private readonly weaponItems = new Map<string, string[]>();
  private readonly traitItems = new Map<string, Set<string>>();

  constructor(
    private readonly dump: LocDump,
    itemTraitMap: Map<string, string>,
  ) {
    for (const [itemId, item] of Object.entries(dump.items)) {
      if (itemId.startsWith(WEAPON_ITEM_PREFIX)) {
        const name = itemId.slice(itemId.lastIndexOf("/") + 1);
        const ids = this.weaponItems.get(name) ?? [];
        ids.push(itemId);
        this.weaponItems.set(name, ids);
      }
      if (item.trait) this.addTraitItem(item.trait, itemId);
    }
    for (const [itemId, trait] of itemTraitMap) {
      if (trait) this.addTraitItem(trait, itemId);
    }
  }

  private addTraitItem(trait: string, itemId: string): void {
    const ids = this.traitItems.get(trait) ?? new Set<string>();
    ids.add(itemId);
    this.traitItems.set(trait, ids);
  }

  talent(internalName: string): NameMatch {
    const entry = this.dump.talents[internalName];
    if (!entry) return { reason: "no_dump_entry" };
    return textMatch(entry.display_name_key, entry.display_name, entry.format_values);
  }

  archetype(internalName: string): NameMatch {
    const entry = this.dump.archetypes?.[internalName];
    if (!entry) return { reason: "no_dump_entry" };
    return textMatch(entry.archetype_name_key, entry.archetype_name);
  }

  // HB names weapons "<pattern> <mark> <family>" ("Achlys Mk I Power Maul"), the in-game
  // card's lore parts. The item's own display_name string differs for many weapons
  // ("Mk III Branx Pattern Arbites Shock Maul"), so it is not used.
  weapon(internalName: string): NameMatch {
    const ids = this.weaponItems.get(internalName);
    if (!ids) return { reason: "no_catalog_item" };
    if (ids.length > 1) return { reason: "ambiguous" };
    const item = this.dump.items[ids[0]];
    const parts = [item.weapon_pattern, item.weapon_mark, item.weapon_family].map((part) => part?.trim());
    if (!parts.every(Boolean)) return { reason: "missing_localization" };
    if (DEV_WEAPON_PATTERN.test(parts[0]!)) return { reason: "placeholder_text" };
    return textMatch(item.display_name_key, parts.join(" "));
  }

  trait(internalName: string): NameMatch {
    const ids = this.traitItems.get(internalName);
    if (!ids) return { reason: "no_catalog_item" };
    const matches: NameMatch[] = [];
    for (const itemId of ids) {
      const item = this.dump.items[itemId];
      if (!item) {
        matches.push({ reason: "no_dump_entry" });
      } else if (item.display_name_key == null && item.description_key) {
        matches.push(textMatch(item.description_key, templateName(item.description)));
      } else {
        matches.push(textMatch(item.display_name_key, item.display_name));
      }
    }
    return agreeOn(matches, "no_dump_entry");
  }
}

function emptyStats(): LocKindStats {
  return { ui_name_set: 0, loc_key_set: 0, already_named: 0, renamed: 0, scoped: 0, unresolved: 0 };
}

function entitySlot(entity: LocEntity): string | null {
  const attributes = entity.attributes;
  if (attributes == null || typeof attributes !== "object" || !("slot" in attributes)) return null;
  return typeof attributes.slot === "string" ? attributes.slot : null;
}

/**
 * Sets ui_name from the dump in place, replacing a differing existing name (reported in
 * `renamed`), and fills a null loc_key. An entity the dump has no usable name for keeps
 * its ui_name.
 *
 * The ground-truth index rejects two entities whose ui_names normalize to the same text
 * (detectUnsafeAliasCollisions in ground-truth-index.ts), so:
 * - weapon_trait entities get only a loc_key: every weapon's copy of a blessing shares its
 *   in-game name, which belongs to the blessing's name_family (via instance_of edges);
 * - perks and curio traits the dump gives one name, each in a different slot, get no
 *   ui_name (an existing one is dropped); `scopedNames` lists each with its slot;
 * - any other dump name that another entity keeps, is also given, or that a fuzzy curated
 *   alias (`reservedNames`) gives to a different entity, is not set and is reported in
 *   `duplicates`; an unnamed entity is also reported as `duplicate_name`;
 * - a name_family whose blessings carry different in-game names gets no new ui_name and
 *   loses one that none of its blessings carry; `scopedNames` lists each name with the
 *   weapon family it holds on.
 */
export function applyLocalizationDump(
  entities: LocEntity[],
  edges: LocEdge[],
  index: LocDumpIndex,
  reservedNames: Map<string, Set<string>> = new Map(),
): LocApplyResult {
  const result: LocApplyResult = {
    stats: {},
    renamed: [],
    unresolved: [],
    duplicates: [],
    scopedNames: [],
    changedIds: new Set(),
  };
  const byId = new Map(entities.map((entity) => [entity.id, entity]));
  const familyMembers = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.type !== "instance_of") continue;
    const members = familyMembers.get(edge.to_entity_id) ?? [];
    members.push(edge.from_entity_id);
    familyMembers.set(edge.to_entity_id, members);
  }

  const traitMatch = (id: string): NameMatch => {
    const member = byId.get(id);
    return member?.internal_name ? index.trait(member.internal_name) : { reason: "no_dump_entry" };
  };
  // Weapon families as build canonicalization derives them: the weapon template minus `_m<n>`.
  const weaponFamilies = new Set(
    entities.filter((entity) => entity.kind === "weapon" && entity.internal_name)
      .map((entity) => entity.internal_name!.replace(/_m\d+$/, "")),
  );
  // Ambiguous name_family -> every in-game name its blessings carry.
  const splitFamilyNames = new Map<string, Set<string>>();

  const matches: Array<[LocEntity, NameMatch]> = [];
  for (const entity of entities) {
    if (TALENT_KINDS[entity.kind] && entity.internal_name) {
      matches.push([entity, index.talent(entity.internal_name)]);
    } else if (entity.kind === "class" && entity.internal_name) {
      matches.push([entity, index.archetype(entity.internal_name)]);
    } else if (entity.kind === "weapon" && entity.internal_name) {
      matches.push([entity, index.weapon(entity.internal_name)]);
    } else if (TRAIT_KINDS[entity.kind] && entity.internal_name) {
      matches.push([entity, index.trait(entity.internal_name)]);
    } else if (entity.kind === "name_family" && familyMembers.has(entity.id)) {
      const memberIds = familyMembers.get(entity.id)!;
      const match = agreeOn(memberIds.map(traitMatch), "no_dump_entry");
      matches.push([entity, match]);
      if ("reason" in match && match.reason === "ambiguous") {
        const names = new Set<string>();
        const seen = new Set<string>();
        for (const memberId of memberIds) {
          const memberMatch = traitMatch(memberId);
          if (!("name" in memberMatch)) continue;
          names.add(memberMatch.name);
          const weaponFamily = BESPOKE_TRAIT.exec(byId.get(memberId)?.internal_name ?? "")?.[1];
          if (!weaponFamily || !weaponFamilies.has(weaponFamily) || seen.has(`${weaponFamily}\n${memberMatch.name}`)) continue;
          seen.add(`${weaponFamily}\n${memberMatch.name}`);
          result.scopedNames.push({
            id: entity.id, name: memberMatch.name, locKey: memberMatch.locKey, scope: { key: "weapon_family", value: weaponFamily },
          });
        }
        splitFamilyNames.set(entity.id, names);
      }
    }
  }

  const named = (entity: LocEntity, match: NameMatch): match is { name: string; locKey: string | null } =>
    entity.kind !== "weapon_trait" && "name" in match;

  // Normalized name -> every entity that keeps, gets, or is aliased to it. An entity the dump
  // names claims the dump name only: its current ui_name is about to be replaced.
  const owners = new Map<string, Set<string>>();
  const claim = (name: string, id: string) => {
    const key = normalizeText(name);
    const ids = owners.get(key) ?? new Set<string>();
    ids.add(id);
    owners.set(key, ids);
  };
  const dumpNamed = new Set<string>();
  for (const [entity, match] of matches) {
    if (named(entity, match)) {
      claim(match.name, entity.id);
      dumpNamed.add(entity.id);
    }
  }
  for (const [name, ids] of reservedNames) for (const id of ids) claim(name, id);
  for (const entity of entities) if (entity.ui_name && !dumpNamed.has(entity.id)) claim(entity.ui_name, entity.id);

  // Slot of a dump-named perk or curio trait; null for any other owner of a name.
  const traitSlot = (id: string): string | null => {
    const owner = byId.get(id);
    return owner && dumpNamed.has(id) && TRAIT_KINDS[owner.kind] ? entitySlot(owner) : null;
  };

  for (let [entity, match] of matches) {
    let scopedSlot: string | null = null;
    if (named(entity, match)) {
      const others = [...owners.get(normalizeText(match.name))!].filter((id) => id !== entity.id);
      const slots = [entity.id, ...others].map(traitSlot);
      if (others.length > 0 && slots.every(Boolean) && new Set(slots).size === slots.length) {
        scopedSlot = slots[0];
      } else if (others.length > 0) {
        result.duplicates.push({ id: entity.id, name: match.name, other_ids: others.sort() });
        match = { reason: "duplicate_name" };
      }
    }

    const statsKey = `${entity.domain}/${entity.kind}`;
    const stats = (result.stats[statsKey] ??= emptyStats());

    if (!("name" in match)) {
      const splitNames = splitFamilyNames.get(entity.id);
      if (entity.ui_name != null && splitNames && !splitNames.has(entity.ui_name)) {
        stats.renamed++;
        result.renamed.push({ id: entity.id, previous: entity.ui_name, ui_name: null });
        result.changedIds.add(entity.id);
        entity.ui_name = null;
      }
      if (entity.ui_name == null) {
        stats.unresolved++;
        result.unresolved.push({ id: entity.id, reason: match.reason });
      } else {
        stats.already_named++;
      }
      continue;
    }

    // weapon_trait names live on their name_family; see the function comment.
    if (scopedSlot) {
      stats.scoped++;
      result.scopedNames.push({ id: entity.id, name: match.name, locKey: match.locKey, scope: { key: "slot", value: scopedSlot } });
      if (entity.ui_name != null) {
        result.renamed.push({ id: entity.id, previous: entity.ui_name, ui_name: null });
        result.changedIds.add(entity.id);
        entity.ui_name = null;
      }
    } else if (entity.kind !== "weapon_trait") {
      if (entity.ui_name == null) {
        stats.ui_name_set++;
        result.changedIds.add(entity.id);
      } else if (entity.ui_name !== match.name) {
        stats.renamed++;
        result.renamed.push({ id: entity.id, previous: entity.ui_name, ui_name: match.name });
        result.changedIds.add(entity.id);
      } else {
        stats.already_named++;
      }
      entity.ui_name = match.name;
    }

    if (entity.loc_key == null && match.locKey) {
      entity.loc_key = match.locKey;
      stats.loc_key_set++;
      result.changedIds.add(entity.id);
    }
  }

  return result;
}
