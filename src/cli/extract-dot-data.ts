/**
 * Extract damage-over-time (DoT) data from the Darktide source.
 *
 * Writes data/ground-truth/generated/dot-data.json with:
 * - dot_buffs: every interval buff whose interval_func runs Attack.execute with
 *   a buff damage profile (burn, phosphor burn, soulblaze, bleed, toxin), with
 *   its tick data (weapon_buff_templates.lua, ticks in interval_buff.lua:30-48)
 * - proc_applications: proc buffs that add DoT stacks on hit
 *   (weapon on_equip procs and blessing base templates)
 * - flamer_gas_templates / burninating_templates / burninating_traits: the
 *   flamer-style stack application (action_flamer_gas.lua:168-178,360-394)
 * - shotshell_applications: pellet shells with buff_to_add
 *   (action_shoot_pellets.lua:746-774)
 * - weapons: each weapon template that applies a DoT natively and how
 * - breed_dot_damage_multipliers: breed dot_damage_multiplier tables
 *   (damage_calculation.lua:834-846)
 *
 * Usage: npm run dots:build
 */

import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join, relative, basename } from "node:path";
import { validateSourceSnapshot } from "../lib/validate.js";
import { isCliEntryPoint, runCliMain } from "../lib/cli.js";
import { GENERATED_ROOT } from "../lib/paths.js";
import { extractTemplateBlocks, parseLuaTable } from "../lib/lua-data-reader.js";
import type { LuaValue, TemplateBlock } from "../lib/lua-data-reader.js";
import { findBalancedBrace, tableAssignedAt } from "../lib/lua-blocks.js";
import type {
  BurninatingTemplate,
  BurninatingTrait,
  DotBuff,
  FlamerGasTemplate,
  ProcApplication,
  ShotshellApplication,
  WeaponDotEntry,
} from "../lib/dot-model.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRecord = Record<string, any>;

// -- Helpers ------------------------------------------------------------------

function stripPrefix(value: string): string {
  const dot = value.lastIndexOf(".");
  return dot === -1 ? value : value.slice(dot + 1);
}

function refName(value: LuaValue | undefined): string | null {
  if (value && typeof value === "object" && !Array.isArray(value) && "$ref" in value) {
    return stripPrefix(String(value.$ref));
  }
  return typeof value === "string" ? value : null;
}

function asRecord(value: LuaValue | undefined): AnyRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as AnyRecord) : null;
}

function num(value: LuaValue | undefined): number | null {
  return typeof value === "number" ? value : null;
}

function stringList(value: LuaValue | undefined): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => refName(v)).filter((v): v is string => v !== null);
}

/** 1-based line of `<var>.<name> =` (or a `\t<name> =` entry of a local table) in the raw Lua source. */
export function blockLine(luaSource: string, name: string): number | null {
  const match = new RegExp(`^(?:\\w+\\.|\\t)${name}\\s*=`, "m").exec(luaSource);
  if (!match) return null;
  return luaSource.slice(0, match.index).split("\n").length;
}

/**
 * Resolve every template block to a flat table: inline blocks as parsed,
 * clones as their (recursively resolved) source merged with patches.
 */
export function resolveTemplateBlocks(luaSource: string): Map<string, AnyRecord> {
  const { blocks } = extractTemplateBlocks(luaSource);
  const byName = new Map<string, TemplateBlock>(blocks.map((b) => [b.name, b]));
  const resolved = new Map<string, AnyRecord>();

  const resolve = (name: string, seen: Set<string>): AnyRecord | null => {
    if (resolved.has(name)) return resolved.get(name)!;
    const block = byName.get(name);
    if (!block || seen.has(name)) return null;
    seen.add(name);
    let base: AnyRecord | null = null;
    if (block.type === "inline") {
      base = asRecord(block.parsed) ?? {};
    } else if (block.type === "clone" && block.cloneSource && !block.cloneExternal) {
      base = resolve(block.cloneSource, seen);
    }
    if (!base) return null;
    const out = { ...base, ...block.patches };
    resolved.set(name, out);
    return out;
  };

  for (const block of blocks) resolve(block.name, new Set());
  return resolved;
}

// -- Parsers ------------------------------------------------------------------

