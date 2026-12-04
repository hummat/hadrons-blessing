/**
 * Kill throughput of every player weapon mark, from HB's own calculators.
 * Display only: no score reads it.
 *
 * Two build-independent numbers at Damnation, with an empty buff stack (no
 * talents, blessings, perks or curios), the calculators' default quality of
 * 0.8 and perfect aim:
 *
 * - horde: seconds per kill against the cleave calculator's
 *   `mixed_melee_horde` (2 poxwalkers, 2 scab/dreg roamers, 2 scab/dreg
 *   bruisers), repeating the best single sustained attack profile against the
 *   survivors at its sustained rate, reloads included; the final attack counts
 *   as the share of it the last survivor needed;
 * - elite: seconds to kill one target from a full magazine (hits at the
 *   in-magazine rate plus the reloads between them), best sustained attack or
 *   activated hit (see below) per breed, best of a torso hit and a weakspot
 *   head hit, geometric mean over every breed tagged `elite` or `special`
 *   (mutator variants left out).
 *
 * Attack rate (weapon-timing.ts): each action-map key gets the best repeatable
 * chain of its own attack actions (`weaponThroughput` over the weapon's timing
 * actions with every other attack removed); a key without such a loop
 * (charged explosions, push follow-ups, toggle activation sweeps) takes the
 * weapon's best chain. A loop the source leaves ungated runs at its attack
 * action's total_time (see attackTiming). Heat and peril venting are not in
 * the timing data, so heat never limits the rate.
 *
 * Damage over time (dot-model.ts): the steady sustained DPS of the DoT an
 * action applies natively, applied once per attack interval, adds that
 * interval's DoT damage to every hit; on the horde it ticks on every target the
 * attack has hit. Special shotgun shells are a limited ammo pool and stay out.
 *
 * Area hits (action-aoe.ts) land at their most favourable spot on a fixed hit
 * zone. The horde stands within HORDE_RADIUS of the impact point, so a radial
 * area (explosion, push, shout) hits the share (radius / HORDE_RADIUS)^2 of it
 * and a chain its max targets. Flamer gas passes through every unit in its
 * cone (action_flamer_gas.lua:119-246), so it hits the share of the horde its
 * cone covers at the ranged close distance (size_of_flame range and spread
 * half-angle), each target on the torso. A sweep or shot cleaves through the
 * horde with its attack cleave budget.
 *
 * Activated modes (`<category>:<mode>` keys) count by how long the weapon
 * special stays active, from its class in the source
 * (scripts/extension_systems/weapon/special_classes/):
 *
 * - sustained: toggles (ActivateToggle, Shovels), held charge (Charging, ends
 *   only on overheat), and a timed window whose cooldown leaves it active at
 *   least SUSTAINED_UPTIME of the time (CooldownCharges, 4 s on and 1 s per
 *   charge: 0.8); `sticky`, `toggle` and `explosion` modes need no special.
 *   These join the moveset in both numbers.
 * - one-hit: the special ends on the hit that lands (DeactivateAfterNumActivations
 *   after `num_activations`, WarpChargedAttacks, ExplodeOnImpact,
 *   SelfDisorientation). Each activation costs one attack slot, so active hits
 *   fill n / (n + 1) of the slots and the rest deal nothing.
 * - charge-limited: active hits are capped by charge regeneration and the
 *   remaining slots take the best sustained hit: hit-fed charges (HitCharges,
 *   1 per hit plus passive regain over 5 per active sweep) and a cooldown
 *   (ExplodeOnImpactCooldown, one active hit per cooldown). Kill-fed charges
 *   (KillCountCharges) have no modelled regain and stay out.
 *
 * One-hit and charge-limited hits count in the elite number only, weighted by
 * that uptime. Blocking, dodging, mobility, aim and recoil are not modelled.
 *
 * Player weapons are the shared weapon entities whose source template sits
 * outside `weapon_templates/bot_weapons/`; luggables (`luggable`,
 * `luggable_light`) have action maps but no weapon entity.
 */

