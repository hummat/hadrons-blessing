// Score Darktide build data (output of extract-build).
// Perk tiers come from the source-generated perk-tiers.json, blessing validation from the
// ground-truth edge graph, curio ratings from the curated opinion file
// (data/curated-scoring-opinion.json).

import { readFileSync } from "node:fs";
import { SCORING_OPINION_PATH } from "./paths.js";
import { ALIASES_ROOT, EDGES_ROOT, ENTITIES_ROOT, listJsonFiles, loadJsonFile } from "./load.js";
import { normalizeText } from "./normalize.js";
import { loadPerkTiers, pickTraitByValueRange } from "./perk-tiers.js";
import { scoreFromSynergy, scoreFromCalculator, scoreFromSurvivability } from "./build-scoring.js";
import { computeBotFlags } from "./bot-flags.js";
import { weaponKillThroughputFor } from "./weapon-throughput.js";
import type { WeaponKillThroughput } from "./weapon-throughput.js";
import { resolveClassDomain } from "./class-domain.js";
import { letterGrade, loadScoringCalibration, type GradeCutoffs } from "./scoring-calibration.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ParsedPerk {
  min: number;
  max: number;
  name: string;
}

interface ScoredPerk {
  name: string;
  tier: number;
  value: number;
}

interface PerkValue {
  min: number;
  max: number;
  unit: string;
}

interface WeaponPerkResult {
  score: number;
  perks: ScoredPerk[];
}

interface BlessingResult {
  name: string;
  known: boolean;
  internal: string | null;
}

interface BlessingValidation {
  valid: boolean | null;
  blessings: BlessingResult[];
}

interface BlessingInput {
  name: string;
  description: string;
  canonical_entity_id?: string | null;
}

interface CurioPerkResult {
  name: string;
  /** Source rank of the roll; null when the trait has no rank ladder or no rolled value, so nothing was graded. */
  tier: number | null;
  rating: string;
}

interface CurioResult {
  score: number;
  perks: CurioPerkResult[];
}

/** A perk as a raw label or as a canonicalized build selection. */
type PerkEntry = string | { raw_label: string; canonical_entity_id?: string | null };

interface WeaponInput {
  name: string;
  perks: PerkEntry[];
  blessings: BlessingInput[];
  slot?: string;
  canonical_entity_id?: string | null;
  [key: string]: unknown;
}

interface CurioInput {
  name: string;
  perks: PerkEntry[];
  [key: string]: unknown;
}

interface CurioRatingSet {
  optimal?: string[];
  good?: string[];
  avoid?: string[];
}

/** data/curated-scoring-opinion.json; curio traits keyed by gadget_trait internal_name. */
interface ScoringOpinion {
  curio_ratings: {
    universal: CurioRatingSet;
    classes: Record<string, CurioRatingSet>;
  };
}

interface WeaponMatch {
  canonical_entity_id: string | null;
  internal_name: string | null;
  weapon_family: string | null;
  slot: string | null;
  resolution_source: string;
}

interface WeaponLookup {
  aliasesByNormalizedText: Map<string, Array<{ candidateEntityId: string; rankWeight: number; source: string }>>;
  weaponEntitiesById: Map<string, Record<string, unknown>>;
  weaponBlessingPool: Map<string, Map<string, string>>;
  blessingFamilyByName: Map<string, string>;
}

/** Weapon perk and curio trait entities, findable by canonical id, internal name, ui_name or alias. */
interface PerkLookup {
  candidatesByText: Map<string, Array<{ entityId: string; rankWeight: number }>>;
  entitiesById: Map<string, { internalName: string; slot: string; entity: Record<string, unknown> }>;
}

interface DimensionScore {
  score: number;
  breakdown: Record<string, unknown>;
  explanations: string[];
}

