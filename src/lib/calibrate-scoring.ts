// Computes data/scoring-calibration.json from the Games Lantern meta corpus. Run through
// `npm run scoring:calibrate` (src/cli/calibrate-scoring.ts); the targets, metric choices
// and fixed cutoffs below are the stated calibration policy.

import { readFileSync } from "node:fs";
import { calibrationMetrics, type CalcOutput, type SurvivabilityOutput } from "./build-scoring.js";
import { underinvestedFamilies } from "./build-recommendations.js";
import { generateScorecard, type Scorecard } from "./score-build.js";
import type { AnalyzeBuildResult } from "./synergy-model.js";
import { analyzeScorecardInputs, loadScorecardDeps } from "./scorecard-deps.js";
import {
  CALIBRATED_DIMENSIONS,
  GRADES_ASCENDING,
  calibrationCorpus,
  deriveCutoffs,
  pinnedSourceSnapshotId,
  roundShare,
  setScoringCalibration,
  type CalibratedDimension,
  type CorpusBuildValues,
  type DimensionCalibration,
  type Grade,
  type GradeScale,
  type ScoreCutoffs,
  type ScoreShares,
  type ScoringCalibration,
  type UnderinvestedCalibration,
} from "./scoring-calibration.js";

/** Every calibrated dimension targets quintiles: 1-5 each cover a fifth of the meta corpus. */
const QUINTILES: ScoreShares = [0.2, 0.2, 0.2, 0.2, 0.2];

/**
 * Letter-grade targets over the meta corpus composite: S top 10%, A next 30%, B next 35%,
 * C next 20%, D bottom 5%. Meta builds are the reference, so most land in A or B and
 * a D means "worse than nearly every current meta build".
 */
const GRADE_TARGETS: Record<Grade, number> = { D: 0.05, C: 0.2, B: 0.35, A: 0.3, S: 0.1 };

const DIMENSION_METRICS: Record<CalibratedDimension, { metric: string; description: string }> = {
  talent_coherence: {
    metric: "edges_per_talent",
    description: "Talent-talent synergy edges per measurable talent; -0.5 per graph-isolated talent is applied after bucketing.",
  },
  blessing_synergy: {
    metric: "edges_per_blessing",
    description: "Synergy edges involving a blessing, per blessing; -1 per blessing in no edge is applied after bucketing.",
  },
  role_coverage: {
    metric: "active_families",
    description: "Stat families (of 11) the build touches; -1 per coverage gap and -1 for slot ratio < 0.3 are applied after bucketing.",
  },
  breakpoint_relevance: {
    metric: "weighted_breakpoint_share",
    description: "Weighted share of the curated damage checklist met (high 3, medium 2, low 1).",
  },
  difficulty_scaling: {
    metric: "hold_ratio",
    description: "(high-priority breakpoints met at Damnation + met at Havoc 40) / (2 x high-priority entries).",
  },
  survivability: {
    metric: "survivability_index",
    description: "0.5 x effective-HP ratio + 0.25 x movement-toughness ratio + 0.25 x recovery ratio vs the class baseline, each capped at 3.",
  },
};

const FIXED: Record<string, string> = {
  perk_optimality:
    "Average source tier 4/3/2/1 -> 5/4/3/2. Tiers are discrete source ranks and meta builds roll T4 perks almost without exception, so quantiles would be degenerate.",
  curio_efficiency:
    "Curated optimal/good/avoid ratings plus source tiers (all optimal and avg tier >= 3.5 -> 5; >= 80% desirable and >= 3 -> 4; >= 50% and >= 2.5 -> 3; any avoid -> 1). Discrete curated facts; meta builds take only the top two scores.",
  stagger_and_cleave_checklists:
    "Weighted fraction 0.85/0.65/0.45/0.25. Not composite dimensions, and 3 stagger / 2 cleave entries give too few distinct fractions for quantiles.",
  dimension_penalties:
    "-0.5 per isolated talent, -1 per orphaned blessing, -1 per coverage gap, -1 for slot ratio < 0.3: rule outputs, not cutoffs. Each fires on under half the corpus (see rule_firing_rates), so they are kept.",
  survivability_index_weights:
    "0.5/0.25/0.25 weights and the ratio cap of 3 define the metric, not its cutoffs; quantiles cannot set them. Unvalidated modelling choice.",
  dimension_weights:
    "All dimensions count equally in the composite. Unvalidated modelling choice; nothing in the corpus says how to weight them.",
};

/** Families a build touches once are underinvested only where that is bottom-quintile among meta builds. */
const UNDERINVESTED_RULE = { max_count: 1, max_meta_share: 0.2 };

interface CorpusEntry {
  id: string;
  build: Record<string, unknown>;
  synergy: AnalyzeBuildResult;
  calc: CalcOutput;
  survivability: SurvivabilityOutput;
  metrics: Record<CalibratedDimension, number>;
}