/**
 * DoT buffs: interval buffs whose interval_func calls Attack.execute with a
 * DamageProfileTemplates entry and a stack-scaled power level
 * (weapon_buff_templates.lua:50-78 flamer_assault, :1493-1523 neurotoxin_interval_buff3).
 */
export function parseDotBuffs(luaSource: string, sourcePath: string): Record<string, DotBuff> {
  const out: Record<string, DotBuff> = {};
  for (const [name, t] of resolveTemplateBlocks(luaSource)) {
    if (t.class_name !== "interval_buff") continue;
    const body = asRecord(t.interval_func)?.$func;
    if (typeof body !== "string" || !body.includes("Attack.execute")) continue;
    const profile = body.match(/DamageProfileTemplates\.(\w+)/)?.[1];
    const damageType = body.match(/"damage_type",\s*damage_types\.(\w+)/)?.[1];
    const scale = body.match(/local power_level\s*=\s*\w+\s*\*\s*([\d.]+)/)?.[1];
    if (!profile || !damageType || !scale || !body.includes("stack_count")) continue;
    const interval = num(t.interval);
    const maxStacks = num(t.max_stacks);
    if (interval == null || maxStacks == null) continue;
    out[name] = {
      name,
      source: `${sourcePath}:${blockLine(luaSource, name)}`,
      duration: num(t.duration),
      interval,
      max_stacks: maxStacks,
      max_stacks_cap: num(t.max_stacks_cap),
      refresh_duration_on_stack: t.refresh_duration_on_stack === true,
      interval_stack_removal: t.interval_stack_removal === true,
      keywords: stringList(t.keywords),
      damage_profile: profile,
      damage_type: damageType,
      power_curve: /\(3 - 2 \*/.test(body) ? "smoothstep" : "linear",
      power_level_scale: Number(scale),
    };
  }
  return out;
}

/**
 * Proc buffs that add DoT stacks to the hit target. Two shapes exist:
 * - number_of_dots + debuff lists, looped per stack (weapon_buff_templates.lua:1378-1411)
 * - target_buff_data + BuffUtils.add_debuff_on_hit_proc (buff_utils.lua:37-90)
 */
export function parseProcApplications(
  luaSource: string,
  sourcePath: string,
  dotBuffNames: ReadonlySet<string>,
  origin: ProcApplication["origin"],
): Record<string, ProcApplication> {
  const out: Record<string, ProcApplication> = {};
  for (const [name, t] of resolveTemplateBlocks(luaSource)) {
    if (t.class_name !== "proc_buff") continue;
    const text = JSON.stringify(t);
    const procEvents = Object.keys(asRecord(t.proc_events) ?? {}).map(stripPrefix);
    const checkFuncs = [...new Set([...text.matchAll(/CheckProcFunctions\.(\w+)/g)].map((m) => m[1]))];
    const attack = checkFuncs.some((f) => f.includes("ranged")) ? "ranged"
      : checkFuncs.some((f) => f.includes("melee")) ? "melee" : "any";
    const damageProfileGate = text.match(/projectile_name ~= \\"(\w+)\\"/)?.[1] ?? null;
    const sticky = /on_damage_dealt[^$]*\$func[^}]*sticky_attack/.test(text);
    const target = asRecord(t.target_buff_data);

    let app: Omit<ProcApplication, "name" | "source" | "origin" | "proc_events" | "check_funcs" | "attack" | "damage_profile_gate" | "sticky_damage_dealt_proc"> | null = null;
    if (target) {
      const buff = refName(target.internal_buff_name);
      const base = num(target.num_stacks_on_proc);
      if (buff && base != null) {
        app = {
          stacks: { base, special: num(target.num_stacks_on_proc_special), crit: 0, weakspot: 0 },
          debuffs: [buff],
          debuffs_special: null,
          application_max_stacks: num(target.max_stacks),
          allow_weapon_special: typeof target.allow_weapon_special === "boolean" ? target.allow_weapon_special : null,
        };
      }
    } else if (num(t.number_of_dots) != null) {
      const debuffs = stringList(t.special_disabled_hit_debuffs ?? t.debuffs_to_add);
      const special = t.special_enabled_hit_debuffs ? stringList(t.special_enabled_hit_debuffs) : null;
      app = {
        stacks: {
          base: num(t.number_of_dots)!,
          special: num(t.number_of_dots_special),
          crit: num(t.extra_dots_crit) ?? 0,
          weakspot: num(t.extra_dots_weakspots) ?? 0,
        },
        debuffs,
        debuffs_special: special,
        application_max_stacks: null,
        allow_weapon_special: null,
      };
    }
    if (!app) continue;
    const touchesDot = [...app.debuffs, ...(app.debuffs_special ?? [])].some((d) => dotBuffNames.has(d));
    if (!touchesDot) continue;
    out[name] = {
      name,
      source: `${sourcePath}:${blockLine(luaSource, name)}`,
      origin,
      proc_events: procEvents,
      check_funcs: checkFuncs,
      attack,
      damage_profile_gate: damageProfileGate,
      sticky_damage_dealt_proc: sticky,
      ...app,
    };
  }
  return out;
}