interface ScorecardWeapon {
  name: string;
  slot: string | null;
  canonical_entity_id: string | null;
  internal_name: string | null;
  weapon_family: string | null;
  resolution_source: string | null;
  perks: WeaponPerkResult;
  blessings: BlessingValidation;
  /** Calculator-derived kill throughput; display only, read by no score. */
  throughput: WeaponKillThroughput | null;
}

interface Qualitative {
  blessing_synergy: DimensionScore | null;
  talent_coherence: DimensionScore | null;
  breakpoint_relevance: { score: number; breakdown: unknown; explanations: string[] } | null;
  role_coverage: DimensionScore | null;
  difficulty_scaling: { score: number; breakdown: unknown; explanations: string[] } | null;
  survivability: DimensionScore | null;
}

export interface Scorecard {
  title: string;
  class: string;
  perk_optimality: number;
  curio_efficiency: number;
  composite_score: number;
  letter_grade: string;
  /** Grade cutoffs the letter came from, calibrated on `corpus_size` Games Lantern meta builds. */
  grade_scale: { cutoffs: GradeCutoffs; corpus_size: number };
  weapons: ScorecardWeapon[];
  curios: CurioResult;
  qualitative: Qualitative;
  bot_flags: string[];
}

type SurvivabilityOutput = Record<string, unknown>;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let _opinion: ScoringOpinion | null = null;
let _weaponLookup: WeaponLookup | null = null;
let _perkLookup: PerkLookup | null = null;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function selectionLabel(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  if (value != null && typeof value === "object" && typeof (value as { raw_label?: unknown }).raw_label === "string") {
    return (value as { raw_label: string }).raw_label;
  }

  return "";
}

function selectionCanonicalEntityId(value: unknown): string | null {
  if (value != null && typeof value === "object" && typeof (value as { canonical_entity_id?: unknown }).canonical_entity_id === "string") {
    return (value as { canonical_entity_id: string }).canonical_entity_id;
  }

  return null;
}

function normalizedWeaponInput(weapon: Record<string, unknown>): WeaponInput {
  return {
    ...weapon,
    name: selectionLabel(weapon?.name),
    canonical_entity_id: selectionCanonicalEntityId(weapon?.name),
    perks: (weapon?.perks as PerkEntry[] | undefined) ?? [],
    blessings: ((weapon?.blessings as unknown[]) ?? []).map((blessing) => ({
      name: selectionLabel((blessing as Record<string, unknown>)?.name ?? blessing),
      description: typeof (blessing as Record<string, unknown>)?.description === "string" ? (blessing as { description: string }).description : "",
      // A blessing that was normalized already carries canonical_entity_id beside its name string.
      canonical_entity_id: selectionCanonicalEntityId(blessing)
        ?? selectionCanonicalEntityId((blessing as Record<string, unknown>)?.name ?? blessing),
    })),
  };
}

function normalizedCurioInput(curio: Record<string, unknown>): CurioInput {
  return {
    ...curio,
    name: selectionLabel(curio?.name),
    perks: (curio?.perks as PerkEntry[] | undefined) ?? [],
  };
}

function extractTemplateBasename(text: string): string | null {
  if (typeof text !== "string" || !text.includes("/")) {
    return null;
  }

  const basename = text.split("/").pop()?.trim() ?? "";
  return basename.length > 0 ? basename : null;
}

function loadOpinion(): ScoringOpinion {
  if (!_opinion) {
    _opinion = JSON.parse(readFileSync(SCORING_OPINION_PATH, "utf-8")) as ScoringOpinion;
  }
  return _opinion;
}

