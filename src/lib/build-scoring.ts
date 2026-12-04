// Build quality scoring from synergy model output and calculator output.
// Metric -> 1-5 cutoffs come from data/scoring-calibration.json (see scoring-calibration.ts).

import {
  measureBreakpointRelevance,
  measureDifficultyScaling,
  scoreBreakpointRelevance,
  scoreDifficultyScaling,
} from "./breakpoint-checklist.js";
import type { BreakpointMatrix as ChecklistMatrix, ScoreResult } from "./breakpoint-checklist.js";
import { loadScoringCalibration, scoreFromCutoffs, type CalibratedDimension } from "./scoring-calibration.js";
import type { AnalyzeBuildResult, CoverageResult } from "./synergy-model.js";
import type { SynergyEdge } from "./synergy-rules.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type SelectionCategory = "talent" | "blessing" | "gadget" | "other";

interface ScoringBreakdown {
  [key: string]: unknown;
}

interface DimensionScore {
  score: number;
  breakdown: ScoringBreakdown;
  explanations: string[];
}

// Synergy output shape consumed by scoring functions —
// may come from analyzeBuild() or from a test helper with extra fields
export interface SynergyOutput {
  synergy_edges?: SynergyEdge[];
  coverage?: Partial<CoverageResult>;
  _resolvedIds?: string[];
  _talentSideIds?: string[];
  _entitiesWithCalcIds?: string[];
  _selectionLabelsById?: Record<string, string[]>;
}

interface BreakpointMatrix {
  weapons: unknown[];
  metadata?: { scenarios: string[] };
}

export interface CalcOutput {
  matrix: BreakpointMatrix;
}

interface SurvivabilityProfile {
  effective_hp: number;
  state_modifiers: Record<string, { effective_toughness: number }>;
  toughness_regen: {
    coherency: Record<string, number>;
    melee_kill_recovery: number;
  };
}

export interface SurvivabilityOutput {
  profile: SurvivabilityProfile;
  baseline: SurvivabilityProfile;
}

// ---------------------------------------------------------------------------
// classifySelection
// ---------------------------------------------------------------------------

/**
 * Classify a selection ID into a category for scoring purposes.
 */
export function classifySelection(id: string): SelectionCategory {
  if (
    id.includes(".talent.") ||
    id.includes(".ability.") ||
    id.includes(".talent_modifier.") ||
    id.includes(".stat_node.")
  ) {
    return "talent";
  }
  if (id.includes(".name_family.blessing.")) {
    return "blessing";
  }
  if (id.includes(".gadget_trait.")) {
    return "gadget";
  }
  return "other";
}

// ---------------------------------------------------------------------------
// scoreTalentCoherence
// ---------------------------------------------------------------------------

/**
 * Measure talent-to-talent synergy coherence.
 *
 *   1. Collect all talent-side IDs from _resolvedIds / _talentSideIds (or, failing both,
 *      from synergy_edges participants). These form the full talent population.
 *   2. Count edges where BOTH participants are talent-side (stat_alignment and
 *      trigger_target types both count).
 *   3. Metric: edges_per_talent = talent_edges / measurable talent count.
 *   4. Penalty: -0.5 per graph-isolated measurable talent (appears in zero synergy_edges).
 */
