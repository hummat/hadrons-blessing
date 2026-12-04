/**
 * Damage-over-time (DoT) model for burn, phosphor burn, soulblaze, bleed and
 * toxin.
 *
 * Source mechanics (Darktide 1.13.4):
 * - A DoT is one stacking interval buff on the target (buff_extension_base.lua:434-486).
 *   Each tick runs interval_func with the current stack count (interval_buff.lua:30-48):
 *   power level = curve(stack_count / max_stacks) * 500, with curve smoothstep
 *   x^2 (3 - 2x) or linear (weapon_buff_templates.lua:50-78, :1493-1523), passed to
 *   Attack.execute with attack_type buff, no hit zone, no crit and no weakspot.
 * - Adding a stack refreshes the start time (refresh_duration_on_stack, buff.lua:619-630).
 *   At max_stacks_cap an add only refreshes (buff_extension_base.lua:560-590).
 * - The buff is "finished" once t > start + duration (buff.lua:41-43). With
 *   interval_stack_removal every later tick still deals damage, then removes one
 *   stack (interval_buff.lua:42-44, :56-64).
 * - Tick damage goes through DamageCalculation.calculate (damage_calculation.lua:44-120):
 *   power level to damage, damage buffs, ADM of the buff profile for the breed's base
 *   armour (armor.lua:62-63 with no hit zone), hit zone multiplier 1 for a nil zone
 *   (:795-832), breed dot_damage_multiplier (:834-846), diminishing returns.
 *
 * Not modelled: frame quantisation of ticks (ticks land on the first fixed frame
 * after the interval), the random 0-0.3 s start offsets (action_flamer_gas.lua:377),
 * attacker talents and blessings (burning_damage, toxin_power, burning duration),
 * target rending debuffs, and the toughness armour override.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GENERATED_ROOT } from "./paths.js";
import {
  applyDiminishingReturns,
  calculateDamageBuff,
  powerLevelToDamage,
  resolveArmorDamageModifier,
} from "./damage-calculator.js";
import type { BuffStack, CalculatorData } from "./damage-calculator.js";

// -- Generated data shape (dot-data.json, written by dots:build) ---------------

export type PowerCurve = "smoothstep" | "linear";

export interface DotBuff {
  name: string;
  source: string;
  duration: number | null;
  interval: number;
  max_stacks: number;
  max_stacks_cap: number | null;
  refresh_duration_on_stack: boolean;
  interval_stack_removal: boolean;
  keywords: string[];
  damage_profile: string;
  damage_type: string;
  power_curve: PowerCurve;
  power_level_scale: number;
}

export interface ProcApplication {
  name: string;
  source: string;
  origin: "weapon" | "blessing";
  proc_events: string[];
  check_funcs: string[];
  attack: "ranged" | "melee" | "any";
  /** Only hits by this damage profile proc (e.g. dual_shivs_throwing_knives). */
  damage_profile_gate: string | null;
  /** Extra proc on on_damage_dealt only for sticky attacks (saw). */
  sticky_damage_dealt_proc: boolean;
  stacks: { base: number; special: number | null; crit: number; weakspot: number };
  debuffs: string[];
  debuffs_special: string[] | null;
  /** target_buff_data.max_stacks: no stacks added past this count (buff_utils.lua:66-77). */
  application_max_stacks: number | null;
  allow_weapon_special: boolean | null;
}

export interface FlamerGasTemplate {
  name: string;
  source: string;
  dot_buff_name: string;
  num_stacks_base: number;
  num_stacks_hit_mass_limit: number;
  num_extra_stacks_crit: number;
  /** Direct-hit profile of the flame; matches the HB action map entry. */
  damage_profile: string | null;
}

export interface LerpRange { lerp_basic: number; lerp_perfect: number }

export interface BurninatingTemplate {
  name: string;
  source: string;
  initial_burn_delay: number | null;
  max_stacks: LerpRange;
  stack_application_rate: LerpRange;
}

export interface BurninatingTrait {
  name: string;
  source: string;
  /** Number: flat lerp-t bonus (perk). Range: stat value lerps between min and max. */
  values: Record<string, number | { min: number; max: number }>;
}

