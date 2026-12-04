/**
 * Breakpoint checklist scoring -- evaluates a build's weapons against
 * curated breakpoint targets (two-hit Rager head, one-shot Gunner head,
 * etc.) and scores difficulty scaling resilience.
 *
 * The checklist is curated opinion, not game data: it lives in
 * data/curated-breakpoint-checklist.json and every entry cites its evidence.
 * Enemy HP and armour come from the generated breed data.
 * Matrix shape from computeBreakpoints() in damage-calculator.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BREAKPOINT_CHECKLIST_PATH, GENERATED_ROOT } from "./paths.js";
import { HAVOC_DIFFICULTY, HAVOC_RANK } from "./havoc-difficulty.js";
import { baseActionCategory } from "./action-category.js";
import { activationCounts, type ActivationKind, type ChecklistTarget } from "./activation-kind.js";
import { loadScoringCalibration, scoreFromCutoffs } from "./scoring-calibration.js";

// -- Types --------------------------------------------------------------------

interface ChecklistEntry {
  label: string;
  weight: string;
  breed_id: string;
  difficulty: string;
  hit_zone: string;
  scenario: string;
  max_hits: number;
  type?: string;
  min_tier?: string;
  action_category?: string;
  composition?: string;
  min_killed?: number;
  rationale: string;
  sources: string[];
}

interface ChecklistData {
  checklist: ChecklistEntry[];
  weight_values: Record<string, number>;
}

interface BreedResult {
  breed_id: string;
  difficulty: string;
  hitZone: string;
  hitsToKill: number | null;
}

interface ScenarioData {
  breeds: BreedResult[];
}

interface ActionResult {
  type: string;
  /** How the hit is reached (activation-kind.ts); absent means base. */
  activation?: ActivationKind;
  scenarios?: Record<string, ScenarioData>;
  breeds?: StaggerBreedResult[];
  compositions?: Record<string, CleaveCompositionResult>;
}

interface WeaponResult {
  actions: ActionResult[];
}

export interface BreakpointMatrix {
  weapons: WeaponResult[];
  metadata?: { scenarios: string[] };
}

interface BreakdownEntry {
  label: string;
  met: boolean;
  best_htk: number | null;
  max_hits: number;
  weight: string;
}

export interface ScoreResult {
  score: number;
  breakdown: BreakdownEntry[] | DifficultyBreakdown;
  explanations: string[];
}

interface DifficultyEntry {
  label: string;
  damnation_htk: number | null;
  havoc_htk: number | null;
  damnation_met: boolean;
  havoc_met: boolean;
}

interface DifficultyBreakdown {
  havoc_rank: number;
  havoc_met: number;
  damnation_met: number;
  total: number;
  per_entry: DifficultyEntry[];
}

interface StaggerBreedResult {
  breed_id: string;
  difficulty: string;
  stagger_tier: string | null;
}

interface StaggerBreakdownEntry {
  label: string;
  met: boolean;
  best_tier: string;
  min_tier: string;
  weight: string;
}

interface CleaveCompositionResult {
  targets_killed: number;
}

interface CleaveBreakdownEntry {
  label: string;
  met: boolean;
  best_killed: number;
  min_killed: number;
  weight: string;
}

// -- Data Loading -------------------------------------------------------------

let _checklist: ChecklistData | null = null;
let _hordeBreeds: Set<string> | null = null;

function loadChecklist(): ChecklistData {
  if (!_checklist) {
    _checklist = JSON.parse(readFileSync(BREAKPOINT_CHECKLIST_PATH, "utf-8")) as ChecklistData;
  }
  return _checklist;
}

/** Breeds tagged `horde` or `roamer` in the generated breed data (breed `tags`). */
function isHordeBreed(breedId: string): boolean {
  if (!_hordeBreeds) {
    const data = JSON.parse(readFileSync(join(GENERATED_ROOT, "breed-data.json"), "utf-8")) as { breeds: Array<{ id: string; tags?: string[] }> };
    _hordeBreeds = new Set(data.breeds.filter((b) => b.tags?.some((t) => t === "horde" || t === "roamer")).map((b) => b.id));
  }
  return _hordeBreeds.has(breedId);
}

/**
 * Cleave entries name the attack they test (`light`, `heavy`); a mode
 * variant such as `heavy_attack:special_active_explosion` is still that
 * attack, and its activation kind decides whether it may count.
 */
function matchesActionCategory(actionType: string, expectedCategory: string): boolean {
  return baseActionCategory(actionType) === expectedCategory;
}

/** Cleave entries test a horde composition. */
const CLEAVE_TARGET: ChecklistTarget = { check: "cleave", horde: true };