import { ENTITIES_ROOT, listJsonFiles, loadJsonFile } from "./load.js";
import { adaptBreed, computeHit, loadCalculatorData, resolveProfileForQuality } from "./damage-calculator.js";
import type { CalculatorData } from "./damage-calculator.js";
import { HORDE_COMPOSITIONS, resolveCleaveBudget, simulateCleave } from "./cleave-calculator.js";
import { areaHit, areaHitZone, resolveAoe, variantAoe, type ActionAoe } from "./action-aoe.js";
import {
  loadWeaponTiming,
  RANGED_ATTACK_KINDS,
  weaponThroughput,
  type WeaponTimingData,
} from "./weapon-timing.js";
import { dotForAction, loadDotData, type DotData } from "./dot-model.js";
import { classifyAction, resolveLerpable } from "./weapon-action-facts.js";

// -- Types --------------------------------------------------------------------

/** Build-independent kill throughput of one weapon mark; display only. */
export interface WeaponKillThroughput {
  /** Seconds per kill clearing the mixed horde at the sustained attack rate, reloads included. */
  horde_s_per_kill: number;
  /** Geometric mean seconds to kill one elite or special, from a full magazine. */
  elite_s_per_kill: number;
}

/** Inputs of the model; `loadWeaponThroughputData` reads them from the generated files. */
export interface WeaponThroughputData {
  calcData: CalculatorData;
  timing: WeaponTimingData;
  dot: DotData;
}

interface Profile {
  id?: string;
  power_distribution?: { attack?: number | number[]; impact?: number | number[] };
  cleave_distribution?: { attack?: number | number[]; impact?: number | number[] };
  melee_attack_strength?: unknown;
  [key: string]: unknown;
}

interface Breed {
  id: string;
  tags?: string[];
  difficulty_health?: Record<string, number>;
  hit_mass?: Record<string, number>;
  [key: string]: unknown;
}

interface ActionMapEntry {
  weapon_template: string;
  actions: Record<string, string[]>;
  variants?: { key: string; action: string; mode: string; profile: string; aoe?: ActionAoe }[];
  weapon_special?: Record<string, unknown> | null;
}

/** One damage profile of one action-map key, with its rate and availability. */
interface Attack {
  key: string;
  raw: Profile;
  resolved: Profile;
  aoe: ActionAoe | undefined;
  /** Sustained seconds per attack, reloads included. */
  seconds: number;
  /** Seconds per attack within a magazine. */
  timePerAttack: number;
  /** Attacks per magazine and reload seconds; null without a magazine. */
  magazine: { attacks: number; reload: number } | null;
  /** Share of attack slots this hit can fill; 1 = sustained moveset. */
  uptime: number;
  /** Charge-limited: the other slots take the best sustained hit (one-hit: they deal nothing). */
  fill: boolean;
  specialActive: boolean;
  /** Horde targets an area hit or gas cone reaches; 0 for a sweep or shot, which cleaves. */
  areaTargets: number;
  /** Flamer gas: hits the torso of every target in its cone, never a weakspot. */
  gasCone: boolean;
}

// -- Settings -----------------------------------------------------------------

const DIFFICULTY = "damnation";
const QUALITY = 0.8;
const HORDE = HORDE_COMPOSITIONS.mixed_melee_horde;
/** Radius in metres the six-target horde packs into around an area hit. */
const HORDE_RADIUS = 2;
/** Attack cap for a horde the profile cannot clear (zero damage on some breed). */
const MAX_HORDE_ATTACKS = 100;
/** Seconds-to-kill cap so an attack that cannot hurt an armor type stays finite in the mean. */
const MAX_SECONDS_TO_KILL = 60;
/** Activated-mode uptime at or above which the mode counts as sustained moveset. */
const SUSTAINED_UPTIME = 0.75;
/**
 * How long each weapon special class keeps its active state (see the module
 * comment and the class files under scripts/extension_systems/weapon/special_classes/).
 */
