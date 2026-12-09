/**
 * Weapon action timing and throughput from the generated
 * `weapon-timing.json` (written by extract-damage-profiles).
 *
 * Breakpoints stay per hit; this module only answers how often a weapon
 * can deliver those hits. Nothing here feeds scoring.
 *
 * Timing model (file:line refer to the pinned decompiled source, `scripts/`):
 * - An action's time scale is its weapon handling template's `time_scale`
 *   (action_handler.lua:383-429), lerped by the weapon stat (`lerp`).
 * - A chain becomes valid once time_in_action >= chain_time / time_scale;
 *   overload_charge kinds multiply instead when time_scale < 1
 *   (action_handler.lua:877-894, weapon_action_handler_data.lua:780-786).
 *   The handler runs per fixed frame, so chain times round up to a tick.
 * - Auto fire repeats every auto_fire_time rounded to the fixed step
 *   (action_shoot.lua:115-122, 283-286; fixed_frame.lua:13-17). An auto-fire
 *   action with a finite total_time (the melta beam) fires for that time and
 *   ends; with only_consume_ammo_on_first_shot it spends its ammunition_usage
 *   once per entry (action_shoot.lua:263, 494-496).
 * - A chain the handler takes on `action_end` fires once the action's
 *   total_time / time_scale has run out (action_handler.lua:815-835,
 *   weapon_action_handler_data.lua:671-675). An action with no chains ends
 *   after its total_time and leaves the weapon idle, where any action with a
 *   start input can begin.
 * - A charge reaches level L after charge_duration * (L - min_charge) /
 *   (1 - min_charge) (charge_action_module.lua:36-45); the charge-to-shot
 *   chain fires at fully_charged_charge_level or 1
 *   (overheat_action_module.lua:53-57).
 * - reload_state actions last the reload template's state time / time_scale
 *   (weapon_action_handler_data.lua:471-476, reload_states.lua:34-38);
 *   reload_shotgun loops refill `refill_amount` rounds per loop.
 */

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

type Lerpable = number | [number, number];

interface TimingChain {
  input: string;
  action: string;
  chain_time: number | null;
  chain_until: number | null;
  on_action_end?: boolean;
}

interface TimingAction {
  kind: string;
  mode: string;
  start_input: string | null;
  total_time: number | null;
  weapon_handling_template: string | null;
  charge_template: string | null;
  ammunition_usage: number | null;
  only_consume_ammo_on_first_shot?: boolean;
  refill_amount?: number | null;
  /** Sweep damage window [start, end] in unscaled seconds. */
  damage_window?: [number, number];
  chains: TimingChain[];
}

interface TimingWeapon {
  weapon_template: string;
  ammo_template: string | null;
  reload_template: string | null;
  /** Key into `size_of_flame_templates` for weapons with flamer gas actions. */
  size_of_flame_template: string | null;
  weapon_special: Record<string, unknown> | null;
  actions: Record<string, TimingAction>;
}

interface HandlingTemplate {
  time_scale: Lerpable | null;
  fire_time: Lerpable | null;
  auto_fire_time: Lerpable | null;
  max_shots: number | null;
}

interface ChargeTemplate {
  charge_duration: Lerpable | null;
  fully_charged_charge_level: number | null;
  min_charge: number | null;
  overheat_percent: Lerpable | null;
  full_charge_overheat_percent: Lerpable | null;
  warp_charge_percent: Lerpable | null;
}

export interface WeaponTimingData {
  tick_rate: number;
  handling_templates: Record<string, HandlingTemplate>;
  charge_templates: Record<string, ChargeTemplate>;
  ammo_templates: Record<string, { clip: Lerpable | null; reserve: Lerpable | null; force_even_numbers: boolean }>;
  reload_templates: Record<string, Array<{ name: string; time: number; refill_ammunition: number | null }>>;
  /** Gas cone per size_of_flame template: range (m) and spread half-angle (degrees). */
  size_of_flame_templates: Record<string, { range: Lerpable | null; spread_angle: Lerpable | null }>;
  weapons: TimingWeapon[];
}

export interface AttackCycle {
  /** Actions in chain order; attacks are counted on entering an attack action. */
  actions: string[];
  attacks: number;
  time: number;
  timePerAttack: number;
  /**
   * True when the source sets no minimum time between two attacks of the
   * loop (a chain without chain_time, no fire delay or charge), so the rate
   * is bounded only by the fixed frame and how fast inputs arrive.
   */
  inputLimited: boolean;
}

