// Score cutoffs calibrated on the Games Lantern meta corpus (data/builds/*.json; the
// BetterBots builds in data/builds/bot/ are not part of it). `npm run scoring:calibrate`
// (src/cli/calibrate-scoring.ts) measures each calibrated dimension's metric over the
// corpus, places the 1-5 cutoffs at stated quantile targets, then places the letter-grade
// cutoffs on the resulting composite distribution, and writes data/scoring-calibration.json.
// Scores therefore read "relative to current meta builds": a 3 is a middle-quintile meta
// build on that dimension, not an absolute verdict.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BUILDS_ROOT, DATA_ROOT } from "./paths.js";
import { loadSourceSnapshotManifest } from "./load.js";

export const SCORING_CALIBRATION_PATH = join(DATA_ROOT, "scoring-calibration.json");

export const CALIBRATED_DIMENSIONS = [
  "talent_coherence",
  "blessing_synergy",
  "role_coverage",
  "breakpoint_relevance",
  "difficulty_scaling",
  "survivability",
] as const;
export type CalibratedDimension = (typeof CALIBRATED_DIMENSIONS)[number];

/** Grades from lowest to highest, the order cutoffs and shares are listed in. */
export const GRADES_ASCENDING = ["D", "C", "B", "A", "S"] as const;
export type Grade = (typeof GRADES_ASCENDING)[number];
export type GradeCutoffs = Record<Exclude<Grade, "D">, number>;

/** Shares of the corpus for scores 1..5 (index 0 is score 1). */
export type ScoreShares = [number, number, number, number, number];
/** Lower bounds of scores 2..5, ascending: a metric value v scores 1 + #{cutoffs <= v}. */
export type ScoreCutoffs = [number, number, number, number];

export interface DimensionCalibration {
  metric: string;
  description: string;
  target_shares: ScoreShares;
  cutoffs: ScoreCutoffs;
  /** Corpus shares per metric bucket, before the dimension's penalties. */
  realised_metric_shares: ScoreShares;
  /** Corpus shares of the final dimension score, penalties included. */
  realised_score_shares: ScoreShares;
}

export interface GradeScale {
  target_shares: Record<Grade, number>;
  /** Minimum composite for each grade; below C is D. */
  cutoffs: GradeCutoffs;
  realised_shares: Record<Grade, number>;
}

export interface UnderinvestedCalibration {
  /** A family with at most this many selections can be underinvested. */
  max_count: number;
  /** ...but only when at most this share of meta builds using the family sit at max_count or below. */
  max_meta_share: number;
  /** Per family: share of corpus builds using the family whose count is <= max_count. */
  meta_share_at_max_count: Record<string, number>;
}

export interface CorpusBuildValues {
  metrics: Record<CalibratedDimension, number | null>;
  composite_8: number | null;
  composite_7: number;
}

export interface ScoringCalibration {
  schema_version: 1;
  generated_by: string;
  corpus: {
    directory: string;
    size: number;
    source_snapshot_id: string;
    fingerprint: string;
    builds: string[];
  };
  dimensions: Record<CalibratedDimension, DimensionCalibration>;
  grades: {
    eight_dimensions: GradeScale;
    seven_dimensions: GradeScale;
  };
  underinvested_families: UnderinvestedCalibration;
  /** Cutoffs deliberately left fixed, with the reason. */
  fixed: Record<string, string>;
  /** Share of corpus builds each judging rule fires on. */
  rule_firing_rates: Record<string, number>;
  /** Per corpus build: the measured metrics and composites the cutoffs were derived from. */
  corpus_values: Record<string, CorpusBuildValues>;
}

let cached: ScoringCalibration | null = null;
let override: ScoringCalibration | null = null;

/** The committed calibration, or the one installed by setScoringCalibration. */
export function loadScoringCalibration(): ScoringCalibration {
  if (override) return override;
  if (cached) return cached;
  if (!existsSync(SCORING_CALIBRATION_PATH)) {
    throw new Error(`${SCORING_CALIBRATION_PATH} is missing; run npm run build && npm run scoring:calibrate`);
  }
  cached = JSON.parse(readFileSync(SCORING_CALIBRATION_PATH, "utf8")) as ScoringCalibration;
  return cached;
}

/** Score with `calibration` instead of the committed file until reset with null (calibration script, tests). */
export function setScoringCalibration(calibration: ScoringCalibration | null): void {
  override = calibration;
}

export function scoreFromCutoffs(value: number, cutoffs: readonly number[]): number {
  let score = 1;
  for (const cutoff of cutoffs) {
    if (value >= cutoff) score++;
  }
  return score;
}

export function letterGrade(composite: number, cutoffs: GradeCutoffs): Grade {
  if (composite >= cutoffs.S) return "S";
  if (composite >= cutoffs.A) return "A";
  if (composite >= cutoffs.B) return "B";
  if (composite >= cutoffs.C) return "C";
  return "D";
}

const TIE_EPSILON = 1e-9;

