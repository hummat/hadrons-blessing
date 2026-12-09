/**
 * Structured readers for Darktide weapon templates and the template
 * registries their actions reference (explosion, shout, chain lightning,
 * weapon handling, charge, ammo and reload templates).
 *
 * The damage-profile extractor uses these to map activated modes, control
 * actions and AoE geometry to weapon actions, and to emit per-action timing.
 * Every reader is generic over the source layout; nothing is keyed to a
 * particular weapon.
 */

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parseLuaTable, type LuaCall, type LuaValue } from "./lua-data-reader.js";
import { countBraceDepth, findBalancedBrace, tableAssignedAt } from "./lua-blocks.js";

export type LuaObj = { [key: string]: LuaValue };

const SENTINEL_KEYS = ["$ref", "$func", "$expr", "$call"];

export function isObj(v: unknown): v is LuaObj {
  return !!v && typeof v === "object" && !Array.isArray(v)
    && !SENTINEL_KEYS.some((k) => Object.prototype.hasOwnProperty.call(v, k));
}

export function refName(v: unknown): string | null {
  return v && typeof v === "object" && "$ref" in v && typeof v.$ref === "string" ? v.$ref : null;
}

function isCall(v: unknown): v is LuaCall {
  return !!v && typeof v === "object" && "$call" in v && typeof v.$call === "string"
    && "$args" in v && Array.isArray(v.$args);
}

function evalArithmetic(text: string): number | null {
  const substituted = text
    .replace(/math\.pi/g, String(Math.PI))
    .replace(/math\.huge/g, "Infinity");
  if (!/^[\d.\s+\-*/()eInfinity]+$/.test(substituted)) return null;
  try {
    const value = Function(`"use strict"; return (${substituted});`)() as unknown;
    return typeof value === "number" && !Number.isNaN(value) ? value : null;
  } catch {
    return null;
  }
}

/** Resolve a Lua number, `math.huge`, or simple arithmetic over `math.pi`. */
export function evalNumber(v: unknown): number | null {
  if (typeof v === "number") return v;
  const ref = refName(v);
  if (ref === "math.huge") return Infinity;
  if (ref === "math.pi") return Math.PI;
  if (v && typeof v === "object" && "$expr" in v && typeof v.$expr === "string") {
    return evalArithmetic(v.$expr);
  }
  return null;
}

/**
 * A tweakable number: a plain number, or `[lerp_basic, lerp_perfect]`
 * (`{ lerp_basic, lerp_perfect }` tables and two-element arrays).
 */
export type Lerpable = number | [number, number];

export function lerpable(v: unknown): Lerpable | null {
  const n = evalNumber(v);
  if (n !== null) return n;
  if (Array.isArray(v) && v.length === 2) {
    const a = evalNumber(v[0]);
    const b = evalNumber(v[1]);
    if (a !== null && b !== null) return [a, b];
  }
  if (isObj(v) && "lerp_basic" in v && "lerp_perfect" in v) {
    const a = evalNumber(v.lerp_basic);
    const b = evalNumber(v.lerp_perfect);
    if (a !== null && b !== null) return [a, b];
  }
  return null;
}

export function resolveLerpable(v: Lerpable, t: number): number {
  return Array.isArray(v) ? v[0] + (v[1] - v[0]) * t : v;
}

function parseBlock(text: string): LuaValue | null {
  try {
    return parseLuaTable(text);
  } catch {
    return null;
  }
}

/**
 * Collect named tables from a template file. Handles both layouts used by
 * the source: `local registry = { name = {...}, ... }` and
 * `registry.name = {...}` statements at column 0. Tables named `overrides`
 * (weapon tweak override lists) are skipped.
 */