function loadPerkLookup(): PerkLookup {
  if (_perkLookup) {
    return _perkLookup;
  }

  const candidatesByText = new Map<string, Array<{ entityId: string; rankWeight: number }>>();
  const entitiesById = new Map<string, { internalName: string; slot: string; entity: Record<string, unknown> }>();

  function addCandidate(text: unknown, entityId: string, rankWeight: number): void {
    if (typeof text !== "string" || text.length === 0) {
      return;
    }
    const key = normalizeText(text);
    const bucket = candidatesByText.get(key) ?? [];
    bucket.push({ entityId, rankWeight });
    candidatesByText.set(key, bucket);
  }

  for (const entity of listJsonFiles(ENTITIES_ROOT).flatMap((path) => loadJsonFile(path) as Array<Record<string, unknown>>)) {
    if (entity.kind !== "weapon_perk" && entity.kind !== "gadget_trait") {
      continue;
    }
    const id = entity.id as string;
    const slot = (entity.attributes as Record<string, unknown> | undefined)?.slot;
    if (typeof slot !== "string" || typeof entity.internal_name !== "string") {
      continue;
    }
    entitiesById.set(id, { internalName: entity.internal_name, slot, entity });
    addCandidate(id, id, 1000);
    addCandidate(entity.internal_name, id, 900);
    addCandidate(entity.ui_name, id, 800);
  }

  for (const alias of listJsonFiles(ALIASES_ROOT).flatMap((path) => loadJsonFile(path) as Array<Record<string, unknown>>)) {
    const entityId = alias.candidate_entity_id as string;
    if (entitiesById.has(entityId)) {
      addCandidate(alias.text, entityId, (alias.rank_weight as number) ?? 0);
    }
  }

  _perkLookup = { candidatesByText, entitiesById };
  return _perkLookup;
}

/** First of `texts` that names a weapon perk or curio trait of `slot`; highest rank wins. */
function resolvePerkEntityId(texts: string[], slot: string): string | null {
  const { candidatesByText, entitiesById } = loadPerkLookup();
  for (const text of texts) {
    let best: { entityId: string; rankWeight: number } | null = null;
    for (const candidate of candidatesByText.get(normalizeText(text)) ?? []) {
      if (entitiesById.get(candidate.entityId)?.slot !== slot) {
        continue;
      }
      if (
        !best
        || candidate.rankWeight > best.rankWeight
        || (candidate.rankWeight === best.rankWeight && candidate.entityId < best.entityId)
      ) {
        best = candidate;
      }
    }
    if (best) {
      return best.entityId;
    }
  }
  return null;
}

/**
 * A canonicalized perk keeps its entity id; a raw label resolves by full text, then by
 * perk name, and its value picks between traits of one stat (see pickTraitByValueRange).
 */
function perkEntityId(perk: PerkEntry, parsed: ParsedPerk, slot: string): string | null {
  const canonical = selectionCanonicalEntityId(perk);
  if (canonical != null) {
    return canonical;
  }
  const resolved = resolvePerkEntityId([selectionLabel(perk), parsed.name], slot);
  if (resolved == null) {
    return null;
  }
  const { entitiesById } = loadPerkLookup();
  return pickTraitByValueRange(
    entitiesById.get(resolved)!.entity,
    parsed,
    [...entitiesById.values()].map((entry) => entry.entity),
  );
}

// ---------------------------------------------------------------------------
// Perk parsing/scoring
// ---------------------------------------------------------------------------

/**
 * Parse a perk string from the GL scraper into structured form.
 */