export interface ShotshellApplication {
  name: string;
  source: string;
  buff: string;
  damage_profile: string | null;
  num_pellets: number | null;
  max_stacks: number;
  max_stack_per_attack: number;
  stacks_per_pellet: number;
  min_num_hits: Record<string, number>;
}

export interface WeaponActionRef {
  action: string;
  source: string;
  kind: string | null;
}

export interface WeaponDotEntry {
  weapon_template: string;
  source: string;
  on_equip_applications: string[];
  flamer_actions: Array<WeaponActionRef & { flamer_gas_template: string }>;
  burninating_template: string | null;
  burninating_traits: string[];
  shotshell_actions: Array<WeaponActionRef & { slot: string; shotshell: string }>;
}

export interface DotData {
  source_snapshot_id: string;
  dot_buffs: Record<string, DotBuff>;
  proc_applications: Record<string, ProcApplication>;
  flamer_gas_templates: Record<string, FlamerGasTemplate>;
  burninating_templates: Record<string, BurninatingTemplate>;
  burninating_traits: Record<string, BurninatingTrait>;
  shotshell_applications: Record<string, ShotshellApplication>;
  weapons: WeaponDotEntry[];
  breed_dot_damage_multipliers: Record<string, { source: string; multipliers: Record<string, number> }>;
}

export function loadDotData(): DotData {
  return JSON.parse(readFileSync(join(GENERATED_ROOT, "dot-data.json"), "utf-8")) as DotData;
}

type Breed = CalculatorData["breeds"][number];

// -- Tick damage ---------------------------------------------------------------

export type DotType = "burn" | "phosphor_burn" | "soulblaze" | "bleed" | "toxin";

export function dotType(buff: DotBuff): DotType {
  if (buff.damage_type === "warpfire") return "soulblaze";
  if (buff.damage_type === "bleeding") return "bleed";
  if (buff.damage_type === "toxin") return "toxin";
  return buff.damage_profile === "phosphor_burning" ? "phosphor_burn" : "burn";
}

/** Power level of one tick at `stacks` stacks (interval_func: stack_count / template.max_stacks). */
export function dotPowerLevel(buff: DotBuff, stacks: number): number {
  const x = stacks / buff.max_stacks;
  const curve = buff.power_curve === "smoothstep" ? x * x * (3 - 2 * x) : x;
  return curve * buff.power_level_scale;
}

export interface DotTickParams {
  buff: DotBuff;
  stacks: number;
  breed: Breed;
  calcData: CalculatorData;
  dotData: DotData;
  /** Attacker buffs; only the ungated aggregates apply to buff attacks. */
  buffStack?: BuffStack;
}

/** Damage of one tick against the breed's base armour. */
export function dotTickDamage({ buff, stacks, breed, calcData, dotData, buffStack }: DotTickParams): number {
  if (stacks <= 0) return 0;
  const profile = calcData.profiles.find((p) => p.id === buff.damage_profile);
  if (!profile) throw new Error(`DoT damage profile '${buff.damage_profile}' missing from damage-profiles.json`);
  const { constants } = calcData;
  const armorType = breed.base_armor_type ?? "unarmored";
  const baseDamage = powerLevelToDamage({
    powerLevel: dotPowerLevel(buff, stacks),
    powerDistribution: profile.power_distribution as { attack: number },
    armorType,
    constants,
  });
  const buffed = calculateDamageBuff({ baseDamage, buffStack: buffStack ?? {} });
  const adm = resolveArmorDamageModifier({
    profile,
    armorType,
    quality: 0,
    isRanged: false,
    constants,
    defaultADM: constants.default_armor_damage_modifier,
  });
  const breedDot = dotData.breed_dot_damage_multipliers[breed.id]?.multipliers[buff.damage_type] ?? 1;
  return applyDiminishingReturns({ damage: buffed * adm * breedDot, breed, healthPercent: 1 });
}

// -- Stack and tick simulation ------------------------------------------------

export interface DotApplication {
  /** Time of the application in seconds. */
  t: number;
  stacks: number;
  /** Application-side stack limit: at or above it the application only refreshes. */
  cap: number;
  /**
   * per_stack: each stack is added only while below cap, else refreshes
   *   (proc loops, add_proc_debuff, shotshells).
   * batch: all stacks are added when below cap, even past it; at cap it refreshes
   *   (action_flamer_gas.lua:379-383).
   */
  mode: "per_stack" | "batch";
}