const SPECIAL_UPTIME: Record<string, "sustained" | "window" | "one_hit" | "hit_charges" | "cooldown_one_hit" | "kill_charges"> = {
  WeaponSpecialActivateToggle: "sustained",
  WeaponSpecialShovels: "sustained",
  WeaponSpecialCharging: "sustained",
  WeaponSpecialCooldownCharges: "window",
  WeaponSpecialDeactivateAfterNumActivations: "one_hit",
  WeaponSpecialWarpChargedAttacks: "one_hit",
  WeaponSpecialExplodeOnImpact: "one_hit",
  WeaponSpecialSelfDisorientation: "one_hit",
  WeaponSpecialHitCharges: "hit_charges",
  WeaponSpecialExplodeOnImpactCooldown: "cooldown_one_hit",
  WeaponSpecialKillCountCharges: "kill_charges",
};

// -- Player weapons -----------------------------------------------------------

/** Every player weapon mark (template name) from the shared weapon entities, sorted. */
export function listPlayerWeapons(): string[] {
  const weapons: string[] = [];
  for (const path of listJsonFiles(ENTITIES_ROOT)) {
    for (const record of loadJsonFile(path) as Array<Record<string, unknown>>) {
      if (record.kind !== "weapon") continue;
      const refs = record.refs as Array<{ path: string }> | undefined;
      if (refs?.some((ref) => ref.path.includes("/weapon_templates/bot_weapons/"))) continue;
      const slot = (record.attributes as { slot?: string } | undefined)?.slot;
      if (slot !== "melee" && slot !== "ranged") continue;
      weapons.push(record.internal_name as string);
    }
  }
  return weapons.sort();
}

// -- Attacks ------------------------------------------------------------------

interface Context {
  data: WeaponThroughputData;
  profiles: Map<string, Profile>;
  actionMaps: Map<string, ActionMapEntry>;
  breeds: Map<string, Breed>;
  eliteBreeds: Breed[];
  closeDistance: number;
  aimedDistance: number;
  dotWeapons: Set<string>;
}

function buildContext(data: WeaponThroughputData): Context {
  const { calcData } = data;
  const breeds = new Map<string, Breed>();
  for (const raw of calcData.breeds) {
    const breed = adaptBreed(raw as never) as unknown as Breed;
    breeds.set(breed.id, breed);
  }
  const close = calcData.constants.ranged_close ?? 12.5;
  const far = calcData.constants.ranged_far ?? 30;
  return {
    data,
    profiles: new Map((calcData.profiles as Profile[]).map((p) => [p.id!, p])),
    actionMaps: new Map((calcData.actionMaps as ActionMapEntry[]).map((am) => [am.weapon_template, am])),
    breeds,
    eliteBreeds: [...breeds.values()].filter((b) => {
      const tags = b.tags ?? [];
      return (tags.includes("elite") || tags.includes("special")) && !tags.includes("mutator");
    }),
    closeDistance: close,
    aimedDistance: close + (far - close) / 2,
    dotWeapons: new Set(data.dot.weapons.map((w) => w.weapon_template)),
  };
}

interface AttackTiming {
  /** Seconds per attack within a magazine. */
  timePerAttack: number;
  /** Sustained seconds per attack, reloads included. */
  seconds: number;
  magazine: { attacks: number; reload: number } | null;
}

/**
 * Attack timing of one action-map key (or of the whole weapon when `key` is
 * null): the best repeatable chain over the weapon's timing actions with every
 * attack of another key removed. Activated modes keep the attacks of their own
 * timing mode (toggle or special_active) next to the base ones. A loop the
 * source leaves ungated (`inputLimited`, e.g. semi-automatic rifles whose shot
 * chains to itself without a chain_time) runs at the attack action's own
 * total_time instead of the fixed frame. Null when no such loop exists.
 */
