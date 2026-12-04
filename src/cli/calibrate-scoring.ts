/**
 * Calibrate the 1-5 dimension cutoffs and the letter-grade cutoffs on the Games Lantern
 * meta corpus (data/builds/*.json) and write data/scoring-calibration.json. Policy
 * (targets, metrics, cutoffs left fixed) lives in src/lib/calibrate-scoring.ts.
 * Deterministic: the same corpus, generated data and scoring code give the same file.
 *
 * Usage: npm run build && npm run scoring:calibrate [-- --check]
 *   --check  exit non-zero when the committed file differs from a fresh calibration
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { runCliMain } from "../lib/cli.js";
import { computeScoringCalibration, serializeScoringCalibration } from "../lib/calibrate-scoring.js";
import { CALIBRATED_DIMENSIONS, SCORING_CALIBRATION_PATH, type ScoringCalibration } from "../lib/scoring-calibration.js";

function pct(share: number): string {
  return `${(share * 100).toFixed(0)}%`;
}

function summary(c: ScoringCalibration): string {
  const lines = [`Corpus: ${c.corpus.size} builds (${c.corpus.directory}), ${c.corpus.source_snapshot_id}`, ""];
  lines.push("Dimension cutoffs (score 2/3/4/5 lower bounds); metric bucket shares; final score shares (1..5):");
  for (const d of CALIBRATED_DIMENSIONS) {
    const dim = c.dimensions[d];
    lines.push(
      `  ${d.padEnd(21)} ${dim.metric.padEnd(26)} ${dim.cutoffs.join(" / ").padEnd(28)}`
      + ` metric ${dim.realised_metric_shares.map(pct).join(" ")}  score ${dim.realised_score_shares.map(pct).join(" ")}`,
    );
  }
  lines.push("", "Letter grades (minimum composite; realised share):");
  for (const [label, scale] of Object.entries(c.grades)) {
    const { cutoffs, realised_shares: r } = scale;
    lines.push(
      `  ${label.padEnd(17)} S>=${cutoffs.S} A>=${cutoffs.A} B>=${cutoffs.B} C>=${cutoffs.C}`
      + `  S ${pct(r.S)} A ${pct(r.A)} B ${pct(r.B)} C ${pct(r.C)} D ${pct(r.D)}`,
    );
  }
  lines.push("", "Rule firing rates on the corpus:");
  for (const [rule, share] of Object.entries(c.rule_firing_rates)) {
    lines.push(`  ${pct(share).padStart(4)}  ${rule}`);
  }
  return lines.join("\n");
}

await runCliMain("scoring:calibrate", async () => {
  const { values } = parseArgs({ options: { check: { type: "boolean", default: false } }, strict: true });
  const calibration = computeScoringCalibration();
  const serialized = serializeScoringCalibration(calibration);

  if (values.check) {
    const committed = existsSync(SCORING_CALIBRATION_PATH) ? readFileSync(SCORING_CALIBRATION_PATH, "utf8") : null;
    if (committed !== serialized) {
      throw new Error(`${SCORING_CALIBRATION_PATH} is stale; run npm run scoring:calibrate`);
    }
    console.log(`${SCORING_CALIBRATION_PATH} is up to date`);
    return;
  }

  writeFileSync(SCORING_CALIBRATION_PATH, serialized);
  console.log(summary(calibration));
  console.log(`\nWrote ${SCORING_CALIBRATION_PATH}`);
});