/** Shortest decimal in (lower, upper], else their midpoint. */
function boundaryBetween(lower: number, upper: number): number {
  const mid = (lower + upper) / 2;
  for (let digits = 0; digits <= 6; digits++) {
    const scale = 10 ** digits;
    const rounded = Math.round(mid * scale) / scale;
    if (rounded > lower && rounded <= upper) return rounded;
  }
  return mid;
}

interface Deviation {
  l1: number;
  l2: number;
}

function lessThan(a: Deviation, b: Deviation): boolean {
  if (a.l1 < b.l1 - TIE_EPSILON) return true;
  if (a.l1 > b.l1 + TIE_EPSILON) return false;
  return a.l2 < b.l2 - TIE_EPSILON;
}

/**
 * Cutoffs that split `values` into `targetShares.length` ascending buckets as close to the
 * target shares as the data allows. Cutoffs sit on distinct observed values, so tied
 * values never straddle a cutoff; they are chosen jointly to minimise the summed absolute
 * gap between realised and target shares (then the summed squared gap; remaining ties
 * keep the lower cutoff). Discrete metrics therefore get the nearest achievable shares, reported as
 * `realised`, rather than empty buckets. Integer metrics keep the observed value as the
 * cutoff; other metrics use the shortest decimal above the next lower observed value.
 */
export function deriveCutoffs(
  values: readonly number[],
  targetShares: readonly number[],
): { cutoffs: number[]; realised: number[] } {
  if (values.length === 0) throw new Error("deriveCutoffs needs at least one value");
  const n = values.length;
  const buckets = targetShares.length;
  const distinct = [...new Set(values)].sort((a, b) => a - b);
  const m = distinct.length;
  const below = distinct.map((d) => values.filter((v) => v < d).length);
  const integer = values.every((v) => Number.isInteger(v));
  // With fewer distinct values than cutoffs, some cutoffs must share a value.
  const strict = m >= buckets - 1;
  const cost = (count: number, target: number): Deviation => {
    const gap = count / n - target;
    return { l1: Math.abs(gap), l2: gap * gap };
  };
  const add = (a: Deviation, b: Deviation): Deviation => ({ l1: a.l1 + b.l1, l2: a.l2 + b.l2 });

  // best[k][i]: buckets 0..k placed, with cutoff k (lower bound of bucket k + 1) at distinct[i].
  const best: Array<Array<Deviation | null>> = [];
  const from: number[][] = [];
  for (let k = 0; k < buckets - 1; k++) {
    best.push(new Array<Deviation | null>(m).fill(null));
    from.push(new Array<number>(m).fill(-1));
    for (let i = 0; i < m; i++) {
      if (k === 0) {
        best[0][i] = cost(below[i], targetShares[0]);
        continue;
      }
      for (let j = 0; j < (strict ? i : i + 1); j++) {
        const prev = best[k - 1][j];
        if (prev == null) continue;
        const candidate = add(prev, cost(below[i] - below[j], targetShares[k]));
        if (best[k][i] == null || lessThan(candidate, best[k][i]!)) {
          best[k][i] = candidate;
          from[k][i] = j;
        }
      }
    }
  }
  let end = -1;
  let endCost: Deviation | null = null;
  for (let i = 0; i < m; i++) {
    const placed = best[buckets - 2][i];
    if (placed == null) continue;
    const total = add(placed, cost(n - below[i], targetShares[buckets - 1]));
    if (endCost == null || lessThan(total, endCost)) {
      endCost = total;
      end = i;
    }
  }
  const indices: number[] = [];
  for (let k = buckets - 2, i = end; k >= 0; i = from[k][i], k--) indices.unshift(i);

  const cutoffs = indices.map((i) => (integer || i === 0 ? distinct[i] : boundaryBetween(distinct[i - 1], distinct[i])));
  const counts = new Array<number>(buckets).fill(0);
  for (const v of values) counts[scoreFromCutoffs(v, cutoffs) - 1]++;
  return { cutoffs, realised: counts.map((c) => roundShare(c / n)) };
}

export function roundShare(share: number): number {
  return Math.round(share * 10000) / 10000;
}

/** Calibration corpus: the top-level build files, sorted, with a content fingerprint. */
export function calibrationCorpus(dir: string = BUILDS_ROOT): { builds: string[]; files: string[]; fingerprint: string } {
  const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file);
    hash.update("\0");
    hash.update(readFileSync(join(dir, file)));
    hash.update("\0");
  }
  return {
    builds: files.map((f) => f.slice(0, -".json".length)),
    files: files.map((f) => join(dir, f)),
    fingerprint: `sha256:${hash.digest("hex")}`,
  };
}

/** Id of the pinned source snapshot (data/ground-truth/source-snapshots/manifest.json). */
export function pinnedSourceSnapshotId(): string {
  const manifest = loadSourceSnapshotManifest();
  if (manifest == null || typeof manifest !== "object" || !("id" in manifest)) {
    throw new Error("Source snapshot manifest has no id");
  }
  return String(manifest.id);
}