function attackTiming(timing: WeaponTimingData, template: string, key: string | null): AttackTiming | null {
  const weapon = timing.weapons.find((w) => w.weapon_template === template);
  if (!weapon) return null;
  let actions = weapon.actions;
  if (key) {
    const [category, mode] = key.split(":");
    const timingMode = mode === "toggle" ? "toggle" : mode?.startsWith("special_active") ? "special_active" : "base";
    actions = {};
    for (const [name, action] of Object.entries(weapon.actions)) {
      const isAttack = action.kind === "sweep" || RANGED_ATTACK_KINDS.has(action.kind);
      if (action.mode !== "base" && action.mode !== timingMode) continue;
      if (isAttack) {
        const matches = mode === "toggle"
          ? action.mode === "toggle"
          : classifyAction(name, action.kind) === category;
        if (!matches) continue;
      }
      actions[name] = { ...action, mode: "base" };
    }
  }
  const throughput = weaponThroughput({ ...timing, weapons: [{ ...weapon, actions }] }, template, QUALITY);
  if (!throughput) return null;
  let timePerAttack = throughput.timePerAttack;
  if (throughput.cycle.inputLimited) {
    const attackTimes = throughput.cycle.actions
      .map((name) => actions[name])
      .filter((a) => (a.kind === "sweep" || RANGED_ATTACK_KINDS.has(a.kind)) && a.total_time != null)
      .map((a) => a.total_time!);
    if (attackTimes.length) timePerAttack = Math.max(timePerAttack, Math.min(...attackTimes));
  }
  const mag = throughput.magazine;
  return {
    timePerAttack,
    seconds: mag ? (mag.attacksPerMagazine * timePerAttack + mag.reloadTime) / mag.attacksPerMagazine : timePerAttack,
    magazine: mag ? { attacks: mag.attacksPerMagazine, reload: mag.reloadTime } : null,
  };
}

/** Share of attack slots an activated mode's hit can fill (see the module comment). */
function modeUptime(mode: string, special: Record<string, unknown> | null | undefined, seconds: number): { uptime: number; fill: boolean } {
  if (!mode.startsWith("special_active")) return { uptime: 1, fill: false };
  const cls = String(special?.class ?? "");
  const kind = SPECIAL_UPTIME[cls];
  if (!kind) throw new Error(`weapon-throughput: no uptime rule for weapon special class '${cls}'`);
  const num = (field: string) => (typeof special?.[field] === "number" ? (special[field] as number) : 0);
  switch (kind) {
    case "sustained":
      return { uptime: 1, fill: false };
    case "window": {
      const uptime = num("active_duration") / (num("active_duration") + num("cooldown"));
      return { uptime: uptime >= SUSTAINED_UPTIME ? 1 : uptime, fill: true };
    }
    case "one_hit": {
      const n = num("num_activations") || 1;
      return { uptime: n / (n + 1), fill: false };
    }
    case "hit_charges": {
      const gain = num("hit_num_charges_to_add") + (num("passive_num_charges_to_add") * seconds) / num("passive_charge_add_interval");
      return { uptime: Math.min(1, gain / num("num_charges_to_consume_on_sweep")), fill: true };
    }
    case "cooldown_one_hit":
      return { uptime: Math.min(0.5, seconds / num("cooldown")), fill: true };
    case "kill_charges":
      return { uptime: 0, fill: false };
  }
}

/** Horde targets an area hit reaches (see the module comment). */
function areaTargetCount(aoe: ActionAoe): number {
  if (aoe.kind === "chain") return Math.min(HORDE.length, Math.max(1, aoe.max_targets ?? 1));
  const geometry = resolveAoe(aoe, QUALITY);
  const radius = (aoe.kind === "shout" ? geometry.range : geometry.radius) as number | null;
  if (radius == null) return 1;
  return radialShare(radius);
}

/** Targets of the packed horde inside a disc of `radius` around its centre. */
function radialShare(radius: number): number {
  return Math.round(Math.min(HORDE.length, Math.max(1, HORDE.length * (radius / HORDE_RADIUS) ** 2)));
}