export interface WeaponThroughput {
  weapon: string;
  family: "melee" | "ranged";
  /** How the best repeatable rate is reached. */
  pattern: "auto_fire" | "chain";
  /** Best repeatable chain; for auto fire, the held shoot action. */
  cycle: AttackCycle;
  timePerAttack: number;
  attacksPerSecond: number;
  magazine: {
    clip: number;
    reserve: number | null;
    ammoPerAttack: number;
    attacksPerMagazine: number;
    reloadTime: number;
    reloadKind: string;
  } | null;
  /** Attacks per second including reloads (equals attacksPerSecond without a magazine). */
  sustainedPerSecond: number;
  /** Overheat or peril added per attack of the best cycle, and attacks until the 100% cap. */
  heat: { kind: "overheat" | "warp_charge"; perAttack: number; attacksToCap: number } | null;
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PATH = join(__dirname, "..", "..", "data", "ground-truth", "generated", "weapon-timing.json");

export function loadWeaponTiming(path: string = DEFAULT_PATH): WeaponTimingData {
  return JSON.parse(readFileSync(path, "utf-8")) as WeaponTimingData;
}

export const RANGED_ATTACK_KINDS = new Set([
  "shoot_hit_scan", "shoot_pellets", "shoot_projectile", "spawn_projectile",
  "flamer_gas", "flamer_gas_burst", "chain_lightning", "shoot_beam",
]);
const OVERLOAD_KINDS = new Set([
  "overload_charge", "overload_charge_position_finder", "overload_charge_target_finder",
  "overload_charge_weapon_special", "overload_target_finder",
]);
/**
 * Actions that never belong to an attack loop: defence, equip, ammo and heat
 * management, and stance changes (aiming in and out), so a loop stays in one stance.
 */
const NON_LOOP_KIND = /^(block$|block_aiming$|push$|wield$|ranged_wield$|unwield|inspect|reload|vent|toggle_special$|aim$|unaim$)/;

function at(value: Lerpable | null | undefined, lerp: number): number | null {
  if (value == null) return null;
  return Array.isArray(value) ? value[0] + (value[1] - value[0]) * lerp : value;
}

export function weaponThroughput(data: WeaponTimingData, template: string, lerp = 0.8): WeaponThroughput | null {
  const weapon = data.weapons.find((w) => w.weapon_template === template);
  if (!weapon) return null;
  const tick = 1 / data.tick_rate;
  const toTicks = (t: number) => Math.max(1, Math.ceil(t / tick - 1e-9)) * tick;
  const actions = weapon.actions;
  const handling = (a: TimingAction) => (a.weapon_handling_template ? data.handling_templates[a.weapon_handling_template] : undefined);
  const timeScale = (a: TimingAction) => at(handling(a)?.time_scale, lerp) ?? 1;
  const charge = (a: TimingAction) => (a.charge_template ? data.charge_templates[a.charge_template] : undefined);

  const ranged = Object.values(actions).some((a) => a.mode === "base" && RANGED_ATTACK_KINDS.has(a.kind));
  const isAttack = (a: TimingAction) => (ranged ? RANGED_ATTACK_KINDS.has(a.kind) : a.kind === "sweep");

  const autoInterval = (a: TimingAction): number | null => {
    const fire = handling(a);
    const auto = at(fire?.auto_fire_time, lerp);
    if (auto == null) return null;
    return Math.round(auto / tick) * tick;
  };
  const isAutoFire = (a: TimingAction) => autoInterval(a) != null && handling(a)?.max_shots == null && a.total_time == null;
  /** Shots per entry: one per auto-fire step, the steps of a timed auto fire, else the burst size. */
  const shotsPerEntry = (a: TimingAction) => {
    if (!isAttack(a)) return 0;
    if (isAutoFire(a)) return 1;
    const interval = autoInterval(a);
    if (interval != null && handling(a)?.max_shots == null) return Math.ceil(a.total_time! / timeScale(a) / interval - 1e-9);
    return handling(a)?.max_shots ?? 1;
  };

  /** Time an action must run before it can leave through `chain`, before fixed-frame rounding. */
  const rawLeaveTime = (a: TimingAction, chain: TimingChain): number => {
    const ts = timeScale(a);
    let t = 0;
    if (chain.chain_time != null) {
      t = OVERLOAD_KINDS.has(a.kind) && ts < 1 ? chain.chain_time * ts : chain.chain_time / ts;
    }
    if (chain.on_action_end && a.total_time != null) t = Math.max(t, a.total_time / ts);
    const target = actions[chain.action];
    const ct = charge(a);
    const duration = at(ct?.charge_duration, lerp);
    if (duration != null && target && isAttack(target)) {
      const min = ct?.min_charge ?? 0;
      const level = ct?.fully_charged_charge_level ?? 1;
      t = Math.max(t, duration * (level - min) / (1 - min));
    }
    if (isAttack(a)) {
      const fire = handling(a);
      const firstShot = at(fire?.fire_time, lerp) ?? 0;
      const interval = autoInterval(a) ?? 0;
      t = Math.max(t, firstShot + (shotsPerEntry(a) - 1) * interval);
    }
    // A sweep left before its damage window closes does not finish its hit.
    if (a.damage_window) t = Math.max(t, a.damage_window[1] / timeScale(a));
    return t;
  };
  const leaveTime = (a: TimingAction, chain: TimingChain) => toTicks(rawLeaveTime(a, chain));

  const nodes = Object.keys(actions).filter((name) => actions[name].mode === "base" && !NON_LOOP_KIND.test(actions[name].kind));
  const nodeSet = new Set(nodes);
  const edges: CycleEdge[] = [];
  for (const from of nodes) {
    for (const chain of actions[from].chains) {
      if (!nodeSet.has(chain.action)) continue;
      const raw = rawLeaveTime(actions[from], chain);
      if (!Number.isFinite(raw)) continue;
      edges.push({ from, to: chain.action, cost: toTicks(raw), gated: raw > 0 });
    }
  }
  const starts = nodes.filter((name) => actions[name].start_input != null);
  for (const from of nodes) {
    const a = actions[from];
    if (a.chains.length > 0 || a.total_time == null) continue;
    for (const to of starts) edges.push({ from, to, cost: toTicks(a.total_time / timeScale(a)), gated: true });
  }

  let best = minRatioCycle(nodes, edges, (n) => shotsPerEntry(actions[n]));
  let pattern: WeaponThroughput["pattern"] = "chain";
  for (const name of nodes) {
    const a = actions[name];
    if (!isAttack(a) || !isAutoFire(a)) continue;
    const interval = autoInterval(a)!;
    if (!best || interval < best.timePerAttack) {
      best = { actions: [name], attacks: 1, time: interval, timePerAttack: interval, inputLimited: false };
      pattern = "auto_fire";
    }
  }
  if (!best) return null;

  const attacks = best.actions.map((n) => actions[n]).filter(isAttack);
  const ammoPerAttack = attacks.reduce(
    (s, a) => s + (a.ammunition_usage ?? 1) * (a.only_consume_ammo_on_first_shot ? 1 : shotsPerEntry(a)),
    0,
  ) / best.attacks;
  const magazine = ranged ? magazineFacts(data, weapon, lerp, ammoPerAttack, toTicks, leaveTime) : null;
  const sustainedPerSecond = magazine
    ? magazine.attacksPerMagazine / (magazine.attacksPerMagazine * best.timePerAttack + magazine.reloadTime)
    : 1 / best.timePerAttack;

  return {
    weapon: template,
    family: ranged ? "ranged" : "melee",
    pattern,
    cycle: best,
    timePerAttack: best.timePerAttack,
    attacksPerSecond: 1 / best.timePerAttack,
    magazine,
    sustainedPerSecond,
    heat: heatPerAttack(attacks, best.attacks, charge, lerp),
  };
}

/**
 * Immediate heat or peril each attack adds through its charge template
 * (Overheat.increase_immediate, overheat.lua:31-62). Heat gained while
 * charging (overheat.lua:82-100) and passive decay are not modelled.
 */
function heatPerAttack(
  attackActions: TimingAction[],
  attacks: number,
  charge: (a: TimingAction) => ChargeTemplate | undefined,
  lerp: number,
): WeaponThroughput["heat"] {
  let overheat = 0;
  let warp = 0;
  for (const action of attackActions) {
    const ct = charge(action);
    overheat += at(ct?.overheat_percent, lerp) ?? 0;
    warp += at(ct?.warp_charge_percent, lerp) ?? 0;
  }
  if (overheat === 0 && warp === 0) return null;
  const perAttack = (overheat || warp) / attacks;
  return { kind: overheat ? "overheat" : "warp_charge", perAttack, attacksToCap: Math.floor(1 / perAttack + 1e-9) };
}

function magazineFacts(
  data: WeaponTimingData,
  weapon: TimingWeapon,
  lerp: number,
  ammoPerAttack: number,
  toTicks: (t: number) => number,
  leaveTime: (a: TimingAction, c: TimingChain) => number,
): WeaponThroughput["magazine"] {
  const ammo = weapon.ammo_template ? data.ammo_templates[weapon.ammo_template] : undefined;
  const lerpedClip = at(ammo?.clip, lerp);
  if (lerpedClip == null) return null;
  // Clip and reserve floor; even-number clips round to the closest even first
  // (player_unit_weapon_extension.lua:573-600).
  const clip = Math.floor((ammo!.force_even_numbers ? Math.round(lerpedClip / 2) * 2 : lerpedClip) + 1e-9);
  const lerpedReserve = at(ammo?.reserve, lerp);
  const reserve = lerpedReserve == null ? null : Math.floor(lerpedReserve + 1e-9);
  const attacksPerMagazine = Math.max(1, Math.floor(clip / ammoPerAttack));
  const entries = Object.entries(weapon.actions).filter(([, a]) => a.mode === "base" && a.start_input === "reload");
  const handlingScale = (a: TimingAction) =>
    at(a.weapon_handling_template ? data.handling_templates[a.weapon_handling_template]?.time_scale : null, lerp) ?? 1;

  for (const [, start] of entries) {
    if (start.kind === "reload_state") {
      const states = weapon.reload_template ? data.reload_templates[weapon.reload_template] : undefined;
      const time = states?.[0]?.time ?? start.total_time;
      if (time == null) continue;
      return { clip, reserve, ammoPerAttack, attacksPerMagazine, reloadTime: toTicks(time / handlingScale(start)), reloadKind: "reload_state" };
    }
    if (start.kind === "reload_shotgun") {
      const toLoop = start.chains.find((c) => weapon.actions[c.action]?.kind === "reload_shotgun");
      const loop = toLoop ? weapon.actions[toLoop.action] : undefined;
      const loopSelf = loop?.chains.find((c) => c.action === toLoop!.action);
      if (!toLoop || !loop || !loopSelf || !loop.refill_amount) continue;
      const rounds = clip - (start.refill_amount ?? 0);
      const loops = Math.ceil(rounds / loop.refill_amount);
      const reloadTime = leaveTime(start, toLoop) + loops * leaveTime(loop, loopSelf);
      return { clip, reserve, ammoPerAttack, attacksPerMagazine, reloadTime, reloadKind: "reload_shotgun" };
    }
  }
  return null;
}

interface CycleEdge {
  from: string;
  to: string;
  cost: number;
  /** The source sets a minimum time on this transition. */
  gated: boolean;
}

/**
 * Cycle minimising time per attack (Lawler's parametric search with
 * Bellman-Ford negative-cycle detection). Graphs are a few dozen actions.
 */
function minRatioCycle(
  nodes: string[],
  edges: CycleEdge[],
  attacksOf: (node: string) => number,
): AttackCycle | null {
  const index = new Map(nodes.map((n, i) => [n, i]));
  const findNegativeCycle = (lambda: number): number[] | null => {
    const dist = new Array(nodes.length).fill(0);
    const pred = new Array<number>(nodes.length).fill(-1);
    let last = -1;
    // Every node starts at distance 0 (a virtual source), so shortest paths
    // settle within nodes.length passes; a relaxation in pass nodes.length + 1
    // proves a negative cycle.
    for (let iter = 0; iter <= nodes.length; iter++) {
      last = -1;
      for (const e of edges) {
        const u = index.get(e.from)!;
        const v = index.get(e.to)!;
        const w = e.cost - lambda * attacksOf(e.to);
        if (dist[u] + w < dist[v] - 1e-12) {
          dist[v] = dist[u] + w;
          pred[v] = u;
          last = v;
        }
      }
      if (last === -1) return null;
    }
    let v = last;
    for (let i = 0; i < nodes.length; i++) v = pred[v];
    const cycle = [v];
    for (let u = pred[v]; u !== v; u = pred[u]) cycle.push(u);
    return cycle.reverse();
  };
  const describe = (cycle: number[]): AttackCycle => {
    let time = 0;
    let attacks = 0;
    const steps = cycle.map((from, i) => {
      const to = nodes[cycle[(i + 1) % cycle.length]];
      const edge = edges
        .filter((e) => e.from === nodes[from] && e.to === to)
        .reduce((a, b) => (b.cost < a.cost ? b : a));
      time += edge.cost;
      attacks += attacksOf(to);
      return { edge, attack: attacksOf(to) > 0 };
    });
    // Walk twice from an attack so every attack-to-attack segment is seen whole.
    const first = steps.findIndex((s) => s.attack);
    let inputLimited = false;
    let segmentGated = false;
    for (let k = 1; k <= steps.length; k++) {
      const step = steps[(first + k) % steps.length];
      segmentGated ||= step.edge.gated;
      if (step.attack) {
        inputLimited ||= !segmentGated;
        segmentGated = false;
      }
    }
    const ordered = cycle.map((i) => nodes[i]);
    return { actions: ordered, attacks, time, timePerAttack: time / attacks, inputLimited };
  };

  const maxCost = edges.reduce((m, e) => Math.max(m, e.cost), 0);
  let hi = maxCost * nodes.length + 1;
  let found = findNegativeCycle(hi);
  if (!found) return null;
  let lo = 0;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const cycle = findNegativeCycle(mid);
    if (cycle) {
      hi = mid;
      found = cycle;
    } else {
      lo = mid;
    }
  }
  return describe(found);
}