function measureTalentCoherence(synergyOutput: SynergyOutput) {
  const {
    synergy_edges = [],
    coverage = {},
    _resolvedIds,
    _talentSideIds,
    _entitiesWithCalcIds,
  } = synergyOutput;
  const concentration = coverage.concentration ?? 0;

  // --- Collect talent-side ID population ---
  let talentPopulation: Set<string>;
  if (_resolvedIds && _resolvedIds.length > 0) {
    talentPopulation = new Set(_resolvedIds.filter((id) => classifySelection(id) === "talent"));
  } else if (_talentSideIds && _talentSideIds.length > 0) {
    talentPopulation = new Set(_talentSideIds.filter((id) => classifySelection(id) === "talent"));
  } else {
    talentPopulation = new Set();
    for (const edge of synergy_edges) {
      for (const id of edge.selections ?? []) {
        if (classifySelection(id) === "talent") {
          talentPopulation.add(id);
        }
      }
    }
  }

  const talent_count = talentPopulation.size;
  const measurableTalentPopulation =
    _entitiesWithCalcIds !== undefined
      ? new Set(
          [...talentPopulation].filter((id) => new Set(_entitiesWithCalcIds).has(id))
        )
      : null;
  const measurable_talent_count = measurableTalentPopulation?.size ?? talent_count;

  // --- Count talent-talent edges ---
  const talentsInAnyEdge = new Set<string>();
  let talent_edges = 0;

  for (const edge of synergy_edges) {
    const { type, selections = [] } = edge;
    if (type !== "stat_alignment" && type !== "trigger_target") continue;

    const edgeTalentIds = selections.filter((id) => classifySelection(id) === "talent");

    for (const id of edgeTalentIds) {
      talentsInAnyEdge.add(id);
    }

    if (selections.length >= 2 && edgeTalentIds.length === selections.length) {
      talent_edges++;
    }
  }

  // --- Graph isolation ---
  let graph_isolated_count = 0;
  for (const id of measurableTalentPopulation ?? talentPopulation) {
    if (!talentsInAnyEdge.has(id)) {
      graph_isolated_count++;
    }
  }

  const edges_per_talent = measurable_talent_count > 0 ? talent_edges / measurable_talent_count : 0;
  const penalties = graph_isolated_count * -0.5;

  return {
    edges_per_talent,
    penalties,
    talent_count,
    measurable_talent_count,
    talent_edges,
    graph_isolated_count,
    concentration,
    hasMeasurableSubset: measurableTalentPopulation !== null,
  };
}

/**
 * Score talent coherence: the calibrated edges_per_talent bucket plus the isolation
 * penalty, clamped to [1, 5] and rounded.
 */
function scoreTalentCoherence(synergyOutput: SynergyOutput): DimensionScore {
  const m = measureTalentCoherence(synergyOutput);
  const base_score = scoreFromCutoffs(m.edges_per_talent, loadScoringCalibration().dimensions.talent_coherence.cutoffs);
  const raw = base_score + m.penalties;
  const score = Math.round(Math.min(5, Math.max(1, raw)));

  const explanations: string[] = [];
  if (m.graph_isolated_count > 0) {
    explanations.push(
      `${m.graph_isolated_count} measurable talent(s) participate in no synergy edges (-0.5 each)`
    );
  }
  if (m.hasMeasurableSubset && m.measurable_talent_count < m.talent_count) {
    explanations.push(
      `${m.talent_count - m.measurable_talent_count} talent(s) without calc data excluded from isolation penalty`
    );
  }

  return {
    score,
    breakdown: {
      talent_edges: m.talent_edges,
      talent_count: m.talent_count,
      measurable_talent_count: m.measurable_talent_count,
      edges_per_talent: Math.round(m.edges_per_talent * 1000) / 1000,
      graph_isolated_count: m.graph_isolated_count,
      concentration: m.concentration,
      penalties: m.penalties,
    },
    explanations,
  };
}

// ---------------------------------------------------------------------------
// scoreBlessingSynergy
// ---------------------------------------------------------------------------

/**
 * Measure blessing-to-talent and blessing-to-blessing synergy: edges per blessing, and a
 * -1 penalty per blessing in no synergy edge. Null when the build has no blessings.
 */