/**
 * For a given weapon's actions at a specific scenario and difficulty,
 * find the best (lowest) hitsToKill across the actions whose activation
 * kind may answer the entry (activationCounts).
 */
function bestHitsToKill(
  actions: ActionResult[],
  scenario: string,
  breedId: string,
  difficulty: string,
  hitZone: string,
): number {
  let best = Infinity;
  const target: ChecklistTarget = { check: "damage", horde: isHordeBreed(breedId), hitZone };

  for (const action of actions) {
    if (!activationCounts(action.activation, target)) continue;
    const scenarioData = action.scenarios?.[scenario];
    if (!scenarioData) continue;

    for (const entry of scenarioData.breeds) {
      if (entry.breed_id !== breedId) continue;
      if (entry.difficulty !== difficulty) continue;
      // Explosions and chain lightning land on center_mass, which answers body checks.
      if (entry.hitZone !== hitZone && !(hitZone === "torso" && entry.hitZone === "center_mass")) continue;
      if (Number.isFinite(entry.hitsToKill) && entry.hitsToKill !== null && entry.hitsToKill < best) {
        best = entry.hitsToKill;
      }
    }
  }

  return best;
}

/**
 * Weighted share of the damage checklist (entries without a `type` field) the build's
 * weapons meet. Null when the matrix has no weapons.
 */
export function measureBreakpointRelevance(matrix: BreakpointMatrix) {
  if (!matrix || !matrix.weapons || matrix.weapons.length === 0) {
    return null;
  }

  const { checklist, weight_values } = loadChecklist();
  const damageEntries = checklist.filter(e => !e.type);

  let weightedHits = 0;
  let weightedTotal = 0;
  const breakdown: BreakdownEntry[] = [];

  for (const entry of damageEntries) {
    const w = weight_values[entry.weight] ?? 1;
    weightedTotal += w;

    let met = false;
    let bestHTK = Infinity;

    for (const weapon of matrix.weapons) {
      const htk = bestHitsToKill(
        weapon.actions,
        entry.scenario,
        entry.breed_id,
        entry.difficulty,
        entry.hit_zone,
      );
      if (htk < bestHTK) bestHTK = htk;
      if (htk <= entry.max_hits) {
        met = true;
      }
    }

    if (met) weightedHits += w;

    breakdown.push({
      label: entry.label,
      met,
      best_htk: Number.isFinite(bestHTK) ? bestHTK : null,
      max_hits: entry.max_hits,
      weight: entry.weight,
    });
  }

  const ratio = weightedTotal > 0 ? weightedHits / weightedTotal : 0;
  return { ratio, weightedHits, weightedTotal, breakdown, entryCount: damageEntries.length };
}

/**
 * Score how many checklist breakpoints the build's weapons can hit: the weighted share
 * met, bucketed by the calibrated cutoffs.
 */
export function scoreBreakpointRelevance(matrix: BreakpointMatrix): ScoreResult | null {
  const m = measureBreakpointRelevance(matrix);
  if (m == null) return null;
  const { breakdown, weightedHits, weightedTotal } = m;
  const score = scoreFromCutoffs(m.ratio, loadScoringCalibration().dimensions.breakpoint_relevance.cutoffs);

  const metCount = breakdown.filter(b => b.met).length;
  const explanations: string[] = [];
  explanations.push(`${metCount}/${m.entryCount} breakpoints met (weighted ${weightedHits}/${weightedTotal})`);

  const missedHigh = breakdown.filter(b => !b.met && b.weight === "high");
  if (missedHigh.length > 0) {
    explanations.push(`Missed high-priority: ${missedHigh.map(b => b.label).join(", ")}`);
  }

  return { score, breakdown, explanations };
}

/**
 * How well the high-priority damage breakpoints hold at Damnation and at Havoc.
 * Havoc is evaluated at HAVOC_RANK minion HP (the only Havoc effect HB models).
 * hold_ratio = (met at Damnation + met at Havoc) / (2 x high entries): every
 * breakpoint held at either difficulty raises it, and one held through Havoc counts
 * twice. Null when the matrix has no weapons; hold_ratio is null without high entries.
 */