export function parsePerkString(str: string): ParsedPerk | null {
  // Pattern 1: range with percent
  let m = str.match(/^\+?(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)%\s+(.+)$/);
  if (m) {
    return {
      min: parseFloat(m[1]) / 100,
      max: parseFloat(m[2]) / 100,
      name: normalizePerkName(m[3]),
    };
  }

  // Pattern 2: single percent
  m = str.match(/^\+?(\d+(?:\.\d+)?)%\s+(.+)$/);
  if (m) {
    const val = parseFloat(m[1]) / 100;
    return { min: val, max: val, name: normalizePerkName(m[2]) };
  }

  // Pattern 3: flat range
  m = str.match(/^\+(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)\s+(.+)$/);
  if (m) {
    return {
      min: parseFloat(m[1]),
      max: parseFloat(m[2]),
      name: normalizePerkName(m[3]),
    };
  }

  // Pattern 4: single flat
  m = str.match(/^\+(\d+(?:\.\d+)?)\s+(.+)$/);
  if (m) {
    const val = parseFloat(m[1]);
    return { min: val, max: val, name: normalizePerkName(m[2]) };
  }

  // Pattern 5: "Increase X by Y-Z%" (GL variant for some weapon perks); the name keeps
  // "Increase ... by", as the game's own description template does.
  m = str.match(/^(Increase\s+.+?\s+by)\s+(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)%$/i);
  if (m) {
    return {
      min: parseFloat(m[2]) / 100,
      max: parseFloat(m[3]) / 100,
      name: m[1],
    };
  }

  // Pattern 6: "Increase X by Y%"
  m = str.match(/^(Increase\s+.+?\s+by)\s+(\d+(?:\.\d+)?)%$/i);
  if (m) {
    const val = parseFloat(m[2]) / 100;
    return { min: val, max: val, name: m[1] };
  }

  return null;
}

/**
 * Rewrite the "<stat> vs <target>" label form to the game's "<stat> (<target>)", the form
 * perk entity names take from the localization dump: "Damage vs Maniacs" -> "Damage (Maniacs)".
 */
function normalizePerkName(name: string): string {
  return name.replace(/^(Damage|Damage Resistance) vs (.+)$/, "$1 ($2)");
}

/**
 * Place a perk value on its source rank (1-4) from the generated perk tiers. `name` is a
 * perk label or canonical entity id; pass `entityId` when the perk is already resolved.
 * Returns null when no perk of `slot` matches or the source defines no rank values.
 */
export function scorePerk(name: string, value: number, slot: string, entityId: string | null = null): ScoredPerk | null {
  const id = entityId ?? resolvePerkEntityId([name], slot);
  const perk = id == null ? undefined : loadPerkLookup().entitiesById.get(id);
  if (!perk || perk.slot !== slot) return null;

  const tiers = loadPerkTiers().perks[perk.internalName]?.tiers;
  if (!tiers) return null;

  let bestTier = 1;
  let bestDist = Math.abs(value - tiers[0]);

  for (let i = 1; i < tiers.length; i++) {
    const dist = Math.abs(value - tiers[i]);
    if (dist < bestDist) {
      bestDist = dist;
      bestTier = i + 1;
    }
  }

  return { name, tier: bestTier, value };
}

/**
 * Score all perks on a weapon/curio.
 */
export function scoreWeaponPerks(weapon: WeaponInput, slot: string): WeaponPerkResult {
  if (!weapon.perks || weapon.perks.length === 0) {
    return { score: 1, perks: [] };
  }

  const scored: ScoredPerk[] = [];
  for (const perk of weapon.perks) {
    const parsed = parsePerkString(selectionLabel(perk));
    if (!parsed) {
      continue;
    }
    const result = scorePerk(parsed.name, parsed.max, slot, perkEntityId(perk, parsed, slot));
    if (result) scored.push(result);
  }

  if (scored.length === 0) {
    return { score: 1, perks: scored };
  }

  const avgTier = scored.reduce((sum, p) => sum + p.tier, 0) / scored.length;

  let score: number;
  if (avgTier >= 4) {
    score = 5;
  } else if (avgTier >= 3) {
    score = 4;
  } else if (avgTier >= 2) {
    score = 3;
  } else if (avgTier >= 1) {
    score = 2;
  } else {
    score = 1;
  }

  return { score, perks: scored };
}

// ---------------------------------------------------------------------------
// Weapon lookup
// ---------------------------------------------------------------------------