export function parseNamedTables(lua: string, transform: (v: LuaValue) => LuaValue = (v) => v): Map<string, LuaObj> {
  const out = new Map<string, LuaObj>();
  const localRe = /^local (\w+)\s*=\s*\{/gm;
  let m: RegExpExecArray | null;
  while ((m = localRe.exec(lua)) !== null) {
    if (m[1] === "overrides") continue;
    const open = m.index + m[0].length - 1;
    const close = findBalancedBrace(lua, open);
    if (close === -1) continue;
    const parsed = parseBlock(lua.slice(open, close + 1));
    if (!isObj(parsed)) continue;
    for (const [name, value] of Object.entries(parsed)) {
      const resolved = transform(value);
      if (isObj(resolved)) out.set(name, resolved);
    }
  }
  const memberRe = /^(\w+)\.(\w+)\s*=\s*\{/gm;
  while ((m = memberRe.exec(lua)) !== null) {
    if (m[1] === "overrides" || m[1] === "weapon_template") continue;
    if (countBraceDepth(lua, m.index) !== 0) continue;
    const open = m.index + m[0].length - 1;
    const close = findBalancedBrace(lua, open);
    if (close === -1) continue;
    const parsed = transform(parseBlock(lua.slice(open, close + 1)) as LuaValue);
    if (isObj(parsed)) out.set(m[2], parsed);
  }
  return out;
}

// -- Registries --------------------------------------------------------------

export interface ExplosionTemplateFacts {
  radius: Lerpable | null;
  close_radius: Lerpable | null;
  min_radius: Lerpable | null;
  min_close_radius: Lerpable | null;
  scalable_radius: boolean;
  /** Outer-zone hits drop off from close_radius to radius (weapon_system.lua:299-303). */
  damage_falloff: boolean;
  static_power_level: number | null;
  damage_profile: string | null;
  close_damage_profile: string | null;
}

export interface ShoutTemplateFacts {
  shape: string | null;
  range: Lerpable | null;
  dot: Lerpable | null;
  close_radius: number | null;
}

export interface ChainLightningTemplateFacts {
  radius: Lerpable | null;
  max_jumps: number | null;
  max_targets: number | null;
}

export interface Registries {
  explosions: Map<string, ExplosionTemplateFacts>;
  shouts: Map<string, ShoutTemplateFacts>;
  chainLightning: Map<string, ChainLightningTemplateFacts>;
}

function profileRef(v: unknown): string | null {
  const ref = refName(v);
  return ref && ref.startsWith("DamageProfileTemplates.") ? ref.slice("DamageProfileTemplates.".length) : null;
}

/**
 * Explosion templates as aggregated by settings/damage/explosion_templates.lua:
 * every `_add_template_entries(path)` and `extract_weapon_tweaks(path, ...)`.
 */
export function parseExplosionTemplates(sourceRoot: string): Map<string, ExplosionTemplateFacts> {
  const aggregator = readFileSync(join(sourceRoot, "scripts", "settings", "damage", "explosion_templates.lua"), "utf8");
  const out = new Map<string, ExplosionTemplateFacts>();
  const pathRe = /(?:_add_template_entries|extract_weapon_tweaks)\("([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = pathRe.exec(aggregator)) !== null) {
    const file = join(sourceRoot, `${m[1]}.lua`);
    if (!existsSync(file)) continue;
    for (const [name, t] of parseNamedTables(readFileSync(file, "utf8"))) {
      out.set(name, {
        radius: lerpable(t.radius),
        close_radius: lerpable(t.close_radius),
        min_radius: lerpable(t.min_radius),
        min_close_radius: lerpable(t.min_close_radius),
        scalable_radius: t.scalable_radius === true,
        damage_falloff: t.damage_falloff === true,
        static_power_level: evalNumber(t.static_power_level),
        damage_profile: profileRef(t.damage_profile),
        close_damage_profile: profileRef(t.close_damage_profile),
      });
    }
  }
  return out;
}

const HANDLING_DIR = ["scripts", "settings", "equipment", "weapon_handling_templates"];

function readHandlingFile(sourceRoot: string, file: string): string {
  return readFileSync(join(sourceRoot, ...HANDLING_DIR, file), "utf8");
}

export function parseRegistries(sourceRoot: string): Registries {
  const shouts = new Map<string, ShoutTemplateFacts>();
  for (const [name, t] of parseNamedTables(readHandlingFile(sourceRoot, "weapon_shout_templates.lua"))) {
    shouts.set(name, {
      shape: typeof t.shape === "string" ? t.shape : null,
      range: lerpable(t.range),
      dot: lerpable(t.dot),
      close_radius: evalNumber(t.close_radius),
    });
  }
  const chainLightning = new Map<string, ChainLightningTemplateFacts>();
  for (const [name, t] of parseNamedTables(readHandlingFile(sourceRoot, "weapon_chain_lightning_templates.lua"))) {
    chainLightning.set(name, {
      radius: lerpable(t.radius),
      max_jumps: evalNumber(t.max_jumps),
      max_targets: isObj(t.max_targets) ? evalNumber(t.max_targets.num_targets) : null,
    });
  }
  return { explosions: parseExplosionTemplates(sourceRoot), shouts, chainLightning };
}

/**
 * Local factor functions such as
 * `local function lerpable_timescale(value) return { lerp_basic = value * 0.75, lerp_perfect = value * 1.25 } end`
 * (weapon_handling_templates.lua:3-8), so calls to them resolve to lerp pairs.
 */
function lerpFactorFunctions(lua: string): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>();
  const re = /local function (\w+)\((\w+)\)\s*return\s*\{\s*lerp_basic\s*=\s*\2\s*\*\s*([\d.]+),\s*lerp_perfect\s*=\s*\2\s*\*\s*([\d.]+),?\s*\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(lua)) !== null) out.set(m[1], [Number(m[3]), Number(m[4])]);
  return out;
}