/** flamer_gas_templates.lua: which DoT buff a flame applies and how many stacks per application. */
export function parseFlamerGasTemplates(luaSource: string, sourcePath: string): Record<string, FlamerGasTemplate> {
  const out: Record<string, FlamerGasTemplate> = {};
  for (const [name, t] of resolveTemplateBlocks(luaSource)) {
    const buff = refName(t.dot_buff_name);
    if (!buff) continue;
    out[name] = {
      name,
      source: `${sourcePath}:${blockLine(luaSource, name)}`,
      dot_buff_name: buff,
      num_stacks_base: num(t.num_stacks_base) ?? 0,
      num_stacks_hit_mass_limit: num(t.num_stacks_hit_mass_limit) ?? 0,
      num_extra_stacks_crit: num(t.num_extra_stacks_crit) ?? 0,
      damage_profile: JSON.stringify(t).match(/DamageProfileTemplates\.(\w+)/)?.[1] ?? null,
    };
  }
  return out;
}

/** Parse the first `local <name> = { ... }` table literal in a settings file. */
function parseLocalTable(luaSource: string): AnyRecord {
  const start = luaSource.search(/^local\s+\w+\s*=\s*\{/m);
  if (start === -1) return {};
  const open = luaSource.indexOf("{", start);
  const close = findBalancedBrace(luaSource, open);
  return asRecord(parseLuaTable(luaSource.slice(open, close + 1))) ?? {};
}

/** weapon_burninating_templates.lua: per-weapon lerped flamer stack cap and application rate. */
export function parseBurninatingTemplates(luaSource: string, sourcePath: string): Record<string, BurninatingTemplate> {
  const out: Record<string, BurninatingTemplate> = {};
  for (const [name, raw] of Object.entries(parseLocalTable(luaSource))) {
    const t = asRecord(raw as LuaValue);
    const ms = asRecord(t?.max_stacks);
    const rate = asRecord(t?.stack_application_rate);
    if (!t || !ms || !rate) continue;
    out[name] = {
      name,
      source: `${sourcePath}:${blockLine(luaSource, name)}`,
      initial_burn_delay: num(t.initial_burn_delay),
      max_stacks: { lerp_basic: ms.lerp_basic, lerp_perfect: ms.lerp_perfect },
      stack_application_rate: { lerp_basic: rate.lerp_basic, lerp_perfect: rate.lerp_perfect },
    };
  }
  return out;
}

/** burninating_trait_templates.lua: stat ranges and perk bonuses feeding the burninating lerp t. */
export function parseBurninatingTraits(luaSource: string, sourcePath: string): Record<string, BurninatingTrait> {
  const out: Record<string, BurninatingTrait> = {};
  for (const block of extractTemplateBlocks(luaSource).blocks) {
    const name = block.name;
    const rows = Array.isArray(block.parsed) ? block.parsed : [];
    const values: BurninatingTrait["values"] = {};
    for (const row of rows) {
      if (!Array.isArray(row) || typeof row[0] !== "string") continue;
      const value = row[row.length - 1];
      const range = asRecord(value);
      if (typeof value === "number") values[row[0]] = value;
      else if (range && typeof range.min === "number" && typeof range.max === "number") {
        values[row[0]] = { min: range.min, max: range.max };
      }
    }
    out[name] = { name, source: `${sourcePath}:${blockLine(luaSource, name)}`, values };
  }
  return out;
}

/** shotgun_shotshell_templates.lua: shells whose impact adds a DoT buff per pellet hit. */
export function parseShotshellApplications(
  luaSource: string,
  sourcePath: string,
  dotBuffNames: ReadonlySet<string>,
): Record<string, ShotshellApplication> {
  const out: Record<string, ShotshellApplication> = {};
  for (const [name, t] of resolveTemplateBlocks(luaSource)) {
    const impact = asRecord(asRecord(t.damage)?.impact);
    const buff = refName(impact?.buff_to_add);
    if (!impact || !buff || !dotBuffNames.has(buff)) continue;
    const minHits: Record<string, number> = {};
    for (const [armor, n] of Object.entries(asRecord(t.min_num_hits) ?? {})) {
      if (typeof n === "number") minHits[stripPrefix(armor)] = n;
    }
    // Defaults from action_shoot_pellets.lua:759-761.
    out[name] = {
      name,
      source: `${sourcePath}:${blockLine(luaSource, name)}`,
      buff,
      damage_profile: refName(impact.damage_profile),
      num_pellets: num(t.num_pellets),
      max_stacks: num(impact.max_stacks) ?? 31,
      max_stack_per_attack: num(impact.max_stack_per_attack) ?? 31,
      stacks_per_pellet: num(impact.stacks_per_pellet) ?? 1,
      min_num_hits: minHits,
    };
  }
  return out;
}

/**
 * One weapon template file: on_equip buffs, flamer gas actions, shotshell
 * actions and the burninating template. Action names come from the nearest
 * enclosing `\taction_x = {` header.
 */
export function parseWeaponDotRefs(luaSource: string, sourcePath: string, weaponTemplate: string): WeaponDotEntry {
  const lines = luaSource.split("\n");
  const headers: Array<{ name: string; line: number }> = [];
  lines.forEach((l, i) => {
    const m = l.match(/^\t(action_\w+) = \{/);
    if (m) headers.push({ name: m[1], line: i });
  });
  const actionAt = (line: number) => {
    let idx = -1;
    for (let h = 0; h < headers.length && headers[h].line <= line; h++) idx = h;
    if (idx === -1) return null;
    const block = lines.slice(headers[idx].line, headers[idx + 1]?.line ?? lines.length).join("\n");
    return { action: headers[idx].name, kind: block.match(/^\t\tkind = "(\w+)"/m)?.[1] ?? null };
  };

  const entry: WeaponDotEntry = {
    weapon_template: weaponTemplate,
    source: sourcePath,
    on_equip_applications: [],
    flamer_actions: [],
    burninating_template: null,
    burninating_traits: [],
    shotshell_actions: [],
  };

  const buffsTable = tableAssignedAt(luaSource, "weapon_template.buffs");
  if (buffsTable) entry.on_equip_applications = stringList(asRecord(parseLuaTable(buffsTable))?.on_equip);
  entry.burninating_template = luaSource.match(/^weapon_template\.burninating_template = "(\w+)"/m)?.[1] ?? null;
  entry.burninating_traits = [...new Set([...luaSource.matchAll(/burninating_trait_templates\.(\w+)/g)].map((m) => m[1]))];

  lines.forEach((l, i) => {
    const gas = l.match(/flamer_gas_template = FlamerGasTemplates\.(\w+)/);
    const shell = l.match(/(shotshell\w*) = ShotshellTemplates\.(\w+)/);
    const action = (gas || shell) ? actionAt(i) : null;
    if (!action) return;
    const ref = { ...action, source: `${sourcePath}:${i + 1}` };
    if (gas) entry.flamer_actions.push({ ...ref, flamer_gas_template: gas[1] });
    if (shell) entry.shotshell_actions.push({ ...ref, slot: shell[1], shotshell: shell[2] });
  });
  return entry;
}

/** `dot_damage_multiplier = { [damage_types.x] = n }` in a breed file. */
export function parseBreedDotMultiplier(luaSource: string): { breed: string; multipliers: Record<string, number>; line: number } | null {
  const at = luaSource.search(/^\tdot_damage_multiplier = \{/m);
  const breed = luaSource.match(/^local breed_name = "(\w+)"/m)?.[1];
  if (at === -1 || !breed) return null;
  const open = luaSource.indexOf("{", at);
  const table = asRecord(parseLuaTable(luaSource.slice(open, findBalancedBrace(luaSource, open) + 1))) ?? {};
  const multipliers: Record<string, number> = {};
  for (const [k, v] of Object.entries(table)) if (typeof v === "number") multipliers[stripPrefix(k)] = v;
  return { breed, multipliers, line: luaSource.slice(0, at).split("\n").length };
}

function luaFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...luaFiles(p));
    else if (name.endsWith(".lua")) out.push(p);
  }
  return out;
}