function loadWeaponLookup(): WeaponLookup {
  if (_weaponLookup) {
    return _weaponLookup;
  }

  const allEntities = listJsonFiles(ENTITIES_ROOT)
    .flatMap((path) => loadJsonFile(path) as Array<Record<string, unknown>>);
  const weaponEntities = allEntities.filter((record) => record.kind === "weapon");
  const weaponEntityIds = new Set(weaponEntities.map((record) => record.id as string));
  const weaponEntitiesById = new Map(weaponEntities.map((record) => [record.id as string, record]));

  const allAliases = listJsonFiles(ALIASES_ROOT)
    .flatMap((path) => loadJsonFile(path) as Array<Record<string, unknown>>);
  const aliases = allAliases
    .filter((record) => weaponEntityIds.has(record.candidate_entity_id as string));

  const aliasesByNormalizedText = new Map<string, Array<{ candidateEntityId: string; rankWeight: number; source: string }>>();

  function addAlias(normalizedText: string, candidateEntityId: string, rankWeight: number, source: string): void {
    if (!normalizedText) {
      return;
    }

    const bucket = aliasesByNormalizedText.get(normalizedText) ?? [];
    bucket.push({ candidateEntityId, rankWeight, source });
    aliasesByNormalizedText.set(normalizedText, bucket);
  }

  for (const alias of aliases) {
    addAlias(
      alias.normalized_text as string,
      alias.candidate_entity_id as string,
      (alias.rank_weight as number) ?? 0,
      "ground_truth_alias",
    );
  }

  for (const entity of weaponEntities) {
    addAlias(normalizeText(entity.id as string), entity.id as string, 1000, "canonical_id");

    for (const field of ["internal_name", "loc_key", "ui_name"] as const) {
      const value = entity[field];
      if (typeof value === "string" && value.length > 0) {
        addAlias(normalizeText(value), entity.id as string, field === "internal_name" ? 900 : 800, field);
      }
    }
  }

  const allEdges = listJsonFiles(EDGES_ROOT)
    .flatMap((path) => loadJsonFile(path) as Array<Record<string, unknown>>);

  const instanceOfMap = new Map<string, string>();
  for (const edge of allEdges) {
    if (edge.type === "instance_of") {
      instanceOfMap.set(edge.from_entity_id as string, edge.to_entity_id as string);
    }
  }

  const weaponBlessingPool = new Map<string, Map<string, string>>();
  for (const edge of allEdges) {
    if (edge.type !== "weapon_has_trait_pool") {
      continue;
    }

    const weaponId = edge.from_entity_id as string;
    const traitId = edge.to_entity_id as string;
    const familyId = instanceOfMap.get(traitId);
    if (!familyId) {
      continue;
    }

    const pool = weaponBlessingPool.get(weaponId) ?? new Map<string, string>();
    pool.set(familyId, traitId);
    weaponBlessingPool.set(weaponId, pool);
  }

  const blessingFamilyByName = new Map<string, string>();
  for (const entity of allEntities) {
    if (
      entity.kind === "name_family"
      && typeof entity.id === "string"
      && entity.id.includes(".name_family.blessing.")
      && typeof entity.ui_name === "string"
      && entity.ui_name.length > 0
    ) {
      blessingFamilyByName.set(normalizeText(entity.ui_name), entity.id);
    }
  }
  for (const alias of allAliases) {
    if (
      typeof alias.candidate_entity_id === "string"
      && alias.candidate_entity_id.includes(".name_family.blessing.")
      && typeof alias.normalized_text === "string"
      && alias.normalized_text.length > 0
    ) {
      blessingFamilyByName.set(alias.normalized_text, alias.candidate_entity_id);
    }
  }

  _weaponLookup = {
    aliasesByNormalizedText,
    weaponEntitiesById,
    weaponBlessingPool,
    blessingFamilyByName,
  };
  return _weaponLookup;
}