export interface HandlingTemplateFacts {
  time_scale: Lerpable | null;
  fire_time: Lerpable | null;
  auto_fire_time: Lerpable | null;
  max_shots: number | null;
}

export interface ChargeTemplateFacts {
  charge_duration: Lerpable | null;
  fully_charged_charge_level: number | null;
  min_charge: number | null;
  overheat_percent: Lerpable | null;
  full_charge_overheat_percent: Lerpable | null;
  warp_charge_percent: Lerpable | null;
}

export interface AmmoTemplateFacts {
  clip: Lerpable | null;
  reserve: Lerpable | null;
  /** Clip rounds to the closest even number before flooring (player_unit_weapon_extension.lua:573-578). */
  force_even_numbers: boolean;
}

export interface ReloadStateFacts {
  name: string;
  time: number | null;
  refill_ammunition: number | null;
}

/** Gas cone of a flamer gas action: range and spread half-angle in degrees (action_flamer_gas.lua:207-246, spread.lua:118-137). */
export interface FlameSizeFacts {
  range: Lerpable | null;
  spread_angle: Lerpable | null;
}

export interface TimingRegistries {
  handling: Map<string, HandlingTemplateFacts>;
  charge: Map<string, ChargeTemplateFacts>;
  ammo: Map<string, AmmoTemplateFacts>;
  reload: Map<string, ReloadStateFacts[]>;
  flame: Map<string, FlameSizeFacts>;
  tickRate: number | null;
}

export function parseTimingRegistries(sourceRoot: string): TimingRegistries {
  const handlingLua = readHandlingFile(sourceRoot, "weapon_handling_templates.lua");
  const factors = lerpFactorFunctions(handlingLua);
  const resolveCalls = (v: LuaValue): LuaValue => {
    if (isCall(v)) {
      const factor = factors.get(v.$call);
      const arg = evalNumber(v.$args[0]);
      if (factor && arg !== null) return { lerp_basic: arg * factor[0], lerp_perfect: arg * factor[1] };
      return v;
    }
    if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveCalls(x)]));
    return v;
  };
  const handling = new Map<string, HandlingTemplateFacts>();
  for (const [name, t] of parseNamedTables(handlingLua, resolveCalls)) {
    const fr = isObj(t.fire_rate) ? t.fire_rate : null;
    handling.set(name, {
      time_scale: lerpable(t.time_scale),
      fire_time: fr ? lerpable(fr.fire_time) : null,
      auto_fire_time: fr ? lerpable(fr.auto_fire_time) : null,
      max_shots: fr ? evalNumber(fr.max_shots) : null,
    });
  }

  const charge = new Map<string, ChargeTemplateFacts>();
  for (const [name, t] of parseNamedTables(readHandlingFile(sourceRoot, "weapon_charge_templates.lua"))) {
    charge.set(name, {
      charge_duration: lerpable(t.charge_duration),
      fully_charged_charge_level: evalNumber(t.fully_charged_charge_level),
      min_charge: evalNumber(t.min_charge),
      overheat_percent: lerpable(t.overheat_percent),
      full_charge_overheat_percent: lerpable(t.full_charge_overheat_percent),
      warp_charge_percent: lerpable(t.warp_charge_percent),
    });
  }

  const ammo = new Map<string, AmmoTemplateFacts>();
  for (const [name, t] of parseNamedTables(readHandlingFile(sourceRoot, "weapon_ammo_templates.lua"))) {
    const clips = Array.isArray(t.ammunition_clips) ? t.ammunition_clips : [];
    ammo.set(name, { clip: lerpable(clips[0]), reserve: lerpable(t.ammunition_reserve), force_even_numbers: t.force_even_numbers === true });
  }

  const reload = new Map<string, ReloadStateFacts[]>();
  const reloadDir = join(sourceRoot, "scripts", "settings", "equipment", "reload_templates");
  for (const file of readdirSync(reloadDir).filter((f) => f.endsWith("_reload_template.lua"))) {
    const t = tableAssignedAt(readFileSync(join(reloadDir, file), "utf8"), "local reload_template");
    const parsed = t ? parseBlock(t) : null;
    if (!isObj(parsed) || typeof parsed.name !== "string" || !Array.isArray(parsed.states)) continue;
    reload.set(parsed.name, parsed.states.filter((s): s is string => typeof s === "string").map((state) => {
      const s = isObj(parsed[state]) ? parsed[state] as LuaObj : {};
      const fn = isObj(s.functionality) ? s.functionality : {};
      return { name: state, time: evalNumber(s.time), refill_ammunition: evalNumber(fn.refill_ammunition) };
    }));
  }

  const flame = new Map<string, FlameSizeFacts>();
  for (const [name, t] of parseNamedTables(readHandlingFile(sourceRoot, "weapon_size_of_flame_templates.lua"))) {
    flame.set(name, { range: lerpable(t.range), spread_angle: lerpable(t.spread_angle) });
  }

  const params = join(sourceRoot, "scripts", "foundation", "utilities", "parameters", "default_game_parameters.lua");
  const tick = existsSync(params) ? readFileSync(params, "utf8").match(/^DefaultGameParameters\.tick_rate\s*=\s*(\d+)/m) : null;

  return { handling, charge, ammo, reload, flame, tickRate: tick ? Number(tick[1]) : null };
}