/**
 * Horde targets the gas cone of a key's flamer gas action reaches, 0 when the
 * key has none. Gas rays pass through every unit they hit (hit mass only lowers
 * the stack count, and min_power_level_multiplier 1 keeps full damage), so the
 * cone reaches every target inside it: the disc of radius
 * distance * tan(spread half-angle) at the ranged close distance.
 */
function gasConeTargets(ctx: Context, template: string, key: string): number {
  const weapon = ctx.data.timing.weapons.find((w) => w.weapon_template === template);
  const cone = weapon?.size_of_flame_template ? ctx.data.timing.size_of_flame_templates[weapon.size_of_flame_template] : undefined;
  if (!weapon || !cone?.range || !cone.spread_angle) return 0;
  const category = key.split(":")[0];
  const isGas = Object.entries(weapon.actions).some(
    ([name, action]) => action.kind.startsWith("flamer_gas") && classifyAction(name, action.kind) === category,
  );
  if (!isGas || resolveLerpable(cone.range, QUALITY) < ctx.closeDistance) return 0;
  return radialShare(ctx.closeDistance * Math.tan((resolveLerpable(cone.spread_angle, QUALITY) * Math.PI) / 180));
}

/** Every attack of the weapon. `action_overheat_explode` is the plasma gun blowing up on its wielder. */
function weaponAttacks(ctx: Context, template: string): Attack[] {
  const map = ctx.actionMaps.get(template);
  if (!map) throw new Error(`weapon-throughput: no action map for ${template}`);
  const weaponTiming = attackTiming(ctx.data.timing, template, null);
  if (!weaponTiming) throw new Error(`weapon-throughput: no attack timing for ${template}`);
  const out: Attack[] = [];
  for (const [key, ids] of Object.entries(map.actions)) {
    if (key === "action_overheat_explode") continue;
    const mode = key.split(":")[1] ?? "base";
    const { seconds, timePerAttack, magazine } = attackTiming(ctx.data.timing, template, key) ?? weaponTiming;
    const { uptime, fill } = modeUptime(mode, map.weapon_special, seconds);
    if (uptime === 0) continue;
    const gasTargets = gasConeTargets(ctx, template, key);
    for (const id of ids) {
      const raw = ctx.profiles.get(id);
      if (!raw?.power_distribution) continue;
      const aoe = variantAoe(map.variants, key, id);
      out.push({
        key,
        raw,
        resolved: resolveProfileForQuality(raw as never, QUALITY) as Profile,
        aoe,
        seconds,
        timePerAttack,
        magazine,
        uptime,
        fill,
        specialActive: mode !== "base" && mode !== "sticky" && mode !== "explosion",
        areaTargets: aoe ? areaTargetCount(aoe) : gasTargets,
        gasCone: !aoe && gasTargets > 0,
      });
    }
  }
  if (!out.some((a) => a.uptime === 1)) {
    throw new Error(`weapon-throughput: no sustained attack profiles for ${template}`);
  }
  return out;
}

// -- Hits ---------------------------------------------------------------------

function hitDamage(
  ctx: Context,
  profile: Profile,
  breed: Breed,
  hitZone: string,
  weakspot: boolean,
  distance: number,
  targetIndex = 1,
): number {
  return computeHit({
    profile: profile as never,
    hitZone,
    breed: breed as never,
    difficulty: DIFFICULTY,
    flags: weakspot ? { is_weakspot: true } : {},
    buffStack: {},
    quality: QUALITY,
    distance,
    targetIndex,
    constants: ctx.data.calcData.constants as never,
  }).damage;
}

/** Best single-hit damage on a breed: torso or weakspot head, or the fixed zone of an area hit or gas cone. */
function bestHit(ctx: Context, attack: Attack, breed: Breed): number {
  const zone = areaHitZone(attack.aoe) ?? (attack.gasCone ? "torso" : null);
  const ranged = !attack.raw.melee_attack_strength;
  if (zone) return hitDamage(ctx, attack.resolved, breed, zone, false, areaHit(attack.aoe) ? 0 : ranged ? ctx.closeDistance : 0);
  return Math.max(
    hitDamage(ctx, attack.resolved, breed, "torso", false, ranged ? ctx.closeDistance : 0),
    hitDamage(ctx, attack.resolved, breed, "head", true, ranged ? ctx.aimedDistance : 0),
  );
}