export function measureDifficultyScaling(matrix: BreakpointMatrix) {
  if (!matrix || !matrix.weapons || matrix.weapons.length === 0) {
    return null;
  }

  const { checklist } = loadChecklist();
  const highEntries = checklist.filter(e => e.weight === "high" && !e.type);

  let damnationMet = 0;
  let havocMet = 0;
  const perEntry: DifficultyEntry[] = [];

  for (const entry of highEntries) {
    let damnationBest = Infinity;
    let havocBest = Infinity;

    for (const weapon of matrix.weapons) {
      const dHTK = bestHitsToKill(
        weapon.actions,
        entry.scenario,
        entry.breed_id,
        "damnation",
        entry.hit_zone,
      );
      const hHTK = bestHitsToKill(
        weapon.actions,
        entry.scenario,
        entry.breed_id,
        HAVOC_DIFFICULTY,
        entry.hit_zone,
      );
      if (dHTK < damnationBest) damnationBest = dHTK;
      if (hHTK < havocBest) havocBest = hHTK;
    }

    const damnationOk = damnationBest <= entry.max_hits;
    const havocOk = havocBest <= entry.max_hits;
    if (damnationOk) damnationMet++;
    if (havocOk) havocMet++;

    perEntry.push({
      label: entry.label,
      damnation_htk: Number.isFinite(damnationBest) ? damnationBest : null,
      havoc_htk: Number.isFinite(havocBest) ? havocBest : null,
      damnation_met: damnationOk,
      havoc_met: havocOk,
    });
  }

  const total = highEntries.length;
  const hold_ratio = total > 0 ? (damnationMet + havocMet) / (2 * total) : null;
  return { hold_ratio, damnationMet, havocMet, total, perEntry };
}

/**
 * Score how well breakpoints hold from Damnation into Havoc: hold_ratio bucketed by
 * the calibrated cutoffs ("key breakpoints" = the high-weight checklist entries).
 */
export function scoreDifficultyScaling(matrix: BreakpointMatrix): ScoreResult | null {
  const m = measureDifficultyScaling(matrix);
  if (m == null) return null;
  const { damnationMet, havocMet, total, perEntry } = m;
  if (m.hold_ratio == null) {
    return { score: 3, breakdown: { havoc_rank: HAVOC_RANK, havoc_met: 0, damnation_met: 0, total: 0, per_entry: [] }, explanations: ["No high-priority checklist entries"] };
  }
  const score = scoreFromCutoffs(m.hold_ratio, loadScoringCalibration().dimensions.difficulty_scaling.cutoffs);

  const explanations: string[] = [];
  explanations.push(`High-priority: ${damnationMet}/${total} at damnation, ${havocMet}/${total} at havoc ${HAVOC_RANK}`);

  const degraded = perEntry.filter(e => e.damnation_met && !e.havoc_met);
  if (degraded.length > 0) {
    explanations.push(`Degrades at havoc ${HAVOC_RANK}: ${degraded.map(e => e.label).join(", ")}`);
  }

  return {
    score,
    breakdown: {
      havoc_rank: HAVOC_RANK,
      havoc_met: havocMet,
      damnation_met: damnationMet,
      total,
      per_entry: perEntry,
    },
    explanations,
  };
}

// -- Fixed fraction cutoffs ---------------------------------------------------

/**
 * Weighted-fraction -> 1-5 cutoffs for the stagger and cleave checklists. Not
 * calibrated: they are not composite dimensions, and with 3 stagger and 2 cleave
 * entries the weighted fraction takes only a handful of values, so corpus quantiles
 * would be degenerate. Kept at the historical hand-picked values.
 */
const FIXED_FRACTION_CUTOFFS = [0.25, 0.45, 0.65, 0.85];

// -- Stagger tier ordering ----------------------------------------------------

/** Canonical stagger tier rank for comparison. Higher = better. */
const STAGGER_TIER_RANK: Record<string, number> = {
  none: 0,
  null: 0,
  light: 1,
  light_ranged: 1,
  killshot: 1,
  sticky: 1,
  electrocuted: 1,
  blinding: 1,
  companion_push: 1,
  shield_block: 1,
  medium: 2,
  shield_heavy_block: 2,
  heavy: 3,
  shield_broken: 3,
  wall_collision: 3,
  explosion: 4,
};

/**
 * For a given weapon's actions at a specific difficulty, find the best
 * (highest) stagger tier for a breed across the actions whose activation
 * kind may answer the entry (activationCounts).
 */
function bestStaggerTier(actions: ActionResult[], breedId: string, difficulty: string): string {
  let bestRank = 0;
  let bestTier = "none";
  const target: ChecklistTarget = { check: "stagger", horde: isHordeBreed(breedId) };

  for (const action of actions) {
    if (!activationCounts(action.activation, target)) continue;
    for (const entry of (action.breeds ?? [])) {
      if (entry.breed_id !== breedId) continue;
      if (entry.difficulty !== difficulty) continue;

      const tier = entry.stagger_tier ?? "none";
      const rank = STAGGER_TIER_RANK[tier] ?? 0;
      if (rank > bestRank) {
        bestRank = rank;
        bestTier = tier;
      }
    }
  }

  return bestTier;
}