// -- Main ---------------------------------------------------------------------

if (isCliEntryPoint(import.meta.url)) {
  await runCliMain("dots:build", async () => {
    const snapshot = validateSourceSnapshot();
    const root = snapshot.source_root;
    const read = (rel: string) => readFileSync(join(root, rel), "utf8");

    const weaponBuffsPath = "scripts/settings/buff/weapon_buff_templates.lua";
    const traitBuffsPath = "scripts/settings/buff/weapon_traits_buff_templates/base_weapon_trait_buff_templates.lua";
    const gasPath = "scripts/settings/projectile/flamer_gas_templates.lua";
    const burnPath = "scripts/settings/equipment/weapon_handling_templates/weapon_burninating_templates.lua";
    const burnTraitPath = "scripts/settings/equipment/weapon_templates/weapon_trait_templates/burninating_trait_templates.lua";
    const shellPath = "scripts/settings/equipment/weapon_templates/shotguns/settings_templates/shotgun_shotshell_templates.lua";

    const dotBuffs = parseDotBuffs(read(weaponBuffsPath), weaponBuffsPath);
    const dotNames = new Set(Object.keys(dotBuffs));
    const procApplications = {
      ...parseProcApplications(read(weaponBuffsPath), weaponBuffsPath, dotNames, "weapon"),
      ...parseProcApplications(read(traitBuffsPath), traitBuffsPath, dotNames, "blessing"),
    };
    const flamerGas = parseFlamerGasTemplates(read(gasPath), gasPath);
    const shotshells = parseShotshellApplications(read(shellPath), shellPath, dotNames);

    const weaponDir = join(root, "scripts/settings/equipment/weapon_templates");
    const weapons: WeaponDotEntry[] = [];
    for (const file of luaFiles(weaponDir).sort()) {
      if (file.includes("settings_templates") || file.includes("weapon_trait_templates")) continue;
      const rel = relative(root, file);
      const entry = parseWeaponDotRefs(readFileSync(file, "utf8"), rel, basename(file, ".lua"));
      entry.on_equip_applications = entry.on_equip_applications.filter((b) => procApplications[b]?.origin === "weapon");
      entry.flamer_actions = entry.flamer_actions.filter((a) => flamerGas[a.flamer_gas_template]);
      entry.shotshell_actions = entry.shotshell_actions.filter((a) => shotshells[a.shotshell]);
      if (entry.on_equip_applications.length || entry.flamer_actions.length || entry.shotshell_actions.length) {
        weapons.push(entry);
      }
    }

    const breedMultipliers: Record<string, { source: string; multipliers: Record<string, number> }> = {};
    for (const file of luaFiles(join(root, "scripts/settings/breed/breeds")).sort()) {
      const parsed = parseBreedDotMultiplier(readFileSync(file, "utf8"));
      if (parsed) breedMultipliers[parsed.breed] = { source: `${relative(root, file)}:${parsed.line}`, multipliers: parsed.multipliers };
    }

    const output = {
      source_snapshot_id: snapshot.id,
      generated_at: new Date().toISOString(),
      dot_buffs: dotBuffs,
      proc_applications: procApplications,
      flamer_gas_templates: flamerGas,
      burninating_templates: parseBurninatingTemplates(read(burnPath), burnPath),
      burninating_traits: parseBurninatingTraits(read(burnTraitPath), burnTraitPath),
      shotshell_applications: shotshells,
      weapons,
      breed_dot_damage_multipliers: breedMultipliers,
    };

    mkdirSync(GENERATED_ROOT, { recursive: true });
    writeFileSync(join(GENERATED_ROOT, "dot-data.json"), JSON.stringify(output, null, 2) + "\n");
    console.log(`Wrote dot-data.json (${Object.keys(dotBuffs).length} DoT buffs, ${weapons.length} weapons)`);
  });
}