export interface DotTick { t: number; stacks: number; damage: number }

/**
 * Simulates one DoT buff on one target through a list of applications.
 * Runs until the last application has decayed or `horizon` is reached.
 */
export function simulateDot(
  buff: DotBuff,
  applications: readonly DotApplication[],
  tickDamage: (stacks: number) => number,
  horizon = Infinity,
): DotTick[] {
  const hardCap = buff.max_stacks_cap ?? buff.max_stacks;
  const duration = buff.duration ?? Infinity;
  const apps = [...applications].sort((a, b) => a.t - b.t);
  const ticks: DotTick[] = [];
  let stacks = 0;
  let startTime = 0;
  let firstTick = 0;
  let tickIndex = 0;
  let i = 0;
  while (i < apps.length || stacks > 0) {
    const tickAt = firstTick + tickIndex * buff.interval;
    if (stacks === 0 || (i < apps.length && apps[i].t <= tickAt)) {
      const app = apps[i++];
      const cap = Math.min(app.cap, hardCap);
      const before = stacks;
      if (before === 0) {
        firstTick = app.t + buff.interval;
        tickIndex = 0;
      }
      if (app.mode === "batch") {
        if (stacks < cap) stacks = Math.min(stacks + app.stacks, hardCap);
      } else {
        stacks = Math.min(stacks + app.stacks, Math.max(stacks, cap));
      }
      // batch: past the cap neither adds nor refreshes (action_flamer_gas.lua:379-383)
      const refreshes = buff.refresh_duration_on_stack && !(app.mode === "batch" && before > cap);
      if (before === 0 || refreshes) startTime = app.t;
      continue;
    }
    if (tickAt > horizon) break;
    const finished = tickAt > startTime + duration;
    if (finished && !buff.interval_stack_removal) {
      stacks = 0;
      continue;
    }
    ticks.push({ t: tickAt, stacks, damage: tickDamage(stacks) });
    if (finished) stacks -= 1;
    tickIndex += 1;
  }
  return ticks;
}

// -- Weapon action resolution ---------------------------------------------------

export interface DotOptions {
  difficulty?: string;
  /** Weapon special active (needle pistol, saw coating). */
  specialActive?: boolean;
  crit?: boolean;
  weakspot?: boolean;
  /** Base stat value 0-1 driving the burninating lerp (default 0.8). */
  burninatingStat?: number;
  /** Burninating perk equipped (flat +lerp t, clamped to 1). */
  burninatingPerk?: boolean;
  /** Pellets of a shotshell hitting the target (min_num_hits applies). */
  pelletsHit?: number;
  /**
   * Seconds between applications for sustained fire. Omitted: shots land faster
   * than the buff duration, so stacks sit at the application cap. Flamer
   * braced/auto fire always uses its burninating stack_application_rate.
   */
  applicationInterval?: number;
  buffStack?: BuffStack;
}

export interface ResolvedDotApplication {
  buff: string;
  via: "proc" | "flamer" | "shotshell";
  source: string;
  stacks: number;
  cap: number;
  mode: DotApplication["mode"];
  /** Fixed application cadence from the source (flamer_gas), else null. */
  interval: number | null;
  notes: string[];
}

const DEFAULT_STAT = 0.8;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Burninating lerp t per stat: sum of stat ranges and perk bonuses, clamped to 0-1 (weapon_tweak_templates.lua:318-345, :434-454). */
function burninatingLerpT(weapon: WeaponDotEntry, dotData: DotData, stat: string, opts: DotOptions): number {
  let t = 0;
  for (const name of weapon.burninating_traits) {
    const value = dotData.burninating_traits[name]?.values[stat];
    if (typeof value === "number") {
      if (opts.burninatingPerk) t += value;
    } else if (value) {
      t += lerp(value.min, value.max, opts.burninatingStat ?? DEFAULT_STAT);
    }
  }
  return Math.min(Math.max(t, 0), 1);
}