function sharesOf(scores: number[], buckets: number): number[] {
  const counts = new Array<number>(buckets).fill(0);
  for (const s of scores) counts[s - 1]++;
  return counts.map((c) => roundShare(c / scores.length));
}

function gradeScale(composites: number[]): GradeScale {
  const targets = GRADES_ASCENDING.map((g) => GRADE_TARGETS[g]);
  const { cutoffs, realised } = deriveCutoffs(composites, targets);
  const [C, B, A, S] = cutoffs;
  return {
    target_shares: { ...GRADE_TARGETS },
    cutoffs: { S, A, B, C },
    realised_shares: Object.fromEntries(GRADES_ASCENDING.map((g, i) => [g, realised[i]])) as Record<Grade, number>,
  };
}

function loadCorpus(): { entries: CorpusEntry[]; builds: string[]; fingerprint: string } {
  const corpus = calibrationCorpus();
  const deps = loadScorecardDeps();
  const entries = corpus.files.map((file, i) => {
    const id = corpus.builds[i];
    const build = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const inputs = analyzeScorecardInputs(build, deps);
    if (!inputs.synergyOutput || !inputs.calcOutput || !inputs.survivabilityOutput) {
      throw new Error(`Cannot calibrate: ${id} has no full scorecard input (${JSON.stringify(inputs.errors)})`);
    }
    // analyzeScorecardInputs returns the analyzeBuild / computeBreakpoints / computeSurvivability
    // outputs untyped; these are the shapes those functions produce.
    const synergy = inputs.synergyOutput as unknown as AnalyzeBuildResult;
    const calc = inputs.calcOutput as unknown as CalcOutput;
    const survivability = inputs.survivabilityOutput as unknown as SurvivabilityOutput;
    const raw = calibrationMetrics(synergy, calc, survivability);
    const missing = CALIBRATED_DIMENSIONS.filter((d) => raw[d] == null);
    if (missing.length > 0) throw new Error(`Cannot calibrate: ${id} has no metric for ${missing.join(", ")}`);
    return { id, build, synergy, calc, survivability, metrics: raw as Record<CalibratedDimension, number> };
  });
  return { entries, builds: corpus.builds, fingerprint: corpus.fingerprint };
}

function underinvestedCalibration(entries: CorpusEntry[]): UnderinvestedCalibration {
  const users = new Map<string, number>();
  const low = new Map<string, number>();
  for (const { synergy } of entries) {
    for (const [family, data] of Object.entries(synergy.coverage?.family_profile ?? {})) {
      users.set(family, (users.get(family) ?? 0) + 1);
      if (data.count <= UNDERINVESTED_RULE.max_count) low.set(family, (low.get(family) ?? 0) + 1);
    }
  }
  const shares = Object.fromEntries(
    [...users.keys()].sort().map((family) => [family, roundShare((low.get(family) ?? 0) / users.get(family)!)]),
  );
  return { ...UNDERINVESTED_RULE, meta_share_at_max_count: shares };
}

function ruleFiringRates(entries: CorpusEntry[], cards: Scorecard[], underinvested: UnderinvestedCalibration): Record<string, number> {
  const slotRatio = ({ coverage }: AnalyzeBuildResult) => {
    const melee = coverage.slot_balance.melee.strength;
    const ranged = coverage.slot_balance.ranged.strength;
    return melee === 0 && ranged === 0 ? 0.5 : Math.min(melee, ranged) / Math.max(melee, ranged);
  };
  const synergyRules: Record<string, (s: AnalyzeBuildResult) => boolean> = {
    "coverage_gap.survivability": (s) => s.coverage.coverage_gaps.includes("survivability"),
    "coverage_gap.crit_chance_source": (s) => s.coverage.coverage_gaps.includes("crit_chance_source"),
    "coverage_gap.warp_charge_producer": (s) => s.coverage.coverage_gaps.includes("warp_charge_producer"),
    "anti_synergy.slot_imbalance": (s) => s.anti_synergies.some((a) => a.type === "slot_imbalance"),
    "slot_ratio_below_0.3 (role_coverage penalty, analyze-gaps slot_imbalance)": (s) => slotRatio(s) < 0.3,
    "role_coverage.gap_penalty": (s) => s.coverage.coverage_gaps.length > 0,
    "underinvested_families.count_le_1 (retired)": (s) => Object.values(s.coverage.family_profile).some((f) => f.count <= 1),
    "underinvested_families.calibrated": (s) => underinvestedFamilies(s.coverage.family_profile, underinvested).length > 0,
    "orphans.any": (s) => s.orphans.length > 0,
    "orphans.unresolvable_condition": (s) => s.orphans.some((o) => o.reason === "unresolvable_condition"),
    "orphans.resource_consumer_without_producer": (s) => s.orphans.some((o) => o.reason === "resource_consumer_without_producer"),
    "talent_coherence.concentration_bonus (retired)": (s) => s.coverage.concentration > 0.06,
  };
  const cardRules: Record<string, (c: Scorecard) => boolean> = {
    "talent_coherence.isolation_penalty": (c) => Number(c.qualitative.talent_coherence?.breakdown.graph_isolated_count) > 0,
    "blessing_synergy.orphan_penalty": (c) => Number(c.qualitative.blessing_synergy?.breakdown.orphaned_blessings) > 0,
    "blessing_synergy.blessing_blessing_bonus (retired)": (c) =>
      Number(c.qualitative.blessing_synergy?.breakdown.blessing_blessing_edges) > 0,
  };
  const n = entries.length;
  const rates: Array<[string, number]> = [
    ...Object.entries(synergyRules).map(([name, fires]): [string, number] => [name, roundShare(entries.filter((e) => fires(e.synergy)).length / n)]),
    ...Object.entries(cardRules).map(([name, fires]): [string, number] => [name, roundShare(cards.filter(fires).length / n)]),
  ];
  return Object.fromEntries(rates.sort(([a], [b]) => a.localeCompare(b)));
}

