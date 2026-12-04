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
  /** Source file and line of the template. */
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
      perks[block.name] = { slot, stat: null, format_type: null, tiers: null, source };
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

    perks[block.name] = { slot, stat: path[path.length - 1], format_type: formatType, tiers, source };
  }

  return perks;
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