function measureBlessingSynergy(synergyOutput: SynergyOutput) {
  const { synergy_edges = [], _resolvedIds } = synergyOutput;

  // --- Collect blessing population ---
  let blessingPopulation: Set<string>;
  if (_resolvedIds && _resolvedIds.length > 0) {
    blessingPopulation = new Set(_resolvedIds.filter((id) => classifySelection(id) === "blessing"));
  } else {
    blessingPopulation = new Set();
    for (const edge of synergy_edges) {
      for (const id of edge.selections ?? []) {
        if (classifySelection(id) === "blessing") {
          blessingPopulation.add(id);
        }
      }
    }
  }

  const blessing_count = blessingPopulation.size;
  if (blessing_count === 0) {
    return null;
  }

  // --- Count edges involving blessings ---
  const blessingsInAnyEdge = new Set<string>();
  let blessing_edges = 0;
  let blessing_blessing_edges = 0;

  for (const edge of synergy_edges) {
    const { type, selections = [] } = edge;
    if (type !== "stat_alignment" && type !== "trigger_target") continue;

    const edgeBlessingIds = selections.filter((id) => classifySelection(id) === "blessing");
    if (edgeBlessingIds.length === 0) continue;

    for (const id of edgeBlessingIds) {
      blessingsInAnyEdge.add(id);
    }

    blessing_edges++;

    if (selections.length >= 2 && edgeBlessingIds.length === selections.length) {
      blessing_blessing_edges++;
    }
  }

  // --- Graph isolation ---
  let orphaned_blessings = 0;
  for (const id of blessingPopulation) {
    if (!blessingsInAnyEdge.has(id)) {
      orphaned_blessings++;
    }
  }

  const edges_per_blessing = blessing_edges / blessing_count;
  const penalty = orphaned_blessings * -1;
  return {
    edges_per_blessing,
    penalty,
    blessing_edges,
    blessing_count,
    blessing_blessing_edges,
    orphaned_blessings,
    blessingsInAnyEdge,
  };
}

/**
 * Score blessing synergy: the calibrated edges_per_blessing bucket plus the orphan
 * penalty, clamped to [1, 5] and rounded. A build without blessings scores 1.
 */
function scoreBlessingSynergy(synergyOutput: SynergyOutput): DimensionScore {
  const { _selectionLabelsById } = synergyOutput;
  const m = measureBlessingSynergy(synergyOutput);
  if (m == null) {
    return {
      score: 1,
      breakdown: {
        blessing_edges: 0,
        blessing_count: 0,
        edges_per_blessing: 0,
        blessing_blessing_edges: 0,
        orphaned_blessings: 0,
      },
      explanations: [],
    };
  }
  const { blessing_edges, blessing_count, edges_per_blessing, blessing_blessing_edges, orphaned_blessings } = m;

  const base_score = scoreFromCutoffs(edges_per_blessing, loadScoringCalibration().dimensions.blessing_synergy.cutoffs);
  const raw = base_score + m.penalty;
  const score = Math.round(Math.min(5, Math.max(1, raw)));

  // --- Explanations ---
  const explanations: string[] = [];
  const connectedBlessings = [...m.blessingsInAnyEdge];
  if (connectedBlessings.length > 0) {
    const names = [
      ...new Set(
        connectedBlessings.flatMap((id) => {
          const labels = _selectionLabelsById?.[id] ?? [];
          const deduped = [...new Set(labels.map((label) => label.trim()).filter((label) => label.length > 0))];
          return deduped.length > 0 ? deduped : [id.split(".").at(-1) ?? id];
        }),
      ),
    ].join(", ");
    explanations.push(`Blessings with synergy edges: ${names}`);
  }
  if (blessing_blessing_edges > 0) {
    explanations.push(`${blessing_blessing_edges} blessing-blessing edge(s)`);
  }
  if (orphaned_blessings > 0) {
    explanations.push(`${orphaned_blessings} blessing(s) participate in no synergy edges (-1 each)`);
  }

  return {
    score,
    breakdown: {
      blessing_edges,
      blessing_count,
      edges_per_blessing: Math.round(edges_per_blessing * 1000) / 1000,
      blessing_blessing_edges,
      orphaned_blessings,
    },
    explanations,
  };
}

// ---------------------------------------------------------------------------
// scoreRoleCoverage
// ---------------------------------------------------------------------------

/**
 * Score how well the build covers key role-level stat families: the calibrated bucket
 * of active families, -1 per coverage gap, -1 for severe slot imbalance.
 */