/** Calibration of the current corpus and scoring code. Leaves the committed calibration in effect afterwards. */
export function computeScoringCalibration(): ScoringCalibration {
  const { entries, builds, fingerprint } = loadCorpus();

  const dimensions = {} as Record<CalibratedDimension, DimensionCalibration>;
  for (const d of CALIBRATED_DIMENSIONS) {
    const { cutoffs, realised } = deriveCutoffs(entries.map((e) => e.metrics[d]), QUINTILES);
    dimensions[d] = {
      ...DIMENSION_METRICS[d],
      target_shares: [...QUINTILES],
      cutoffs: cutoffs as ScoreCutoffs,
      realised_metric_shares: realised as ScoreShares,
      realised_score_shares: [0, 0, 0, 0, 0],
    };
  }
  const underinvested = underinvestedCalibration(entries);

  // Score the corpus with the new dimension cutoffs. Letter grades are not read in this
  // pass, so the grade scale is a placeholder until the composites below set it.
  const placeholderScale: GradeScale = {
    target_shares: { ...GRADE_TARGETS },
    cutoffs: { S: 0, A: 0, B: 0, C: 0 },
    realised_shares: { ...GRADE_TARGETS },
  };
  const calibration: ScoringCalibration = {
    schema_version: 1,
    generated_by: "npm run scoring:calibrate (src/cli/calibrate-scoring.ts)",
    corpus: { directory: "data/builds", size: entries.length, source_snapshot_id: pinnedSourceSnapshotId(), fingerprint, builds },
    dimensions,
    grades: { eight_dimensions: placeholderScale, seven_dimensions: placeholderScale },
    underinvested_families: underinvested,
    fixed: FIXED,
    rule_firing_rates: {},
    corpus_values: {},
  };

  setScoringCalibration(calibration);
  try {
    const scores = Object.fromEntries(CALIBRATED_DIMENSIONS.map((d) => [d, [] as number[]])) as Record<CalibratedDimension, number[]>;
    const cards: Scorecard[] = [];
    const composites8: number[] = [];
    const composites7: number[] = [];
    for (const e of entries) {
      // generateScorecard takes its inputs as plain records.
      const synergy = e.synergy as unknown as Record<string, unknown>;
      const survivability = e.survivability as unknown as Record<string, unknown>;
      const card8 = generateScorecard(e.build, synergy, e.calc, survivability);
      const card7 = generateScorecard(e.build, synergy, e.calc, null);
      for (const d of CALIBRATED_DIMENSIONS) scores[d].push(card8.qualitative[d]!.score);
      cards.push(card8);
      composites8.push(card8.composite_score);
      composites7.push(card7.composite_score);
      calibration.corpus_values[e.id] = {
        metrics: e.metrics,
        composite_8: card8.composite_score,
        composite_7: card7.composite_score,
      } satisfies CorpusBuildValues;
    }
    for (const d of CALIBRATED_DIMENSIONS) {
      dimensions[d].realised_score_shares = sharesOf(scores[d], 5) as ScoreShares;
    }
    calibration.grades = { eight_dimensions: gradeScale(composites8), seven_dimensions: gradeScale(composites7) };
    calibration.rule_firing_rates = ruleFiringRates(entries, cards, underinvested);
  } finally {
    setScoringCalibration(null);
  }
  return calibration;
}

export function serializeScoringCalibration(calibration: ScoringCalibration): string {
  return JSON.stringify(calibration, null, 2) + "\n";
}