function resolveGroundTruthWeapon(weaponName: string): WeaponMatch | null {
  const { aliasesByNormalizedText, weaponEntitiesById } = loadWeaponLookup();
  const candidateQueries = [weaponName];
  const templateBasename = extractTemplateBasename(weaponName);

  if (templateBasename != null && templateBasename !== weaponName) {
    candidateQueries.push(templateBasename);
  }

  let candidates: Array<{ candidateEntityId: string; rankWeight: number; source: string }> = [];
  for (const candidateQuery of candidateQueries) {
    candidates = aliasesByNormalizedText.get(normalizeText(candidateQuery)) ?? [];
    if (candidates.length > 0) {
      break;
    }
  }

  if (candidates.length === 0) {
    return null;
  }

  const best = [...candidates].sort(
    (left, right) =>
      right.rankWeight - left.rankWeight
      || left.candidateEntityId.localeCompare(right.candidateEntityId),
  )[0];
  const entity = weaponEntitiesById.get(best.candidateEntityId);
  if (!entity) {
    return null;
  }

  return {
    canonical_entity_id: entity.id as string,
    internal_name: entity.internal_name as string,
    weapon_family: ((entity.attributes as Record<string, unknown>)?.weapon_family as string) ?? null,
    slot: ((entity.attributes as Record<string, unknown>)?.slot as string) ?? null,
    resolution_source: "ground_truth",
  };
}

function weaponLookupTarget(value: unknown): {
  canonicalEntityId: string | null;
  label: string;
} {
  const candidate = value != null && typeof value === "object" && Object.hasOwn(value as object, "name")
    ? (value as { name?: unknown }).name
    : value;

  return {
    canonicalEntityId: selectionCanonicalEntityId(value) ?? selectionCanonicalEntityId(candidate),
    label: selectionLabel(candidate),
  };
}

/**
 * Find a weapon in the ground-truth graph by canonical id, alias, internal name or ui_name.
 */
function findWeapon(weaponName: unknown): WeaponMatch | null {
  const { canonicalEntityId, label } = weaponLookupTarget(weaponName);
  if (canonicalEntityId) {
    const directMatch = resolveGroundTruthWeapon(canonicalEntityId);
    if (directMatch) {
      return directMatch;
    }
  }

  return resolveGroundTruthWeapon(label);
}

// ---------------------------------------------------------------------------
// Blessing validation
// ---------------------------------------------------------------------------

export function scoreBlessings(
  weapon: WeaponInput,
  weaponMatch?: WeaponMatch | null,
): BlessingValidation {
  const normalizedWeapon = normalizedWeaponInput(weapon as unknown as Record<string, unknown>);
  const found = weaponMatch !== undefined ? weaponMatch : findWeapon(weapon);

  if (!found) {
    return { valid: null, blessings: [] };
  }

  const { weaponBlessingPool, blessingFamilyByName } = loadWeaponLookup();
  const edgePool = found.canonical_entity_id
    ? weaponBlessingPool.get(found.canonical_entity_id) ?? null
    : null;

  if (!edgePool) {
    return { valid: null, blessings: [] };
  }

  const results: BlessingResult[] = [];
  for (const blessing of normalizedWeapon.blessings) {
    let match: { internal: string } | null = null;
    if (
      typeof blessing.canonical_entity_id === "string"
      && edgePool.has(blessing.canonical_entity_id)
    ) {
      match = { internal: edgePool.get(blessing.canonical_entity_id)! };
    } else {
      const familyId = blessingFamilyByName.get(normalizeText(blessing.name));
      if (familyId && edgePool.has(familyId)) {
        match = { internal: edgePool.get(familyId)! };
      }
    }

    results.push({
      name: blessing.name,
      known: !!match,
      internal: match ? match.internal : null,
    });
  }

  const allKnown = results.every((b) => b.known);
  return { valid: allKnown, blessings: results };
}

// ---------------------------------------------------------------------------
// Curio scoring
// ---------------------------------------------------------------------------

/** Opinion class key: the HB class domain from the canonical class id, else the label as a domain (bare strings in tests). */
function curioClassKey(classSelection: unknown): string {
  return resolveClassDomain(selectionCanonicalEntityId(classSelection))
    ?? selectionLabel(classSelection).toLowerCase().replace(/\s+/g, "_");
}

