// BOT:* compatibility flags for a build: each flag names a limitation BetterBots (BB) bots
// still have, and fires when the build's buff data depends on it. The data is what
// effects:build extracts into each entity's `calc`: proc triggers and checks, tagged
// conditions, stat names and keywords. Names and descriptions are never read.
// The vocabulary and the BB source behind each premise are listed in AGENTS.md.

import { EDGES_ROOT, ENTITIES_ROOT, listJsonFiles, loadJsonFile } from "./load.js";

export const BOT_FLAG_ORDER = [
  "BOT:DODGE_CENTRIC_PLAYSTYLE",
  "BOT:NO_WEAKSPOT",
  "BOT:NO_POSITIONING",
  "BOT:NO_BLOCK_TIMING",
  "BOT:ABILITY_OK",
  "BOT:ABILITY_MISSING",
] as const;

/**
 * What an entity's buff data makes it depend on.
 * - dodge: procs on a dodge or slide end, a sliding condition, or a dodge stat.
 * - melee_weakspot: a weakspot stat, check or hit param on melee hits: a melee_* weakspot
 *   stat, a proc that also checks a melee hit, or any weakspot signal of a melee blessing.
 * - backstab / flank: backstab or flanking stats, keywords and proc checks.
 * - perfect_block: procs on, or is conditioned on, a perfect block.
 */
export type BotSignalKind =
  | "dodge"
  | "melee_weakspot"
  | "backstab"
  | "flank"
  | "perfect_block";

/** Signal kind -> the calc facts that produced it (e.g. "trigger on_successful_dodge"). */
export type BotSignals = Partial<Record<BotSignalKind, string[]>>;

interface CalcEffect {
  stat?: string | null;
  condition?: string | null;
  trigger?: string | null;
}

interface CalcProc {
  trigger: string;
  checks: string[];
  params: string[];
}

interface EntityCalc {
  effects?: CalcEffect[];
  tiers?: Array<{ effects?: CalcEffect[] }>;
  keywords?: string[];
  procs?: CalcProc[];
  conditional_keywords?: Array<{ condition: string | null; keywords: string[] }>;
}

interface Entity {
  id: string;
  calc?: EntityCalc;
}

/** Scorecard weapon result fields the flags read. */
interface WeaponResultLike {
  slot: string | null;
  blessings: { blessings: Array<{ internal: string | null }> };
}

const DODGE_TRIGGERS = new Set(["on_successful_dodge", "on_dodge_start", "on_sprint_dodge", "on_slide_end"]);

let _entitiesById: Map<string, Entity> | null = null;
let _instancesByFamily: Map<string, string[]> | null = null;

function loadEntities(): Map<string, Entity> {
  if (_entitiesById) return _entitiesById;
  _entitiesById = new Map();
  for (const path of listJsonFiles(ENTITIES_ROOT)) {
    for (const entity of loadJsonFile(path) as Entity[]) {
      _entitiesById.set(entity.id, entity);
    }
  }
  return _entitiesById;
}

function loadInstancesByFamily(): Map<string, string[]> {
  if (_instancesByFamily) return _instancesByFamily;
  _instancesByFamily = new Map();
  for (const path of listJsonFiles(EDGES_ROOT)) {
    for (const edge of loadJsonFile(path) as Array<{ type: string; from_entity_id: string; to_entity_id: string }>) {
      if (edge.type !== "instance_of") continue;
      const instances = _instancesByFamily.get(edge.to_entity_id) ?? [];
      instances.push(edge.from_entity_id);
      _instancesByFamily.set(edge.to_entity_id, instances);
    }
  }
  return _instancesByFamily;
}

/**
 * Bot signals of one entity's buff data. `slot` is the weapon slot a blessing sits on;
 * every weakspot signal of a melee blessing is a melee one.
 */
export function entityBotSignals(entity: Entity, slot: string | null = null): BotSignals {
  const signals = new Map<BotSignalKind, Set<string>>();
  const add = (kind: BotSignalKind, fact: string) => {
    const facts = signals.get(kind) ?? new Set<string>();
    facts.add(fact);
    signals.set(kind, facts);
  };
  const meleeSlot = slot === "melee";

  const calc = entity.calc ?? {};
  for (const keyword of calc.keywords ?? []) {
    if (keyword === "allow_backstabbing") add("backstab", `keyword ${keyword}`);
    if (keyword === "allow_flanking") add("flank", `keyword ${keyword}`);
  }
  for (const { condition } of calc.conditional_keywords ?? []) {
    if (condition === "sliding") add("dodge", `conditional keywords while ${condition}`);
  }

  for (const { trigger, checks, params } of calc.procs ?? []) {
    if (DODGE_TRIGGERS.has(trigger)) add("dodge", `proc ${trigger}`);
    if (trigger === "on_perfect_block") add("perfect_block", `proc ${trigger}`);
    if (checks.includes("is_backstab") || params.includes("is_backstab")) add("backstab", `proc ${trigger} is_backstab`);

    // on_non_weakspot_hit_* checks pay out on the body hits bots already land.
    const weakspot = [
      ...checks.filter((check) => check.includes("weakspot") && !check.includes("non_weakspot")),
      ...params.filter((param) => param === "hit_weakspot"),
    ];
    const melee = meleeSlot || checks.some((check) => check.startsWith("on_melee_"));
    if (weakspot.length > 0 && melee) add("melee_weakspot", `proc ${trigger} ${weakspot.join("+")}`);
  }

  const effects = [...(calc.effects ?? []), ...(calc.tiers ?? []).flatMap((tier) => tier.effects ?? [])];
  for (const { stat, condition, trigger } of effects) {
    // Compound tags read "all:wielded+sliding"; match on the parts.
    const conditionParts = condition ? condition.split(/[:+]/) : [];

    if (trigger && DODGE_TRIGGERS.has(trigger)) add("dodge", `trigger ${trigger}`);
    if (trigger === "on_perfect_block") add("perfect_block", `trigger ${trigger}`);

    for (const part of conditionParts) {
      if (part === "sliding") add("dodge", `condition ${condition}`);
      if (part === "perfect_block") add("perfect_block", `condition ${condition}`);
    }

    if (!stat) continue;
    if (stat.includes("dodge") && !stat.startsWith("count_as_dodge")) add("dodge", `stat ${stat}`);
    if (stat.includes("weakspot") && (meleeSlot || stat.startsWith("melee_"))) add("melee_weakspot", `stat ${stat}`);
    if (stat.startsWith("backstab_")) add("backstab", `stat ${stat}`);
    if (stat.startsWith("flanking_")) add("flank", `stat ${stat}`);
  }

  return Object.fromEntries([...signals].map(([kind, facts]) => [kind, [...facts].sort()]));
}