// -- Weapon templates --------------------------------------------------------

export interface WeaponTemplateFacts {
  /** Actions with local table references and generated overrides resolved. */
  actions: Record<string, LuaObj>;
  specialClass: string | null;
  specialTweak: LuaObj | null;
  /** `weapon_template.special_charge_template`: heat the active special builds (weapon_special_charging.lua:33-62). */
  specialChargeTemplate: string | null;
  ammoTemplate: string | null;
  reloadTemplate: string | null;
  /** `weapon_template.size_of_flame_template`: the gas cone of its flamer gas actions. */
  sizeOfFlameTemplate: string | null;
}

export function parseWeaponTemplateFile(lua: string): WeaponTemplateFacts | null {
  const actionsText = tableAssignedAt(lua, "weapon_template.actions");
  if (!actionsText) return null;
  const actionsParsed = parseBlock(actionsText);
  if (!isObj(actionsParsed)) return null;

  const localTables = new Map<string, LuaValue>();
  const localTableRe = /^local (\w+)\s*=\s*\{/gm;
  let m: RegExpExecArray | null;
  while ((m = localTableRe.exec(lua)) !== null) {
    if (m[1] === "weapon_template") continue;
    const open = m.index + m[0].length - 1;
    const close = findBalancedBrace(lua, open);
    if (close === -1) continue;
    const parsed = parseBlock(lua.slice(open, close + 1));
    if (parsed !== null) localTables.set(m[1], parsed);
  }
  const localAliases = new Map<string, string>();
  const aliasRe = /^local (\w+)\s*=\s*([A-Za-z_][\w.]*)\s*$/gm;
  while ((m = aliasRe.exec(lua)) !== null) localAliases.set(m[1], m[2]);
  // `local AMMO_USAGE_FOR_FULL_LENGTH_SHOT = 5` and the like, referenced by name in actions.
  const localNumbers = new Map<string, number>();
  const numberRe = /^local (\w+)\s*=\s*(-?\d+(?:\.\d+)?)\s*$/gm;
  while ((m = numberRe.exec(lua)) !== null) localNumbers.set(m[1], Number(m[2]));

  const canonicalRef = (name: string): string => {
    let current = name;
    for (let i = 0; i < 8; i++) {
      const [root, ...rest] = current.split(".");
      const alias = localAliases.get(root);
      if (!alias) break;
      current = [alias, ...rest].join(".");
    }
    return current;
  };

  const resolve = (v: LuaValue, depth = 0): LuaValue => {
    if (depth > 24) return v;
    const ref = refName(v);
    if (ref) {
      const constant = localNumbers.get(ref);
      if (constant !== undefined) return constant;
      const [root, ...path] = ref.split(".");
      if (!localTables.has(root)) return v;
      let cur: LuaValue | undefined = localTables.get(root);
      for (const key of path) cur = isObj(cur) ? cur[key] : undefined;
      return cur === undefined ? v : resolve(cur, depth + 1);
    }
    // `BaseTemplateSettings.generate_action_overrides(base, key, value, ...)`
    // (base_template_settings.lua:323-339): clone `base`, then set each key,
    // with NIL_VALUE_OVERRIDE meaning nil.
    if (isCall(v)) {
      const call = v;
      if (!/(?:^|[._])generate_action_overrides$/.test(call.$call)) return v;
      const base = resolve(call.$args[0], depth + 1);
      if (!isObj(base)) return v;
      const out: LuaObj = { ...base };
      for (let i = 1; i + 1 < call.$args.length; i += 2) {
        const key = call.$args[i];
        if (typeof key !== "string") continue;
        const value = call.$args[i + 1];
        const valueRef = refName(value);
        if (valueRef && canonicalRef(valueRef).endsWith("NIL_VALUE_OVERRIDE")) delete out[key];
        else out[key] = resolve(value, depth + 1);
      }
      return out;
    }
    if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x, depth + 1)]));
    if (Array.isArray(v)) return v.map((x) => resolve(x, depth + 1));
    return v;
  };

  const actions: Record<string, LuaObj> = {};
  for (const [name, value] of Object.entries(actionsParsed)) {
    const resolved = resolve(value);
    if (isObj(resolved)) actions[name] = resolved;
  }

  const specialClass = lua.match(/^weapon_template\.weapon_special_class\s*=\s*"(\w+)"/m)?.[1] ?? null;
  const tweakText = tableAssignedAt(lua, "weapon_template.weapon_special_tweak_data");
  const tweakParsed = tweakText ? resolve(parseBlock(tweakText) as LuaValue) : null;
  const specialTweak = isObj(tweakParsed) ? { ...tweakParsed } : null;
  if (specialTweak) {
    // Derived fields such as
    // `weapon_template.weapon_special_tweak_data.x = weapon_template.weapon_special_tweak_data.a / weapon_template.weapon_special_tweak_data.b`.
    const derivedRe = /^weapon_template\.weapon_special_tweak_data\.(\w+)\s*=\s*(.+)$/gm;
    while ((m = derivedRe.exec(lua)) !== null) {
      const expr = m[2].replace(/weapon_template\.weapon_special_tweak_data\.(\w+)/g, (_, key: string) => {
        const n = evalNumber(specialTweak[key]);
        return n === null ? "NaN" : String(n);
      });
      const n = evalArithmetic(expr);
      if (n !== null) specialTweak[m[1]] = n;
    }
  }

  return {
    actions,
    specialClass,
    specialTweak,
    specialChargeTemplate: lua.match(/^weapon_template\.special_charge_template\s*=\s*"(\w+)"/m)?.[1] ?? null,
    ammoTemplate: lua.match(/^weapon_template\.ammo_template\s*=\s*"(\w+)"/m)?.[1] ?? null,
    reloadTemplate: lua.match(/^weapon_template\.reload_template\s*=\s*ReloadTemplates\.(\w+)/m)?.[1] ?? null,
    sizeOfFlameTemplate: lua.match(/^weapon_template\.size_of_flame_template\s*=\s*"(\w+)"/m)?.[1] ?? null,
  };
}

