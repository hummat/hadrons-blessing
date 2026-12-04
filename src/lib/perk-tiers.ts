// Weapon perk and curio trait tier tables, read from the decompiled source by
// `npm run perks:build` (src/cli/extract-perk-tiers.ts) into
// data/ground-truth/generated/perk-tiers.json.
//
// Each perk (weapon_perks_melee.lua, weapon_perks_ranged.lua) and curio trait
// (gadget_traits_common.lua) defines four rank buffs plus a `format_values` entry
// that tells the game which stat to show and how. A tier value here is that shown
// number the way TraitValueParser (scripts/utilities/trait_value_parser.lua)
// computes it: `percentage` values are value_manipulation(v) or v * 100 and are
// stored as fractions (/100); `number` values are value_manipulation(v) or v.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { extractTemplateBlocks } from "./lua-data-reader.js";
import { loadSourceSnapshotManifest } from "./load.js";
import { GENERATED_ROOT } from "./paths.js";

export type PerkSlot = "melee" | "ranged" | "curio";

export interface PerkTierEntry {
  slot: PerkSlot;
  /** stat_buffs key the in-game description shows; null when the source defines none. */
  stat: string | null;
  format_type: string | null;
  /** Shown value for ranks 1-4; null when the source rank buffs are empty (value set elsewhere). */
  tiers: number[] | null;
  /**
   * Raw stat_buffs of ranks 1-4 by bare stat name, the values the game applies (trait_override
   * replaces the buff template's stat_buffs); null when untiered or a rank sets no stat_buffs.
   */
  ranks: Array<Record<string, number>> | null;
  /** Untiered curio traits only: the value the curio's buff template rolls (see extractCurioMainStats). */
  main_stat: CurioMainStat | null;
  /** Source file and line of the template. */
  source: string;
}

/**
 * The stat an untiered curio trait (a curio's main stat) sets and the range it rolls in:
 * lerped_stat_buffs min/max, stepped stat_buffs steps, or one flat stat_buffs value. The
 * shown value equals the stat value (DISPLAY.percentage shows value * 100 as a percent).
 */
export interface CurioMainStat {
  stat: string;
  min: number;
  max: number;
  source: string;
}

export interface PerkTierData {
  source_snapshot_id: string;
  generated_at: string;
  perks: Record<string, PerkTierEntry>;
}

export const PERK_TIERS_PATH = join(GENERATED_ROOT, "perk-tiers.json");