/** Native DoT applications of a weapon action key from the HB action maps (shoot_hip, light_attack, ...). */
export function resolveDotApplications(
  weaponTemplate: string,
  actionKey: string,
  breed: Breed,
  calcData: CalculatorData,
  dotData: DotData,
  opts: DotOptions = {},
): ResolvedDotApplication[] {
  const weapon = dotData.weapons.find((w) => w.weapon_template === weaponTemplate);
  if (!weapon) return [];
  const actionProfiles = calcData.actionMaps.find((m) => m.weapon_template === weaponTemplate)?.actions[actionKey] ?? [];
  const out: ResolvedDotApplication[] = [];

  for (const procName of weapon.on_equip_applications) {
    const proc = dotData.proc_applications[procName];
    const isRangedAction = actionKey.startsWith("shoot");
    const matches = proc.damage_profile_gate
      ? actionProfiles.includes(proc.damage_profile_gate)
      : proc.attack === "ranged" ? isRangedAction
      : proc.attack === "melee" ? !isRangedAction && actionKey !== "push"
      : true;
    if (!matches) continue;
    const special = opts.specialActive === true && proc.debuffs_special != null;
    const debuffs = special ? proc.debuffs_special! : proc.debuffs;
    const base = special && proc.stacks.special != null ? proc.stacks.special : proc.stacks.base;
    const stacks = base + (opts.crit ? proc.stacks.crit : 0) + (opts.weakspot ? proc.stacks.weakspot : 0);
    const notes: string[] = [];
    if (proc.sticky_damage_dealt_proc) notes.push("sticky attacks re-apply on every damage tick (on_damage_dealt); not counted");
    if (proc.proc_events.includes("on_hit") && proc.proc_events.includes("on_damage_dealt") && !proc.sticky_damage_dealt_proc) {
      notes.push("procs on both on_hit and on_damage_dealt; modelled as one application per hit");
    }
    for (const name of debuffs) {
      const buff = dotData.dot_buffs[name];
      if (!buff) continue;
      out.push({
        buff: name,
        via: "proc",
        source: proc.source,
        stacks,
        cap: proc.application_max_stacks ?? buff.max_stacks_cap ?? buff.max_stacks,
        mode: "per_stack",
        interval: null,
        notes,
      });
    }
  }

  for (const action of weapon.flamer_actions) {
    const gas = dotData.flamer_gas_templates[action.flamer_gas_template];
    if (!gas.damage_profile || !actionProfiles.includes(gas.damage_profile)) continue;
    const burn = weapon.burninating_template ? dotData.burninating_templates[weapon.burninating_template] : null;
    if (!burn) continue;
    const maxStacks = Math.ceil(lerp(burn.max_stacks.lerp_basic, burn.max_stacks.lerp_perfect, burninatingLerpT(weapon, dotData, "max_stacks", opts)));
    const rate = lerp(
      burn.stack_application_rate.lerp_basic,
      burn.stack_application_rate.lerp_perfect,
      burninatingLerpT(weapon, dotData, "stack_application_rate", opts),
    );
    const isAuto = action.kind === "flamer_gas";
    out.push({
      buff: gas.dot_buff_name,
      via: "flamer",
      source: `${action.source} (${gas.source})`,
      stacks: gas.num_stacks_base + (opts.crit ? gas.num_extra_stacks_crit : 0),
      cap: maxStacks,
      mode: "batch",
      interval: isAuto ? rate : null,
      notes: isAuto ? [] : ["burst flame applies once per shot (action_flamer_gas_burst.lua:313-329)"],
    });
  }

  const armorType = breed.base_armor_type ?? "unarmored";
  // Hip and aimed shells share one damage profile; prefer the source action named after the key
  // (action_shoot_hip vs action_shoot_zoomed), one entry per shell.
  const shellActions = weapon.shotshell_actions.filter((a) => {
    const profile = dotData.shotshell_applications[a.shotshell].damage_profile;
    return profile != null && actionProfiles.includes(profile);
  });
  const named = shellActions.filter((a) => a.action.includes(actionKey));
  const seen = new Set<string>();
  for (const action of named.length ? named : shellActions) {
    if (seen.has(action.shotshell)) continue;
    seen.add(action.shotshell);
    const shell = dotData.shotshell_applications[action.shotshell];
    // action_shoot_pellets.lua:756-762, math.round = floor(x + 0.5) (math.lua:128-134)
    const hits = Math.max(shell.min_num_hits[armorType] ?? 0, opts.pelletsHit ?? 0);
    const stacks = Math.min(shell.max_stack_per_attack, Math.floor(hits * shell.stacks_per_pellet + 0.5));
    out.push({
      buff: shell.buff,
      via: "shotshell",
      source: `${shell.source} (${action.source})`,
      stacks,
      cap: shell.max_stacks,
      mode: "per_stack",
      interval: null,
      notes: [`only with the special shell loaded (${action.slot})`],
    });
  }
  return out;
}

