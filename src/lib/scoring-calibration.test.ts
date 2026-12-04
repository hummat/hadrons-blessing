import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { computeScoringCalibration, serializeScoringCalibration } from "./calibrate-scoring.js";
import {
  SCORING_CALIBRATION_PATH,
  calibrationCorpus,
  deriveCutoffs,
  letterGrade,
  loadScoringCalibration,
  pinnedSourceSnapshotId,
  scoreFromCutoffs,
} from "./scoring-calibration.js";

const HAS_SOURCE = !!process.env.GROUND_TRUTH_SOURCE_ROOT;
const STALE = "data/scoring-calibration.json is stale; run npm run build && npm run scoring:calibrate";

describe("scoring calibration file", () => {
  it("was calibrated on the current build corpus and source snapshot", () => {
    const calibration = loadScoringCalibration();
    const corpus = calibrationCorpus();
    assert.deepEqual(calibration.corpus.builds, corpus.builds, STALE);
    assert.equal(calibration.corpus.size, corpus.builds.length, STALE);
    assert.equal(calibration.corpus.fingerprint, corpus.fingerprint, STALE);
    assert.equal(calibration.corpus.source_snapshot_id, pinnedSourceSnapshotId(), STALE);
  });

  it("matches a fresh calibration of the current scoring code", { skip: !HAS_SOURCE && "requires GROUND_TRUTH_SOURCE_ROOT" }, () => {
    const fresh = serializeScoringCalibration(computeScoringCalibration());
    assert.equal(readFileSync(SCORING_CALIBRATION_PATH, "utf8"), fresh, STALE);
  });
});

describe("deriveCutoffs", () => {
  it("splits distinct values into the target shares", () => {
    const values = Array.from({ length: 10 }, (_, i) => i + 1);
    const { cutoffs, realised } = deriveCutoffs(values, [0.2, 0.2, 0.2, 0.2, 0.2]);
    assert.deepEqual(cutoffs, [3, 5, 7, 9]);
    assert.deepEqual(realised, [0.2, 0.2, 0.2, 0.2, 0.2]);
  });

  it("never splits tied values and reports the realised shares", () => {
    // Half the values tie at 8: no cutoff can land inside the tie.
    const values = [5, 6, 7, 8, 8, 8, 8, 8, 9, 10];
    const { cutoffs, realised } = deriveCutoffs(values, [0.2, 0.2, 0.2, 0.2, 0.2]);
    const scores = values.map((v) => scoreFromCutoffs(v, cutoffs));
    assert.equal(new Set(scores.filter((_, i) => values[i] === 8)).size, 1);
    assert.equal(realised.reduce((a, b) => a + b, 0), 1);
    for (let s = 1; s <= 5; s++) {
      assert.equal(realised[s - 1], scores.filter((x) => x === s).length / values.length);
    }
  });

  it("places non-integer cutoffs at a short decimal between the neighbouring values", () => {
    const { cutoffs } = deriveCutoffs([0.1234, 0.4567, 0.789, 0.9123], [0.5, 0.5]);
    assert.deepEqual(cutoffs, [0.6]);
  });
});

describe("letterGrade", () => {
  it("assigns the highest grade whose minimum the composite reaches", () => {
    const cutoffs = { S: 33, A: 29, B: 25, C: 22 };
    assert.equal(letterGrade(33, cutoffs), "S");
    assert.equal(letterGrade(32, cutoffs), "A");
    assert.equal(letterGrade(25, cutoffs), "B");
    assert.equal(letterGrade(22, cutoffs), "C");
    assert.equal(letterGrade(21, cutoffs), "D");
  });
});