/** The class entry rates a trait if it lists it; the universal entry is the fallback. */
function curioRating(trait: string, classRatings: CurioRatingSet, universal: CurioRatingSet): string {
  for (const set of [classRatings, universal]) {
    if (set.avoid?.includes(trait)) return "avoid";
    if (set.optimal?.includes(trait)) return "optimal";
    if (set.good?.includes(trait)) return "good";
  }
  return "neutral";
}

export function scoreCurios(curios: Array<Record<string, unknown>>, classSelection: unknown): CurioResult {
  const ratings = loadOpinion().curio_ratings;
  const classRatings = ratings.classes[curioClassKey(classSelection)] ?? {};

  const { entitiesById } = loadPerkLookup();
  const sourceTiers = loadPerkTiers().perks;
  const perkResults: CurioPerkResult[] = [];
  // Tiers that grade the roll. A trait whose source rank buffs are empty (innate curio
  // stats, Max Stamina) has no rank to place a value on, and a canonical trait listed
  // without a value (BetterBots curios) has no roll, so neither is graded.
  const gradedTiers: number[] = [];

  for (const curio of curios.map(normalizedCurioInput)) {
    for (const perk of curio.perks) {
      const label = selectionLabel(perk);
      const parsed = parsePerkString(label);
      const entityId = parsed ? perkEntityId(perk, parsed, "curio") : selectionCanonicalEntityId(perk);
      const trait = entityId == null ? null : entitiesById.get(entityId)?.internalName ?? null;
      if (!parsed && trait == null) {
        perkResults.push({ name: label, tier: 0, rating: "neutral" });
        gradedTiers.push(0);
        continue;
      }

      const scored = parsed ? scorePerk(parsed.name, parsed.max, "curio", entityId) : null;
      const tier = scored ? scored.tier : 0;
      const graded = parsed != null && (trait == null || sourceTiers[trait]?.tiers !== null);
      if (graded) {
        gradedTiers.push(tier);
      }

      const rating = trait == null ? "neutral" : curioRating(trait, classRatings, ratings.universal);

      perkResults.push({ name: parsed?.name ?? label, tier: graded ? tier : null, rating });
    }
  }

  if (perkResults.length === 0) {
    return { score: 1, perks: [] };
  }

  const hasAvoid = perkResults.some((p) => p.rating === "avoid");
  if (hasAvoid) {
    return { score: 1, perks: perkResults };
  }

  const optimalCount = perkResults.filter((p) => p.rating === "optimal").length;
  const goodCount = perkResults.filter((p) => p.rating === "good").length;
  const total = perkResults.length;
  // No graded roll at all: the tier puts no ceiling on the score and the rating mix decides.
  const avgTier = gradedTiers.length > 0
    ? gradedTiers.reduce((sum, tier) => sum + tier, 0) / gradedTiers.length
    : Number.POSITIVE_INFINITY;
  const desirableRatio = (optimalCount + goodCount) / total;

  let score: number;
  if (optimalCount === total && avgTier >= 3.5) {
    score = 5;
  } else if (desirableRatio >= 0.8 && avgTier >= 3) {
    score = 4;
  } else if (desirableRatio >= 0.5 && avgTier >= 2.5) {
    score = 3;
  } else {
    score = 2;
  }

  return { score, perks: perkResults };
}

// ---------------------------------------------------------------------------
// Scorecard generation
// ---------------------------------------------------------------------------