// -- Results --------------------------------------------------------------------

export interface DotActionResult {
  weapon_template: string;
  action: string;
  breed: string;
  buff: string;
  dot_type: DotType;
  via: ResolvedDotApplication["via"];
  application_source: string;
  buff_source: string;
  stacks_per_application: number;
  application_cap: number;
  application_interval: number | null;
  /** Stacks held under sustained application. */
  steady_stacks: number;
  /** Applications from zero to steady stacks. */
  applications_to_steady: number;
  tick_interval: number;
  tick_damage_steady: number;
  sustained_dps: number;
  /** One application on a clean target, summed over every tick until the stacks decay. */
  damage_per_application: number;
  ticks_per_application: number;
  /** Target HP at the difficulty, and seconds of steady DoT to kill from full. */
  target_hp: number | null;
  seconds_to_kill_steady: number | null;
  notes: string[];
}

/** Sustained-fire DPS over the second half of a long application train. */
function trainDps(buff: DotBuff, app: ResolvedDotApplication, interval: number, tick: (s: number) => number): { dps: number; steady: number } {
  const horizon = Math.max(60, interval * 40, (buff.duration ?? 0) * 6);
  const apps: DotApplication[] = [];
  for (let t = 0; t <= horizon; t += interval) apps.push({ t, stacks: app.stacks, cap: app.cap, mode: app.mode });
  const ticks = simulateDot(buff, apps, tick, horizon);
  const window = ticks.filter((k) => k.t > horizon / 2);
  const damage = window.reduce((s, k) => s + k.damage, 0);
  const steady = window.length ? Math.max(...window.map((k) => k.stacks)) : 0;
  return { dps: damage / (horizon / 2), steady };
}

export function dotForAction(
  weaponTemplate: string,
  actionKey: string,
  breedId: string,
  calcData: CalculatorData,
  dotData: DotData,
  opts: DotOptions = {},
): DotActionResult[] {
  const breed = calcData.breeds.find((b) => b.id === breedId);
  if (!breed) throw new Error(`Unknown breed '${breedId}'`);
  const hp = breed.difficulty_health?.[opts.difficulty ?? "damnation"] ?? null;

  return resolveDotApplications(weaponTemplate, actionKey, breed, calcData, dotData, opts).map((app) => {
    const buff = dotData.dot_buffs[app.buff];
    const tick = (stacks: number) => dotTickDamage({ buff, stacks, breed, calcData, dotData, buffStack: opts.buffStack });
    const single = simulateDot(buff, [{ t: 0, stacks: app.stacks, cap: app.cap, mode: app.mode }], tick);
    const interval = app.interval ?? opts.applicationInterval ?? null;
    const hardCap = buff.max_stacks_cap ?? buff.max_stacks;
    let steady: number;
    let dps: number;
    if (interval == null) {
      steady = app.mode === "batch"
        ? Math.min(hardCap, app.cap - 1 + app.stacks)
        : Math.min(hardCap, app.cap);
      dps = tick(steady) / buff.interval;
    } else {
      ({ dps, steady } = trainDps(buff, app, interval, tick));
    }
    return {
      weapon_template: weaponTemplate,
      action: actionKey,
      breed: breedId,
      buff: app.buff,
      dot_type: dotType(buff),
      via: app.via,
      application_source: app.source,
      buff_source: buff.source,
      stacks_per_application: app.stacks,
      application_cap: app.cap,
      application_interval: interval,
      steady_stacks: steady,
      applications_to_steady: app.stacks > 0 ? Math.ceil(steady / app.stacks) : 0,
      tick_interval: buff.interval,
      tick_damage_steady: tick(steady),
      sustained_dps: dps,
      damage_per_application: single.reduce((s, k) => s + k.damage, 0),
      ticks_per_application: single.length,
      target_hp: hp,
      seconds_to_kill_steady: hp != null && dps > 0 ? hp / dps : null,
      notes: app.notes,
    };
  });
}