// -- Action chains and modes -------------------------------------------------

export interface ChainEdge {
  input: string;
  action: string;
  chain_time: number | null;
  chain_until: number | null;
  /**
   * The handler takes this chain itself once the action's time runs out
   * (`conditional_state_to_action_input.action_end`, action_handler.lua:815-835,
   * weapon_action_handler_data.lua:671-675).
   */
  on_action_end?: true;
}

function chainTime(v: LuaValue | undefined): number | null {
  if (v === undefined || v === null) return null;
  if (isObj(v)) return evalNumber(v.default);
  return evalNumber(v);
}

/** `allowed_chain_actions` entries; list-valued entries yield one edge each. */
export function chainEdges(action: LuaObj): ChainEdge[] {
  const chains = action.allowed_chain_actions;
  if (!isObj(chains)) return [];
  const conditional = action.conditional_state_to_action_input;
  const actionEnd = isObj(conditional) && isObj(conditional.action_end) ? conditional.action_end.input_name : null;
  const edges: ChainEdge[] = [];
  for (const [input, value] of Object.entries(chains)) {
    const entries = Array.isArray(value) ? value : [value];
    for (const entry of entries) {
      if (!isObj(entry) || typeof entry.action_name !== "string") continue;
      edges.push({
        input,
        action: entry.action_name,
        chain_time: chainTime(entry.chain_time),
        chain_until: chainTime(entry.chain_until),
        ...(input === actionEnd ? { on_action_end: true as const } : {}),
      });
    }
  }
  return edges;
}