/** Steady native DoT DPS an attack's action key keeps on a breed (special shells excluded). */
function dotDps(ctx: Context, template: string, attack: Attack, breedId: string, cache: Map<string, number>): number {
  if (!ctx.dotWeapons.has(template)) return 0;
  const cacheKey = `${attack.key}|${breedId}`;
  let dps = cache.get(cacheKey);
  if (dps === undefined) {
    dps = dotForAction(template, attack.key, breedId, ctx.data.calcData, ctx.data.dot, {
      difficulty: DIFFICULTY,
      specialActive: attack.specialActive,
      applicationInterval: attack.seconds,
    })
      .filter((r) => r.via !== "shotshell")
      .reduce((s, r) => s + r.sustained_dps, 0);
    cache.set(cacheKey, dps);
  }
  return dps;
}

interface HordeTargetState {
  breed_id: string;
  breed: Record<string, unknown>;
  hit_mass: number;
  hp: number;
}

function hordeTargets(ctx: Context): HordeTargetState[] {
  return HORDE.map((t) => {
    const breed = ctx.breeds.get(t.breed_id)!;
    return {
      breed_id: t.breed_id,
      breed: breed as unknown as Record<string, unknown>,
      hit_mass: breed.hit_mass?.[DIFFICULTY] ?? t.hit_mass_damnation,
      hp: breed.difficulty_health![DIFFICULTY],
    };
  });
}

/**
 * Attacks to kill the horde with one attack repeated at its sustained rate,
 * each attack cleaving front to back (or hitting every target an area hit
 * reaches), with its DoT ticking between attacks on every target already hit.
 * The final attack counts as the share of it the toughest survivor needed.
 */
function hordeAttacks(ctx: Context, template: string, attack: Attack, dotCache: Map<string, number>): number {
  const budget = resolveCleaveBudget(attack.raw.cleave_distribution?.attack, QUALITY);
  const zone = areaHitZone(attack.aoe) ?? "torso";
  const distance = attack.raw.melee_attack_strength || areaHit(attack.aoe) ? 0 : ctx.closeDistance;
  const { areaTargets } = attack;
  let alive = hordeTargets(ctx).map((t) => ({ ...t, hitOnce: false, dot: dotDps(ctx, template, attack, t.breed_id, dotCache) }));
  for (let n = 1; n <= MAX_HORDE_ATTACKS; n++) {
    const damage = new Array<number>(alive.length).fill(0);
    if (areaTargets > 0) {
      for (let i = 0; i < Math.min(areaTargets, alive.length); i++) {
        damage[i] = hitDamage(ctx, attack.resolved, alive[i].breed as unknown as Breed, zone, false, distance);
      }
    } else {
      const result = simulateCleave({
        cleaveBudget: budget,
        targets: alive,
        computeDamageForTarget: (target, i) =>
          hitDamage(ctx, attack.resolved, target.breed as unknown as Breed, "torso", false, distance, i + 1),
      });
      result.per_target.forEach((r, i) => (damage[i] = r.damage));
    }
    const hit = alive.map((t, i) => ({ ...t, hitOnce: t.hitOnce || damage[i] > 0 }));
    const loss = hit.map((t, i) => damage[i] + (t.hitOnce ? t.dot * attack.seconds : 0));
    const next = hit.map((t, i) => ({ ...t, hp: t.hp - loss[i] })).filter((t) => t.hp > 0);
    if (next.length === 0) {
      return n - 1 + Math.max(...alive.map((t, i) => t.hp / loss[i]));
    }
    alive = next;
  }
  return MAX_HORDE_ATTACKS;
}

/** Seconds to kill one target from a full magazine: `hits` at the in-magazine rate plus the reloads between them. */
function killSeconds(attack: Attack, hits: number): number {
  const reloads = attack.magazine ? Math.max(0, Math.ceil(hits / attack.magazine.attacks) - 1) : 0;
  return hits * attack.timePerAttack + reloads * (attack.magazine?.reload ?? 0);
}