function canonicalId(value: unknown): string | null {
  if (value == null || typeof value !== "object") return null;
  const record = value as { canonical_entity_id?: unknown; name?: unknown };
  if (typeof record.canonical_entity_id === "string") return record.canonical_entity_id;
  return canonicalId(record.name);
}

/** A build entity whose buff data feeds the flags. */
export interface BotFlagSource {
  /** Selection role: ability, blitz, aura, keystone, talent or blessing. */
  role: string;
  /** Entities whose calc is read: the selection itself, or a blessing's weapon trait(s). */
  entityIds: string[];
  signals: BotSignals;
}

/**
 * Entities behind a build's selections with their bot signals. A blessing reads the weapon
 * trait the scorecard matched on its weapon; without one, every trait of its blessing family.
 */
export function botFlagSources(build: Record<string, unknown>, weaponResults: WeaponResultLike[]): BotFlagSource[] {
  const entities = loadEntities();
  const sources: BotFlagSource[] = [];
  const addSource = (role: string, entityIds: string[], slot: string | null) => {
    const merged = new Map<BotSignalKind, Set<string>>();
    for (const id of entityIds) {
      const entity = entities.get(id);
      if (!entity) continue;
      for (const [kind, facts] of Object.entries(entityBotSignals(entity, slot)) as Array<[BotSignalKind, string[]]>) {
        const set = merged.get(kind) ?? new Set<string>();
        for (const fact of facts) set.add(fact);
        merged.set(kind, set);
      }
    }
    sources.push({
      role,
      entityIds,
      signals: Object.fromEntries([...merged].map(([kind, facts]) => [kind, [...facts].sort()])),
    });
  };

  for (const role of ["ability", "blitz", "aura", "keystone"]) {
    const id = canonicalId(build[role]);
    if (id) addSource(role, [id], null);
  }

  const talents = Array.isArray(build.talents)
    ? build.talents
    : (build.talents as { active?: unknown[] } | undefined)?.active ?? [];
  for (const talent of talents) {
    const id = canonicalId(talent);
    if (id) addSource("talent", [id], null);
  }

  const weapons = (build.weapons as Array<{ blessings?: unknown[] }> | undefined) ?? [];
  weapons.forEach((weapon, weaponIndex) => {
    const result = weaponResults[weaponIndex];
    (weapon?.blessings ?? []).forEach((blessing, blessingIndex) => {
      const traitId = result?.blessings.blessings[blessingIndex]?.internal ?? null;
      const familyId = canonicalId(blessing);
      const ids = traitId ? [traitId] : familyId ? loadInstancesByFamily().get(familyId) ?? [] : [];
      if (ids.length > 0) addSource("blessing", ids, result?.slot ?? null);
    });
  });

  return sources;
}

export function computeBotFlags(build: Record<string, unknown>, weaponResults: WeaponResultLike[]): string[] {
  const sources = botFlagSources(build, weaponResults);
  const count = (kind: BotSignalKind) => sources.filter((source) => source.signals[kind]).length;
  const flags = new Set<string>();

  // A playstyle and a dependence need two selections; one is a single wasted pick.
  if (count("dodge") >= 2) flags.add("BOT:DODGE_CENTRIC_PLAYSTYLE");
  if (count("melee_weakspot") >= 2) flags.add("BOT:NO_WEAKSPOT");
  if (
    count("backstab") > 0
    || sources.filter((source) => source.signals.backstab || source.signals.flank).length >= 2
  ) {
    flags.add("BOT:NO_POSITIONING");
  }
  if (count("perfect_block") > 0) flags.add("BOT:NO_BLOCK_TIMING");

  // A resolution check, not a capability check: BB drives every combat ability.
  const hasAbility = canonicalId(build.ability) != null;
  const hasBlitz = canonicalId(build.blitz) != null;
  if (hasAbility && hasBlitz) {
    flags.add("BOT:ABILITY_OK");
  } else if (hasAbility || hasBlitz) {
    flags.add("BOT:ABILITY_MISSING");
  }

  return BOT_FLAG_ORDER.filter((flag) => flags.has(flag));
}