/**
 * An `action_condition_func` that requires the weapon special to be active
 * (e.g. `return condition_func_params.inventory_slot_component.special_active`).
 */
export function requiresSpecialActive(action: LuaObj): boolean {
  const cond = action.action_condition_func;
  const body = cond && typeof cond === "object" && "$func" in cond && typeof cond.$func === "string" ? cond.$func : null;
  if (!body || !/\bspecial_active\b/.test(body)) return false;
  return !/\bnot\s+[\w.]*\bspecial_active\b/.test(body) && !/\bspecial_active\s*==\s*false\b/.test(body);
}

export type ActionMode = "base" | "special_active" | "toggle";

/**
 * Classify every action by the weapon state it runs in.
 * - base: reachable from a player input without passing a special-gated or
 *   toggle action (or not reachable through chains at all);
 * - special_active: special-gated, or reachable only through one;
 * - toggle: reachable only from a `toggle_special*` action (the hit dealt
 *   while switching the mode).
 */
export function actionModes(actions: Record<string, LuaObj>): Record<string, ActionMode> {
  const edges = new Map<string, string[]>();
  for (const [name, action] of Object.entries(actions)) {
    edges.set(name, chainEdges(action).map((e) => e.action).filter((t) => t in actions));
  }
  const gated = new Set(Object.keys(actions).filter((n) => requiresSpecialActive(actions[n])));
  const toggles = new Set(Object.keys(actions).filter((n) => {
    const kind = actions[n].kind;
    return typeof kind === "string" && kind.startsWith("toggle_special");
  }));

  const reach = (roots: string[], blocked: (n: string) => boolean): Set<string> => {
    const seen = new Set<string>(roots);
    const queue = [...roots];
    while (queue.length > 0) {
      const cur = queue.pop()!;
      for (const next of edges.get(cur) ?? []) {
        if (seen.has(next) || blocked(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }
    return seen;
  };

  const roots = Object.keys(actions).filter((n) =>
    typeof actions[n].start_input === "string" && !gated.has(n) && !toggles.has(n));
  const base = reach(roots, (n) => gated.has(n) || toggles.has(n));
  const special = reach([...gated], (n) => toggles.has(n));
  const toggled = reach([...toggles], (n) => toggles.has(n) || gated.has(n));

  const modes: Record<string, ActionMode> = {};
  for (const name of Object.keys(actions)) {
    if (gated.has(name)) modes[name] = "special_active";
    else if (base.has(name) || toggles.has(name)) modes[name] = "base";
    else if (special.has(name)) modes[name] = "special_active";
    else if (toggled.has(name)) modes[name] = "toggle";
    else modes[name] = "base";
  }
  return modes;
}

// -- Profile entries per action ----------------------------------------------

export type AoeFacts =
  | { kind: "explosion"; template: string; radius: Lerpable | null; close_radius: Lerpable | null; min_radius: Lerpable | null; min_close_radius: Lerpable | null; scalable_radius: boolean; damage_falloff: boolean; static_power_level: number | null; zone: "close" | "outer" }
  | { kind: "push"; radius: number | null; inner_angle: number | null; outer_angle: number | null; zone: "inner" | "outer" }
  | { kind: "shout"; template: string; shape: string | null; range: Lerpable | null; dot: Lerpable | null; close_radius: number | null }
  | { kind: "chain"; template: string | null; radius: Lerpable | null; max_jumps: number | null; max_targets: number | null };

export interface ProfileEntry {
  profile: string;
  /** Sub-mode relative to the action's own mode; "" for the plain hit. */
  sub: "" | "special_active" | "sticky" | "special_active_sticky" | "special_active_arc" | "explosion" | "special_active_explosion";
  aoe?: AoeFacts;
}

function explosionEntries(template: string | null, sub: ProfileEntry["sub"], registries: Registries): ProfileEntry[] {
  if (!template) return [];
  const facts = registries.explosions.get(template);
  if (!facts) return [];
  const aoe = { kind: "explosion" as const, template, radius: facts.radius, close_radius: facts.close_radius, min_radius: facts.min_radius, min_close_radius: facts.min_close_radius, scalable_radius: facts.scalable_radius, damage_falloff: facts.damage_falloff, static_power_level: facts.static_power_level };
  const out: ProfileEntry[] = [];
  if (facts.close_damage_profile) out.push({ profile: facts.close_damage_profile, sub, aoe: { ...aoe, zone: "close" } });
  if (facts.damage_profile) out.push({ profile: facts.damage_profile, sub, aoe: { ...aoe, zone: "outer" } });
  return out;
}

function explosionTemplateName(v: unknown): string | null {
  const ref = refName(v);
  return ref && ref.startsWith("ExplosionTemplates.") ? ref.slice("ExplosionTemplates.".length) : null;
}

/**
 * Damage profiles an action can deal, with the sub-mode that selects them.
 * Source rules:
 * - damage_profile / inner / outer and the sweep-level copies (action.lua:67-82);
 * - damage_profile_special_active while the special is active (action_sweep.lua:1381-1390,
 *   action_weapon_shout.lua:213-215);
 * - hit_stickyness_settings[_special_active] damage and last_damage_profile; sticking only
 *   starts when `always_sticky` or the special is active (action_sweep.lua:412, 666-680, 736-786);
 * - chain_damage_settings, gated by trigger_chain_while_special_active_only (action_sweep.lua:1456);
 * - action explosion_template for melee_explosive / trigger_explosion kinds
 *   (action_melee_explosive.lua:63, action_trigger_explosion.lua:49);
 * - weapon_special_tweak_data.explosion_template on sweeps of ExplodeOnImpact classes
 *   (weapon_special_explode_on_impact.lua:58-85, ..._cooldown.lua:99-102);
 * - push geometry (push_radius, inner/outer_push_rad) and weapon_shout templates.
 */
export function actionProfileEntries(action: LuaObj, facts: WeaponTemplateFacts, registries: Registries): ProfileEntry[] {
  const entries: ProfileEntry[] = [];
  const add = (profile: string | null, sub: ProfileEntry["sub"], aoe?: AoeFacts) => {
    if (!profile) return;
    if (entries.some((e) => e.profile === profile && e.sub === sub)) return;
    entries.push(aoe ? { profile, sub, aoe } : { profile, sub });
  };
  const kind = typeof action.kind === "string" ? action.kind : "";

  let shoutAoe: AoeFacts | undefined;
  if (kind === "weapon_shout" && typeof action.weapon_shout_template === "string") {
    const shout = registries.shouts.get(action.weapon_shout_template);
    if (shout) shoutAoe = { kind: "shout", template: action.weapon_shout_template, ...shout };
  }
  const pushGeometry = kind === "push"
    ? { radius: evalNumber(action.push_radius), inner_angle: evalNumber(action.inner_push_rad), outer_angle: evalNumber(action.outer_push_rad) }
    : null;

  const sources: LuaObj[] = [action, ...(Array.isArray(action.sweeps) ? action.sweeps.filter(isObj) : [])];
  for (const src of sources) {
    const plain = profileRef(src.damage_profile);
    add(plain, "", shoutAoe);
    add(profileRef(src.inner_damage_profile), "", pushGeometry ? { kind: "push", ...pushGeometry, zone: "inner" } : undefined);
    add(profileRef(src.outer_damage_profile), "", pushGeometry ? { kind: "push", ...pushGeometry, zone: "outer" } : undefined);
    const active = profileRef(src.damage_profile_special_active);
    if (active && active !== plain) add(active, "special_active", shoutAoe);
  }

  const sticky = isObj(action.hit_stickyness_settings) ? action.hit_stickyness_settings : null;
  const stickyActive = isObj(action.hit_stickyness_settings_special_active) ? action.hit_stickyness_settings_special_active : null;
  const stickyProfiles = (s: LuaObj): string[] => {
    const dmg = isObj(s.damage) ? s.damage : {};
    return [profileRef(dmg.damage_profile), profileRef(dmg.last_damage_profile)].filter((p): p is string => !!p);
  };
  const baseSticky = sticky && sticky.always_sticky === true ? stickyProfiles(sticky) : [];
  for (const p of baseSticky) add(p, "sticky");
  const activeStickySettings = stickyActive ?? sticky;
  if (activeStickySettings) {
    for (const p of stickyProfiles(activeStickySettings)) {
      if (!baseSticky.includes(p)) add(p, "special_active_sticky");
    }
  }

  if (isObj(action.chain_damage_settings)) {
    const template = typeof action.weapon_chain_lightning_template === "string" ? action.weapon_chain_lightning_template : null;
    const chain = template ? registries.chainLightning.get(template) : undefined;
    const aoe: AoeFacts = { kind: "chain", template, radius: chain?.radius ?? null, max_jumps: chain?.max_jumps ?? null, max_targets: chain?.max_targets ?? null };
    // Ungated chains (arc rifles) are the action's plain hit.
    add(profileRef(action.chain_damage_settings.damage_profile), action.trigger_chain_while_special_active_only === true ? "special_active_arc" : "", aoe);
  }

  if (kind === "melee_explosive" || kind === "trigger_explosion") {
    for (const e of explosionEntries(explosionTemplateName(action.explosion_template), "explosion", registries)) add(e.profile, e.sub, e.aoe);
  }

  if (kind === "sweep" && facts.specialClass && /ExplodeOnImpact/.test(facts.specialClass)) {
    const actionTweak = isObj(action.weapon_special_tweak_data) ? action.weapon_special_tweak_data : null;
    const template = explosionTemplateName(actionTweak?.explosion_template) ?? explosionTemplateName(facts.specialTweak?.explosion_template);
    for (const e of explosionEntries(template, "special_active_explosion", registries)) add(e.profile, e.sub, e.aoe);
  }

  return entries;
}

/** Combine an action's mode with an entry's sub-mode into the variant mode name. */
export function variantMode(mode: ActionMode, sub: ProfileEntry["sub"]): string {
  if (mode === "base") return sub;
  if (sub === "" || sub === "special_active") return mode;
  const stripped = sub.replace(/^special_active_/, "");
  return mode === "special_active" ? `special_active_${stripped}` : `${mode}_${stripped}`;
}

/** Numeric weapon-special tweak fields (durations, activations, charges) and the special's heat template. */
export function specialSummary(facts: WeaponTemplateFacts): Record<string, unknown> | null {
  if (!facts.specialClass && !facts.specialTweak) return null;
  const out: Record<string, unknown> = { class: facts.specialClass };
  if (facts.specialChargeTemplate) out.special_charge_template = facts.specialChargeTemplate;
  for (const [key, value] of Object.entries(facts.specialTweak ?? {})) {
    const n = evalNumber(value);
    if (n !== null && Number.isFinite(n)) out[key] = n;
    else if (typeof value === "boolean") out[key] = value;
    else {
      const explosion = explosionTemplateName(value);
      if (explosion) out[key] = explosion;
    }
  }
  return out;
}

/**
 * Action-map category of a weapon action from its name and top-level `kind`
 * (the `<category>` part of an action-map key).
 */
export function classifyAction(actionName: string, kind = "") {
  // Ranged shoot actions
  if (actionName.includes("shoot_hip") || actionName === "action_shoot") return "shoot_hip";
  if (actionName.includes("shoot_zoomed") || actionName.includes("zoom_shoot")) return "shoot_zoomed";
  if (actionName.includes("shoot_braced") || actionName.includes("braced_shoot")) return "shoot_braced";
  if (actionName.includes("charge_shoot") || actionName.includes("shoot_charged") || actionName.includes("charged_shoot")) return "shoot_charged";
  if (kind === "shoot_pellets") {
    return actionName.includes("zoomed") ? "shoot_zoomed" : "shoot_hip";
  }
  if (kind === "spawn_projectile") {
    if (actionName.includes("charge") || actionName.includes("charged") || actionName.includes("heavy")) {
      return "shoot_charged";
    }
    if (actionName.includes("zoomed")) return "shoot_zoomed";
    return "shoot_hip";
  }
  if (kind === "flamer_gas" || kind === "flamer_gas_burst") return "shoot_hip";
  // Melta beams fire after a charge action (meltagun_p1_m1.lua action_charge_short/_long).
  if (kind === "shoot_beam") return "shoot_charged";

  // Push followup (must check before "light" — action_pushfollow_light would match "light" first)
  if (actionName.includes("pushfollow")) return "push_followup";

  // Melee light attacks
  if (actionName.includes("light")) return "light_attack";
  if (actionName.includes("stab") || actionName.includes("slash")) return "light_attack";
  if (actionName.includes("swipe") || actionName.includes("fling")) return "light_attack";

  // Melee heavy attacks
  if (actionName.includes("heavy")) return "heavy_attack";

  // Weapon special
  if (actionName.includes("special") || actionName.includes("parry")) return "weapon_special";
  if (actionName.includes("bash") || actionName.includes("pistol_whip")) return "weapon_special";

  // Push
  if (actionName === "action_push" || (actionName.includes("push") && !actionName.includes("pushfollow"))) return "push";

  // Melee start (windup) -- these contain the damage_profile for the chain
  if (actionName.includes("melee_start")) return "light_attack";

  // Fallback
  return actionName;
}