export const PERK_SOURCE_FILES: ReadonlyArray<{ slot: PerkSlot; path: string }> = [
  { slot: "melee", path: "scripts/settings/equipment/weapon_traits/weapon_perks_melee.lua" },
  { slot: "ranged", path: "scripts/settings/equipment/weapon_traits/weapon_perks_ranged.lua" },
  { slot: "curio", path: "scripts/settings/equipment/gadget_traits/gadget_traits_common.lua" },
];

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Expected a table for ${what}`);
  }
  return value as Record<string, unknown>;
}

/** `{ $ref: "stat_buffs.x" }` path parts become the bracket key the parser stores. */
function pathKey(part: unknown, what: string): string {
  if (typeof part === "string") return part;
  const ref = asRecord(part, what).$ref;
  if (typeof ref !== "string") throw new Error(`Unsupported path element in ${what}`);
  return ref;
}

/**
 * The value_manipulation bodies the perk files use: `return 100 - value * 100`
 * (reductions stored as multipliers) and `return -value * 100` (negative modifiers).
 * Any other body fails the build instead of producing a wrong tier.
 */
function parseValueManipulation(body: string, what: string): (value: number) => number {
  const match = body.replace(/^\s*\(\s*value\s*\)/, "").trim()
    .match(/^return\s+(?:(\d+(?:\.\d+)?)\s*-\s*)?(-)?value\s*\*\s*(\d+(?:\.\d+)?)$/);
  if (!match) throw new Error(`Unsupported value_manipulation in ${what}: ${body.trim()}`);
  const offset = match[1] == null ? 0 : Number(match[1]);
  const factor = Number(match[3]) * (match[2] ? -1 : 1);
  return match[1] == null ? (value) => value * factor : (value) => offset - value * factor;
}

function round(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

function templateLine(luaSource: string, name: string): number {
  const index = luaSource.search(new RegExp(`^\\w+\\.${name} = \\{`, "m"));
  if (index < 0) throw new Error(`Template ${name} not found in source text`);
  return luaSource.slice(0, index).split("\n").length;
}

/** Tier table for every template in one perk/curio trait source file. */
export function extractPerkTiers(luaSource: string, slot: PerkSlot, sourcePath: string): Record<string, PerkTierEntry> {
  const perks: Record<string, PerkTierEntry> = {};

  for (const block of extractTemplateBlocks(luaSource).blocks) {
    if (block.parsed == null) continue;
    const template = asRecord(block.parsed, block.name);
    const buffs = asRecord(template.buffs, `${block.name}.buffs`);
    const source = `${sourcePath}:${templateLine(luaSource, block.name)}`;
    const formatValues = template.format_values == null
      ? []
      : Object.entries(asRecord(template.format_values, `${block.name}.format_values`));

    if (formatValues.length === 0) {
      perks[block.name] = { slot, stat: null, format_type: null, tiers: null, ranks: null, main_stat: null, source };
      continue;
    }
    if (formatValues.length > 1) {
      throw new Error(`${block.name} has ${formatValues.length} format_values; expected one`);
    }

    const [key, rawConfig] = formatValues[0];
    const what = `${block.name}.format_values.${key}`;
    const config = asRecord(rawConfig, what);
    const findValue = asRecord(config.find_value, `${what}.find_value`);
    if (findValue.find_value_type !== "trait_override") {
      throw new Error(`${what} uses find_value_type ${String(findValue.find_value_type)}; expected trait_override`);
    }
    if (!Array.isArray(findValue.path)) throw new Error(`${what}.find_value.path is not a list`);
    const path = findValue.path.map((part) => pathKey(part, what));
    const ranks = buffs[String(findValue.buff_template_name)];
    if (!Array.isArray(ranks) || ranks.length !== 4) {
      throw new Error(`${what} points at buff ${String(findValue.buff_template_name)} without four ranks`);
    }

    const formatType = typeof config.format_type === "string" ? config.format_type : null;
    const manipulation = config.value_manipulation == null
      ? null
      : parseValueManipulation(String(asRecord(config.value_manipulation, what).$func), what);

    const tiers = ranks.map((rank, index) => {
      let value: unknown = rank;
      for (const part of path) value = asRecord(value, `${what} rank ${index + 1}`)[part];
      if (typeof value !== "number") throw new Error(`${what} rank ${index + 1} has no number at ${path.join(".")}`);
      if (formatType === "percentage") return round((manipulation ? manipulation(value) : value * 100) / 100);
      return round(manipulation ? manipulation(value) : value);
    });

    const rankStatBuffs = ranks.map((rank) => {
      const statBuffs = (rank as Record<string, unknown>).stat_buffs;
      if (statBuffs == null) return null;
      return Object.fromEntries(Object.entries(asRecord(statBuffs, `${block.name} rank stat_buffs`))
        .filter((entry): entry is [string, number] => typeof entry[1] === "number")
        .map(([key, value]) => [key.replace(/^stat_buffs\./, ""), value]));
    });

    perks[block.name] = {
      slot,
      stat: path[path.length - 1],
      format_type: formatType,
      tiers,
      ranks: rankStatBuffs.every((rank) => rank != null) ? rankStatBuffs as Array<Record<string, number>> : null,
      main_stat: null,
      source,
    };
  }

  return perks;
}

export const CURIO_BUFF_TEMPLATES_PATH = "scripts/settings/buff/gadget_buff_templates.lua";

/**
 * Main-stat range of every curio buff template that sets exactly one stat, from
 * gadget_buff_templates.lua: a lerped_stat_buffs { min, max }, a stepped stat_buffs list
 * (stepped_range_buff), or a flat stat_buffs number. Tiered traits replace their template's
 * stat_buffs with rank values, so only untiered traits take these (see the perks:build CLI).
 */
export function extractCurioMainStats(luaSource: string, sourcePath: string): Record<string, CurioMainStat> {
  const mainStats: Record<string, CurioMainStat> = {};

  for (const block of extractTemplateBlocks(luaSource).blocks) {
    if (block.parsed == null) continue;
    const template = asRecord(block.parsed, block.name);
    const entries = [
      ...Object.entries(template.lerped_stat_buffs == null ? {} : asRecord(template.lerped_stat_buffs, `${block.name}.lerped_stat_buffs`)),
      ...Object.entries(template.stat_buffs == null ? {} : asRecord(template.stat_buffs, `${block.name}.stat_buffs`)),
    ];
    if (entries.length !== 1) continue;
    const [key, raw] = entries[0];
    let values: number[];
    if (typeof raw === "number") {
      values = [raw];
    } else if (Array.isArray(raw)) {
      values = raw.filter((value): value is number => typeof value === "number");
    } else {
      const range = asRecord(raw, `${block.name}.${key}`);
      values = [range.min, range.max].filter((value): value is number => typeof value === "number");
    }
    if (values.length === 0) throw new Error(`${block.name}.${key} has no numeric value`);
    mainStats[block.name] = {
      stat: key.replace(/^stat_buffs\./, ""),
      min: Math.min(...values),
      max: Math.max(...values),
      source: `${sourcePath}:${templateLine(luaSource, block.name)}`,
    };
  }

  return mainStats;
}

let cached: PerkTierData | null = null;

/**
 * Generated tier tables. Throws when the file is missing or was generated from a
 * different source snapshot than the pinned manifest.
 */
export function loadPerkTiers(): PerkTierData {
  if (cached) return cached;
  if (!existsSync(PERK_TIERS_PATH)) {
    throw new Error(`${PERK_TIERS_PATH} is missing; run npm run perks:build`);
  }
  const data = JSON.parse(readFileSync(PERK_TIERS_PATH, "utf8")) as PerkTierData;
  const manifest = loadSourceSnapshotManifest();
  const pinned = manifest != null && typeof manifest === "object" && "id" in manifest ? String(manifest.id) : null;
  if (data.source_snapshot_id !== pinned) {
    throw new Error(
      `Generated perk tiers are stale: ${PERK_TIERS_PATH} is from ${data.source_snapshot_id}, pinned snapshot is ${pinned}; run npm run perks:build`,
    );
  }
  cached = data;
  return data;
}

const VALUE_RANGE_KINDS: Record<string, true> = { weapon_perk: true, gadget_trait: true };
const RANGE_EPSILON = 1e-9;

function calcEffects(entity: Record<string, unknown>): Array<Record<string, unknown>> {
  const effects = (entity.calc as { effects?: unknown } | null | undefined)?.effects;
  return Array.isArray(effects) ? effects as Array<Record<string, unknown>> : [];
}

/** The stat_buffs a trait changes, as one key; empty when the entity records none. */
function statKey(entity: Record<string, unknown>): string {
  return [...new Set(calcEffects(entity).map((effect) => effect.stat).filter((stat) => typeof stat === "string"))].sort().join(",");
}

/**
 * The values a weapon perk or curio trait can show: its rank tiers, else the range its
 * curio main stat rolls in. Null when the source gives neither.
 */
export function traitValueRange(entity: object): [number, number] | null {
  const entry = loadPerkTiers().perks[String((entity as Record<string, unknown>).internal_name)];
  if (entry?.tiers != null) return [Math.min(...entry.tiers), Math.max(...entry.tiers)];
  return entry?.main_stat == null ? null : [entry.main_stat.min, entry.main_stat.max];
}

/**
 * Stat values a curio trait applies, by bare stat name. Endgame assumption: a build row
 * is sized at `value.max`, its fully upgraded roll, as perk_optimality treats tier 4 as
 * the target. A row without a value takes the source maximum: the tier-4 rank of a perk,
 * the top of a main stat's roll. Perk ranks map shown values to stat values linearly
 * (value_manipulation is linear), so a shown value between tiers interpolates.
 * Null for traits that are not curio traits in perk-tiers.json.
 */
export function curioTraitStatValues(internalName: string, value: { max: number } | null | undefined): Record<string, number> | null {
  const entry = loadPerkTiers().perks[internalName];
  if (entry?.slot !== "curio") return null;
  if (entry.main_stat != null) {
    return { [entry.main_stat.stat]: value?.max ?? entry.main_stat.max };
  }
  if (entry.tiers == null || entry.ranks == null) return null;
  const { tiers, ranks } = entry;
  if (value == null) return ranks[ranks.length - 1];
  let upper = tiers.findIndex((tier) => tier >= value.max - RANGE_EPSILON);
  if (upper <= 0) upper = upper === 0 ? 1 : tiers.length - 1;
  const span = tiers[upper] - tiers[upper - 1];
  const t = span === 0 ? 1 : (value.max - tiers[upper - 1]) / span;
  return Object.fromEntries(Object.keys(ranks[upper]).map((stat) => [
    stat,
    round(ranks[upper - 1][stat] + (ranks[upper][stat] - ranks[upper - 1][stat]) * t),
  ]));
}

function rangeContains(range: [number, number] | null, value: { min: number; max: number }): boolean {
  return range != null && value.min >= range[0] - RANGE_EPSILON && value.max <= range[1] + RANGE_EPSILON;
}

/**
 * Id of the trait a labelled value belongs to. A label names a stat, and some stats
 * have two traits in one slot (curio "+2-5% Toughness" is gadget_toughness_increase,
 * "+13-17% Toughness" is the innate gadget_innate_toughness_increase). When the
 * resolved trait's source range does not hold the value, the one other trait of the
 * same kind, slot and stats whose range does hold it wins; otherwise the resolved id stays.
 */
export function pickTraitByValueRange(
  resolved: object,
  value: { min: number; max: number },
  entities: Iterable<object>,
): string {
  const record = resolved as Record<string, unknown>;
  const id = String(record.id);
  const stats = statKey(record);
  if (!VALUE_RANGE_KINDS[String(record.kind)] || stats === "" || rangeContains(traitValueRange(record), value)) {
    return id;
  }
  const slot = (record.attributes as { slot?: unknown } | null | undefined)?.slot;
  const fits: string[] = [];
  for (const entity of entities as Iterable<Record<string, unknown>>) {
    if (
      entity.id !== id
      && entity.kind === record.kind
      && (entity.attributes as { slot?: unknown } | null | undefined)?.slot === slot
      && statKey(entity) === stats
      && rangeContains(traitValueRange(entity), value)
    ) {
      fits.push(String(entity.id));
    }
  }
  return fits.length === 1 ? fits[0] : id;
}