export function generateScorecard(
  build: Record<string, unknown>,
  synergyOutput: Record<string, unknown> | null = null,
  calcOutput: { matrix: unknown } | null = null,
  survivabilityOutput: SurvivabilityOutput | null = null,
): Scorecard {
  const weaponResults: ScorecardWeapon[] = [];
  const perkScores: number[] = [];
  const normalizedClassName = selectionLabel(build.class);

  for (const weapon of (build.weapons as Array<Record<string, unknown>>) || []) {
    const normalizedWeapon = normalizedWeaponInput(weapon);
    const found = findWeapon(weapon);
    const slot = found ? found.slot : null;

    let perkResult: WeaponPerkResult;
    if (slot) {
      perkResult = scoreWeaponPerks(normalizedWeapon, slot);
    } else {
      const buildSlot = weapon.slot as string | undefined;
      if (buildSlot === "melee" || buildSlot === "ranged") {
        perkResult = scoreWeaponPerks(normalizedWeapon, buildSlot);
      } else {
        const rangedResult = scoreWeaponPerks(normalizedWeapon, "ranged");
        const meleeResult = scoreWeaponPerks(normalizedWeapon, "melee");
        const rangedResolved = rangedResult.perks.length;
        const meleeResolved = meleeResult.perks.length;
        perkResult = rangedResolved >= meleeResolved ? rangedResult : meleeResult;
      }
    }

    perkScores.push(perkResult.score);

    const blessingResult = scoreBlessings(normalizedWeapon, found);

    weaponResults.push({
      name: normalizedWeapon.name,
      slot,
      canonical_entity_id: found?.canonical_entity_id ?? null,
      internal_name: found?.internal_name ?? null,
      weapon_family: found?.weapon_family ?? null,
      resolution_source: found?.resolution_source ?? null,
      perks: perkResult,
      blessings: blessingResult,
      throughput: weaponKillThroughputFor(found?.internal_name),
    });
  }

  const curioResult = scoreCurios((build.curios as Array<Record<string, unknown>>) || [], build.class);

  const perkOptimality =
    perkScores.length > 0
      ? Math.round(perkScores.reduce((a, b) => a + b, 0) / perkScores.length)
      : 1;

  const qualitative: Qualitative = {
    blessing_synergy: null,
    talent_coherence: null,
    breakpoint_relevance: null,
    role_coverage: null,
    difficulty_scaling: null,
    survivability: null,
  };

  if (synergyOutput != null) {
    const scores = scoreFromSynergy(synergyOutput as any);
    qualitative.talent_coherence = scores.talent_coherence;
    qualitative.blessing_synergy = scores.blessing_synergy;
    qualitative.role_coverage = scores.role_coverage;
  }

  if (calcOutput != null) {
    const calcScores = scoreFromCalculator(calcOutput as any);
    qualitative.breakpoint_relevance = calcScores.breakpoint_relevance;
    qualitative.difficulty_scaling = calcScores.difficulty_scaling;
  }

  if (survivabilityOutput != null) {
    qualitative.survivability = scoreFromSurvivability(survivabilityOutput as any);
  }

  const dimensionScores = [
    perkOptimality,
    curioResult.score,
    qualitative.talent_coherence?.score,
    qualitative.blessing_synergy?.score,
    qualitative.role_coverage?.score,
    qualitative.breakpoint_relevance?.score,
    qualitative.difficulty_scaling?.score,
    qualitative.survivability?.score,
  ].filter((s): s is number => s != null);

  const scoredCount = dimensionScores.length;
  const rawSum = dimensionScores.reduce((a, b) => a + b, 0);
  const totalDimensions = qualitative.survivability != null ? 8 : 7;
  const compositeScore = Math.round(rawSum * totalDimensions / scoredCount);

  const calibration = loadScoringCalibration();
  const gradeCutoffs = totalDimensions === 8
    ? calibration.grades.eight_dimensions.cutoffs
    : calibration.grades.seven_dimensions.cutoffs;

  return {
    title: build.title as string,
    class: normalizedClassName,
    perk_optimality: perkOptimality,
    curio_efficiency: curioResult.score,
    composite_score: compositeScore,
    letter_grade: letterGrade(compositeScore, gradeCutoffs),
    grade_scale: { cutoffs: gradeCutoffs, corpus_size: calibration.corpus.size },
    weapons: weaponResults,
    curios: curioResult,
    qualitative,
    bot_flags: computeBotFlags(build, weaponResults),
  };
}
