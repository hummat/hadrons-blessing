/**
 * The Havoc rank HB models, shared by the breed extractor, the damage
 * calculator and the difficulty_scaling scorer.
 *
 * Rank 40 is the max rank (Havoc.get_havoc_rank defaults max_rank to 40) and the
 * rank players build for ("Havoc 40" builds dominate the fixture corpus).
 * Its minion HP is extracted from the client's local Havoc generator; see
 * parseHavocRankSettings in src/cli/extract-breed-data.ts.
 */
export const HAVOC_RANK = 40;

/** Difficulty key for Havoc rank HP in breed difficulty_health and breakpoint matrices. */
export const HAVOC_DIFFICULTY = `havoc_${HAVOC_RANK}`;