function scoreRoleCoverage(synergyOutput: SynergyOutput): DimensionScore {
  const { coverage = {} } = synergyOutput;
  const family_profile = coverage.family_profile ?? {};
  const coverage_gaps = coverage.coverage_gaps ?? [];
  const slot_balance = coverage.slot_balance ?? {};

  const active_families = Object.keys(family_profile).length;
  const base_score = scoreFromCutoffs(active_families, loadScoringCalibration().dimensions.role_coverage.cutoffs);

  // Gap penalty
  const gap_penalty = coverage_gaps.length * -1;

  // Slot balance ratio (both-zero = no coverage data, not "perfect balance")
  const melee = (slot_balance as Partial<CoverageResult["slot_balance"]>).melee?.strength ?? 0;
  const ranged = (slot_balance as Partial<CoverageResult["slot_balance"]>).ranged?.strength ?? 0;
  let slot_balance_ratio: number;
  if (melee === 0 && ranged === 0) {
    slot_balance_ratio = 0.5; // no data -> neutral rather than perfect
  } else {
    slot_balance_ratio = Math.min(melee, ranged) / Math.max(melee, ranged);
  }
  const imbalance_penalty = slot_balance_ratio < 0.3 ? -1 : 0;

  const raw = base_score + gap_penalty + imbalance_penalty;
  const score = Math.round(Math.min(5, Math.max(1, raw)));

  const explanations: string[] = [];
  if (coverage_gaps.length > 0) {
    explanations.push(`Coverage gaps: ${coverage_gaps.join(", ")} (-1 each)`);
  }
  if (imbalance_penalty < 0) {
    explanations.push(`Severe slot imbalance (ratio ${slot_balance_ratio.toFixed(2)}) -1`);
  }

  return {
    score,
    breakdown: {
      active_families,
      total_families: 11,
      coverage_gaps,
      slot_balance_ratio,
    },
    explanations,
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Compute all scoring dimensions from a synergy model output object.
 */
export function scoreFromSynergy(synergyOutput: SynergyOutput): {
  talent_coherence: DimensionScore;
  blessing_synergy: DimensionScore;
  role_coverage: DimensionScore;
} {
  return {
    talent_coherence: scoreTalentCoherence(synergyOutput),
    blessing_synergy: scoreBlessingSynergy(synergyOutput),
    role_coverage: scoreRoleCoverage(synergyOutput),
  };
}

/**
 * Compute scoring dimensions from calculator output (breakpoint matrix).
 */
export function scoreFromCalculator(calcOutput: CalcOutput): {
  breakpoint_relevance: ScoreResult | null;
  difficulty_scaling: ScoreResult | null;
} {
  return {
    breakpoint_relevance: scoreBreakpointRelevance(calcOutput.matrix as any),
    difficulty_scaling: scoreDifficultyScaling(calcOutput.matrix as any),
  };
}

/**
 * The unbucketed metric each calibrated dimension scores, before penalties; null when
 * the input that dimension needs is missing. The calibration script places the cutoffs
 * on these values.
 */
export function calibrationMetrics(
  synergyOutput: SynergyOutput | null,
  calcOutput: CalcOutput | null,
  survivabilityOutput: SurvivabilityOutput | null,
): Record<CalibratedDimension, number | null> {
  // Same matrix the calculator scorers read; build-scoring only types its outer shape.
  const matrix = calcOutput ? (calcOutput.matrix as unknown as ChecklistMatrix) : null;
  return {
    talent_coherence: synergyOutput ? measureTalentCoherence(synergyOutput).edges_per_talent : null,
    blessing_synergy: synergyOutput ? measureBlessingSynergy(synergyOutput)?.edges_per_blessing ?? 0 : null,
    role_coverage: synergyOutput ? Object.keys(synergyOutput.coverage?.family_profile ?? {}).length : null,
    breakpoint_relevance: matrix ? measureBreakpointRelevance(matrix)?.ratio ?? null : null,
    difficulty_scaling: matrix ? measureDifficultyScaling(matrix)?.hold_ratio ?? null : null,
    survivability: survivabilityOutput ? measureSurvivability(survivabilityOutput)?.scoreIndex ?? null : null,
  };
}

function safeRatio(value: number, baseline: number): number | null {
  if (!Number.isFinite(value) || !Number.isFinite(baseline) || baseline <= 0) {
    return null;
  }
  return value / baseline;
}

function cappedRatio(value: number | null): number {
  if (value == null || !Number.isFinite(value)) {
    return 1;
  }
  return Math.min(Math.max(value, 0), 3);
}

function average(values: number[]): number {
  if (values.length === 0) {
    return 1;
  }
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/**
 * Class-relative survivability index: 0.5 x effective-HP ratio + 0.25 x movement-toughness
 * ratio + 0.25 x recovery ratio, each capped at 3. Null without a usable HP baseline.
 */
function measureSurvivability(survivabilityOutput: SurvivabilityOutput) {
  const { profile, baseline } = survivabilityOutput;

  const effectiveHpRatio = safeRatio(profile.effective_hp, baseline.effective_hp);
  const dodgeRatio = safeRatio(
    profile.state_modifiers.dodging?.effective_toughness ?? 0,
    baseline.state_modifiers.dodging?.effective_toughness ?? 0,
  );
  const slideRatio = safeRatio(
    profile.state_modifiers.sliding?.effective_toughness ?? 0,
    baseline.state_modifiers.sliding?.effective_toughness ?? 0,
  );
  const movementRatios = [dodgeRatio, slideRatio].filter((value): value is number => value != null);
  const stateToughnessRatio = average(movementRatios);
  const coherencyRatio = safeRatio(
    profile.toughness_regen.coherency.one_ally ?? 0,
    baseline.toughness_regen.coherency.one_ally ?? 0,
  );
  const meleeRecoveryRatio = safeRatio(
    profile.toughness_regen.melee_kill_recovery,
    baseline.toughness_regen.melee_kill_recovery,
  );
  const recoveryRatio = Math.max(
    coherencyRatio ?? 0,
    meleeRecoveryRatio ?? 0,
  );

  if (effectiveHpRatio == null) {
    return null;
  }

  const scoreIndex =
    0.5 * cappedRatio(effectiveHpRatio)
    + 0.25 * cappedRatio(stateToughnessRatio)
    + 0.25 * cappedRatio(recoveryRatio);

  return { scoreIndex, effectiveHpRatio, stateToughnessRatio, recoveryRatio, coherencyRatio, meleeRecoveryRatio };
}

export function scoreFromSurvivability(
  survivabilityOutput: SurvivabilityOutput,
): DimensionScore | null {
  const { profile, baseline } = survivabilityOutput;
  const m = measureSurvivability(survivabilityOutput);
  if (m == null) {
    return null;
  }
  const { scoreIndex, effectiveHpRatio, stateToughnessRatio, recoveryRatio, coherencyRatio, meleeRecoveryRatio } = m;
  const score = scoreFromCutoffs(scoreIndex, loadScoringCalibration().dimensions.survivability.cutoffs);

  const explanations = [
    `Effective HP x${effectiveHpRatio.toFixed(2)} vs class baseline`,
    `Movement toughness x${stateToughnessRatio.toFixed(2)} from dodge/slide states`,
    `Recovery x${recoveryRatio.toFixed(2)} from coherency or melee-kill sustain`,
  ];

  return {
    score,
    breakdown: {
      score_index: Math.round(scoreIndex * 1000) / 1000,
      effective_hp_ratio: Math.round(effectiveHpRatio * 1000) / 1000,
      state_toughness_ratio: Math.round(stateToughnessRatio * 1000) / 1000,
      recovery_ratio: Math.round(recoveryRatio * 1000) / 1000,
      effective_hp: profile.effective_hp,
      baseline_effective_hp: baseline.effective_hp,
      coherency_one_ally_ratio:
        coherencyRatio != null ? Math.round(coherencyRatio * 1000) / 1000 : null,
      melee_kill_recovery_ratio:
        meleeRecoveryRatio != null ? Math.round(meleeRecoveryRatio * 1000) / 1000 : null,
    },
    explanations,
  };
}