/**
 * Score how many stagger checklist targets the build's weapons can hit.
 */
export function scoreStaggerRelevance(staggerMatrix: BreakpointMatrix): ScoreResult | null {
  if (!staggerMatrix || !staggerMatrix.weapons || staggerMatrix.weapons.length === 0) {
    return null;
  }

  const { checklist, weight_values } = loadChecklist();
  const staggerEntries = checklist.filter(e => e.type === "stagger");

  if (staggerEntries.length === 0) {
    return null;
  }

  let weightedHits = 0;
  let weightedTotal = 0;
  const breakdown: StaggerBreakdownEntry[] = [];

  for (const entry of staggerEntries) {
    const w = weight_values[entry.weight] ?? 1;
    weightedTotal += w;

    let met = false;
    let bestAchieved = "none";
    let bestAchievedRank = 0;

    const minRank = STAGGER_TIER_RANK[entry.min_tier!] ?? 0;

    for (const weapon of staggerMatrix.weapons) {
      const tier = bestStaggerTier(
        weapon.actions,
        entry.breed_id,
        entry.difficulty,
      );
      const rank = STAGGER_TIER_RANK[tier] ?? 0;
      if (rank > bestAchievedRank) {
        bestAchievedRank = rank;
        bestAchieved = tier;
      }
      if (rank >= minRank) {
        met = true;
      }
    }

    if (met) weightedHits += w;

    breakdown.push({
      label: entry.label,
      met,
      best_tier: bestAchieved,
      min_tier: entry.min_tier!,
      weight: entry.weight,
    });
  }

  const ratio = weightedTotal > 0 ? weightedHits / weightedTotal : 0;
  const score = scoreFromCutoffs(ratio, FIXED_FRACTION_CUTOFFS);

  const metCount = breakdown.filter(b => b.met).length;
  const explanations: string[] = [];
  explanations.push(`${metCount}/${staggerEntries.length} stagger targets met (weighted ${weightedHits}/${weightedTotal})`);

  const missedHigh = breakdown.filter(b => !b.met && b.weight === "high");
  if (missedHigh.length > 0) {
    explanations.push(`Missed high-priority: ${missedHigh.map(b => b.label).join(", ")}`);
  }

  return { score, breakdown: breakdown as unknown as BreakdownEntry[], explanations };
}

// -- Cleave scoring -----------------------------------------------------------

/**
 * Score how many cleave checklist targets the build's weapons can hit.
 */
export function scoreCleaveRelevance(cleaveMatrix: BreakpointMatrix): ScoreResult | null {
  if (!cleaveMatrix || !cleaveMatrix.weapons || cleaveMatrix.weapons.length === 0) {
    return null;
  }

  const { checklist, weight_values } = loadChecklist();
  const cleaveEntries = checklist.filter(e => e.type === "cleave");

  if (cleaveEntries.length === 0) {
    return null;
  }

  let weightedHits = 0;
  let weightedTotal = 0;
  const breakdown: CleaveBreakdownEntry[] = [];

  for (const entry of cleaveEntries) {
    const w = weight_values[entry.weight] ?? 1;
    weightedTotal += w;

    let met = false;
    let bestKilled = 0;

    for (const weapon of cleaveMatrix.weapons) {
      for (const action of weapon.actions) {
        if (!activationCounts(action.activation, CLEAVE_TARGET)) continue;
        if (
          entry.action_category &&
          !matchesActionCategory(action.type, entry.action_category)
        ) {
          continue;
        }

        const compResult = action.compositions?.[entry.composition!];
        if (!compResult) continue;

        if (compResult.targets_killed > bestKilled) {
          bestKilled = compResult.targets_killed;
        }
        if (compResult.targets_killed >= entry.min_killed!) {
          met = true;
        }
      }
    }

    if (met) weightedHits += w;

    breakdown.push({
      label: entry.label,
      met,
      best_killed: bestKilled,
      min_killed: entry.min_killed!,
      weight: entry.weight,
    });
  }

  const ratio = weightedTotal > 0 ? weightedHits / weightedTotal : 0;
  const score = scoreFromCutoffs(ratio, FIXED_FRACTION_CUTOFFS);

  const metCount = breakdown.filter(b => b.met).length;
  const explanations: string[] = [];
  explanations.push(`${metCount}/${cleaveEntries.length} cleave targets met (weighted ${weightedHits}/${weightedTotal})`);

  const missedHigh = breakdown.filter(b => !b.met && b.weight === "high");
  if (missedHigh.length > 0) {
    explanations.push(`Missed high-priority: ${missedHigh.map(b => b.label).join(", ")}`);
  }

  return { score, breakdown: breakdown as unknown as BreakdownEntry[], explanations };
}