/**
 * Geometric mean over the elite breeds of the best seconds to kill. A hit's
 * DoT adds its steady damage per attack interval. One-hit activations need an
 * activation slot per active hit (seconds / uptime); charge-limited hits blend
 * their damage rate with the best sustained rate by uptime.
 */
function eliteSeconds(ctx: Context, template: string, attacks: Attack[], dotCache: Map<string, number>): number {
  let logSum = 0;
  for (const breed of ctx.eliteBreeds) {
    const hp = breed.difficulty_health![DIFFICULTY];
    const perHit = attacks.map((a) => bestHit(ctx, a, breed) + dotDps(ctx, template, a, breed.id, dotCache) * a.timePerAttack);
    let best = MAX_SECONDS_TO_KILL;
    let sustainedRate = 0;
    attacks.forEach((a, i) => {
      if (a.uptime < 1 || perHit[i] <= 0) return;
      best = Math.min(best, killSeconds(a, Math.max(1, hp / perHit[i])));
      sustainedRate = Math.max(sustainedRate, perHit[i] / a.timePerAttack);
    });
    attacks.forEach((a, i) => {
      if (a.uptime === 1) return;
      if (a.fill) {
        const rate = a.uptime * (perHit[i] / a.timePerAttack) + (1 - a.uptime) * sustainedRate;
        if (rate > 0) best = Math.min(best, Math.max(a.timePerAttack, hp / rate));
      } else if (perHit[i] > 0) {
        best = Math.min(best, killSeconds(a, Math.max(1, hp / perHit[i])) / a.uptime);
      }
    });
    logSum += Math.log(best);
  }
  return Math.exp(logSum / ctx.eliteBreeds.length);
}

function computeKillThroughput(ctx: Context, template: string): WeaponKillThroughput {
  const attacks = weaponAttacks(ctx, template);
  const dotCache = new Map<string, number>();
  let hordeSeconds = Infinity;
  for (const a of attacks) {
    if (a.uptime === 1) hordeSeconds = Math.min(hordeSeconds, hordeAttacks(ctx, template, a, dotCache) * a.seconds);
  }
  return {
    horde_s_per_kill: hordeSeconds / HORDE.length,
    elite_s_per_kill: eliteSeconds(ctx, template, attacks, dotCache),
  };
}

// -- Public API ---------------------------------------------------------------

export function loadWeaponThroughputData(): WeaponThroughputData {
  return { calcData: loadCalculatorData(), timing: loadWeaponTiming(), dot: loadDotData() };
}

/** Kill throughput of each weapon template in `templates` against `data`. */
export function computeWeaponKillThroughput(templates: string[], data: WeaponThroughputData): Map<string, WeaponKillThroughput> {
  const ctx = buildContext(data);
  return new Map(templates.map((t) => [t, computeKillThroughput(ctx, t)]));
}

let _ctx: Context | null | undefined;
let _players: Set<string> | undefined;
const _cache = new Map<string, WeaponKillThroughput | null>();

/**
 * Kill throughput of a player weapon mark by internal name, computed once per
 * process. Null for non-player weapons, or when the generated calculator data
 * is missing (warns, like loadScorecardDeps).
 */
export function weaponKillThroughputFor(internalName: string | null | undefined): WeaponKillThroughput | null {
  if (!internalName) return null;
  const cached = _cache.get(internalName);
  if (cached !== undefined) return cached;
  if (_ctx === undefined) {
    try {
      _ctx = buildContext(loadWeaponThroughputData());
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      console.warn(`weapon-throughput: generated calculator data missing (${(err as Error).message}); throughput unavailable`);
      _ctx = null;
    }
  }
  _players ??= new Set(listPlayerWeapons());
  const result = _ctx && _players.has(internalName) ? computeKillThroughput(_ctx, internalName) : null;
  _cache.set(internalName, result);
  return result;
}
