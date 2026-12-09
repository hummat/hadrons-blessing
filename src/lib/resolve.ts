import { buildIndex } from "./ground-truth-index.js";
import type { GroundTruthIndex } from "./ground-truth-index.js";
import { assertAllowedQueryContext, contextValueMatches, normalizeText } from "./normalize.js";
import type { QueryContext } from "./normalize.js";
import type {
  AliasSchemaJson,
  EntityBaseSchemaJson,
  EvidenceSchemaJson,
  EdgeSchemaJson,
} from "../generated/schema-types.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ContextMatchResult {
  ok: boolean;
  matchedPreferCount: number;
  explanation: string;
}

interface ScoredAlias {
  alias: AliasSchemaJson;
  score: number;
  matchType: string;
  contextExplanation: string;
}

interface RankedCandidate {
  entity_id: string;
  entity: EntityBaseSchemaJson | null;
  score: number;
  match_type: string;
  context_match_explanation: string;
  alias: AliasSchemaJson;
}

interface CandidateTrace {
  entity_id: string;
  score: number;
  match_type: string;
  context_match_explanation: string;
}

interface Ref {
  path: string;
  line: number;
}

export interface ResolveResult {
  query: string;
  query_context: QueryContext;
  resolution_state: string;
  resolved_entity_id: string | null;
  proposed_entity_id: string | null;
  entity: EntityBaseSchemaJson | null;
  proposed_entity: EntityBaseSchemaJson | null;
  match_type: string;
  score: number;
  score_margin: number;
  confidence: string;
  why_this_match: string;
  candidate_trace: CandidateTrace[];
  refs: Ref[];
  supporting_evidence: EvidenceSchemaJson[];
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

const FUZZY_STOPWORDS = new Set(["damage"]);

function extractMeaningfulTokens(text: string): Set<string> {
  return new Set(
    normalizeText(text)
      .split(" ")
      .filter(
        (token) =>
          /^\p{L}+$/u.test(token) &&
          token.length >= 4 &&
          !FUZZY_STOPWORDS.has(token),
      ),
  );
}

function getIndex(): Promise<GroundTruthIndex> {
  return buildIndex({ check: false });
}

function extractTemplateBasename(text: string): string | null {
  if (typeof text !== "string" || !text.includes("/")) {
    return null;
  }

  const basename = text.split("/").pop()?.trim() ?? "";
  return basename.length > 0 ? basename : null;
}

function contextMatches(alias: AliasSchemaJson, queryContext: QueryContext): ContextMatchResult {
  const requireAll = alias.context_constraints.require_all;
  const prefer = alias.context_constraints.prefer;
  const explanations: string[] = [];

  for (const requirement of requireAll) {
    const actual = (queryContext as Record<string, unknown>)[requirement.key];
    if (actual == null) {
      return {
        ok: false,
        matchedPreferCount: 0,
        explanation: `missing required context ${requirement.key}`,
      };
    }

    if (!contextValueMatches(requirement.key, actual, requirement.value)) {
      return {
        ok: false,
        matchedPreferCount: 0,
        explanation: `required context mismatch for ${requirement.key}: ${actual} != ${requirement.value}`,
      };
    }

    explanations.push(`required ${requirement.key}=${requirement.value}`);
  }

  let matchedPreferCount = 0;

  for (const preference of prefer) {
    const actual = (queryContext as Record<string, unknown>)[preference.key];
    if (contextValueMatches(preference.key, actual, preference.value)) {
      matchedPreferCount += 1;
      explanations.push(`preferred ${preference.key}=${preference.value}`);
    }
  }

  return {
    ok: true,
    matchedPreferCount,
    explanation: explanations.join(", ") || "no context constraints",
  };
}

function allowsFuzzyAliasMatching(alias: AliasSchemaJson, queryContext: QueryContext): boolean {
  return !(
    (queryContext as Record<string, unknown>).kind === "weapon" &&
    alias.alias_kind === "guide_name" &&
    alias.candidate_entity_id.startsWith("shared.weapon.")
  );
}

function scoreAlias(
  alias: AliasSchemaJson,
  query: string,
  normalizedQuery: string,
  queryContext: QueryContext,
): ScoredAlias | null {
  const context = contextMatches(alias, queryContext);
  if (!context.ok) {
    return null;
  }

  const exactText = alias.text === query;
  const normalizedExact = alias.normalized_text === normalizedQuery;

  if (alias.match_mode === "exact_only" && !exactText && !normalizedExact) {
    return null;
  }

  let matchType = "fuzzy_alias";
  let score = alias.rank_weight;

  if (exactText) {
    matchType = "exact_alias";
    score += 1000;
  } else if (normalizedExact) {
    matchType = "normalized_alias";
    score += 800;
  } else {
    if (!allowsFuzzyAliasMatching(alias, queryContext)) {
      return null;
    }

    const queryTokens = extractMeaningfulTokens(query);
    const aliasTokens = extractMeaningfulTokens(alias.text);

    if (queryTokens.size === 0 || aliasTokens.size === 0) {
      return null;
    }

    const overlap = [...queryTokens].filter((token) => aliasTokens.has(token)).length;
    const union = new Set([...queryTokens, ...aliasTokens]).size;
    const overlapRatio = overlap / union;

    if (overlap === 0) {
      return null;
    }

    if (overlap < 2 && overlapRatio < 0.6) {
      return null;
    }

    score += Math.round(overlapRatio * 100);
  }

  score += context.matchedPreferCount * 25;

  return {
    alias,
    score,
    matchType,
    contextExplanation: context.explanation,
  };
}

function confidenceForCandidate(
  candidate: { matchType: string; alias?: AliasSchemaJson; score: number },
  entity: EntityBaseSchemaJson | null,
): string {
  if (candidate.matchType === "exact_canonical_id") {
    return "high";
  }

  if (candidate.matchType === "exact_alias") {
    return candidate.alias!.confidence;
  }

  if (candidate.matchType === "normalized_alias") {
    return candidate.alias!.confidence === "low" ? "low" : "medium";
  }

  if ((entity as Record<string, unknown> | null)?.status === "partially_resolved") {
    return "low";
  }

  return candidate.score >= 200 ? "medium" : "low";
}

function warningsFor(entity: EntityBaseSchemaJson): string[] {
  const warnings: string[] = [];

  if (entity.kind === "name_family") {
    warnings.push("resolved_to_name_family");
  }

  if ((entity as any).status === "partially_resolved") {
    warnings.push("partially_resolved_entity");
  }

  return warnings;
}

function collectEvidenceForEntity(
  entity: EntityBaseSchemaJson,
  index: GroundTruthIndex,
): EvidenceSchemaJson[] {
  return index.evidence.filter((record) => {
    if (record.subject_type === "entity" && record.subject_id === entity.id) {
      return true;
    }

    if (record.value_type === "entity_id" && record.value === entity.id) {
      return true;
    }

    if (record.subject_type !== "edge") {
      return false;
    }

    const edge = index.edges.find((candidate) => candidate.id === record.subject_id);
    return edge?.from_entity_id === entity.id || edge?.to_entity_id === entity.id;
  });
}

function collectRefsForEntity(entity: EntityBaseSchemaJson, evidence: EvidenceSchemaJson[]): Ref[] {
  const refs: Ref[] = [...(entity as { refs: Ref[] }).refs];

  for (const record of evidence) {
    const appliesToEntity =
      (record.subject_type === "entity" && record.subject_id === entity.id) ||
      (record.subject_type === "edge" && record.value === entity.id);

    if (!appliesToEntity) {
      continue;
    }

    for (const ref of record.refs) {
      if (!refs.some((existing) => existing.path === ref.path && existing.line === ref.line)) {
        refs.push(ref);
      }
    }
  }

  return refs;
}

// The game reuses talent names across classes ("Bloodlust" is an Arbites and a
// Sister Novitiate talent), and the synthetic ui_name aliases carry no context,
// so a query that names a class must not land on another class's entity.
function belongsToOtherClass(entity: EntityBaseSchemaJson, queryContext: QueryContext): boolean {
  return (
    queryContext.class != null &&
    entity.domain !== "shared" &&
    !contextValueMatches("class", queryContext.class, entity.domain)
  );
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

async function resolveQuery(
  query: string,
  queryContext: unknown,
  _options: Record<string, unknown> = {},
): Promise<ResolveResult> {
  return resolveQueryWithIndex(query, queryContext, await getIndex());
}

async function resolveQueryWithIndex(
  query: string,
  queryContext: unknown,
  index: GroundTruthIndex,
): Promise<ResolveResult> {
  const safeQueryContext = assertAllowedQueryContext(queryContext);
  const entitiesById = new Map<string, EntityBaseSchemaJson>(
    index.entities.map((entity) => [entity.id, entity]),
  );

  if (entitiesById.has(query)) {
    const entity = entitiesById.get(query)!;
    return {
      query,
      query_context: safeQueryContext,
      resolution_state: "resolved",
      resolved_entity_id: entity.id,
      proposed_entity_id: null,
      entity,
      proposed_entity: null,
      match_type: "exact_canonical_id",
      score: 10_000,
      score_margin: 10_000,
      confidence: "high",
      why_this_match: "Exact canonical entity id match.",
      candidate_trace: [
        {
          entity_id: entity.id,
          score: 10_000,
          match_type: "exact_canonical_id",
          context_match_explanation: "canonical id lookup bypassed alias scoring",
        },
      ],
      refs: collectRefsForEntity(entity, index.evidence),
      supporting_evidence: collectEvidenceForEntity(entity, index),
      warnings: warningsFor(entity),
    };
  }

  function rankAliasCandidates(candidateQuery: string): RankedCandidate[] {
    const bestByEntity = new Map<string, ScoredAlias>();
    const normalizedCandidateQuery = normalizeText(candidateQuery);

    for (const alias of index.aliases) {
      const entity = entitiesById.get(alias.candidate_entity_id);
      if (entity == null || belongsToOtherClass(entity, safeQueryContext)) {
        continue;
      }

      const candidate = scoreAlias(alias, candidateQuery, normalizedCandidateQuery, safeQueryContext);
      if (!candidate) {
        continue;
      }

      const existing = bestByEntity.get(alias.candidate_entity_id);
      if (!existing || candidate.score > existing.score) {
        bestByEntity.set(alias.candidate_entity_id, candidate);
      }
    }

    return [...bestByEntity.entries()]
      .map(([entityId, candidate]) => ({
        entity_id: entityId,
        entity: entitiesById.get(entityId) ?? null,
        score: candidate.score,
        match_type: candidate.matchType,
        context_match_explanation: candidate.contextExplanation,
        alias: candidate.alias,
      }))
      // A tie (a talent and its buff share an internal name) goes to the queried kind.
      .sort(
        (left, right) =>
          right.score - left.score ||
          Number(right.entity?.kind === safeQueryContext.kind) - Number(left.entity?.kind === safeQueryContext.kind) ||
          left.entity_id.localeCompare(right.entity_id),
      );
  }

  let ranked = rankAliasCandidates(query);
  const templateBasename = ranked.length === 0 ? extractTemplateBasename(query) : null;

  if (ranked.length === 0 && templateBasename != null && templateBasename !== query) {
    ranked = rankAliasCandidates(templateBasename);
  }

  if (ranked.length === 0) {
    return {
      query,
      query_context: safeQueryContext,
      resolution_state: "unresolved",
      resolved_entity_id: null,
      proposed_entity_id: null,
      entity: null,
      proposed_entity: null,
      match_type: "none",
      score: 0,
      score_margin: 0,
      confidence: "low",
      why_this_match: "No canonical id or alias candidate matched the query.",
      candidate_trace: [],
      refs: [],
      supporting_evidence: [],
      warnings: [],
    };
  }

  const [best, second] = ranked;
  const scoreMargin = best.score - (second?.score ?? 0);
  const confidence = confidenceForCandidate(
    {
      matchType: best.match_type,
      alias: best.alias,
      score: best.score,
    },
    best.entity,
  );
  const warnings = warningsFor(best.entity!);

  let resolutionState = "resolved";
  let resolvedEntityId: string | null = best.entity_id;
  let proposedEntityId: string | null = null;

  if (
    best.match_type === "fuzzy_alias" &&
    (best.score < 120 || scoreMargin < 20)
  ) {
    resolutionState = best.score >= 80 ? "ambiguous" : "unresolved";
  }

  if (resolutionState === "ambiguous") {
    resolvedEntityId = null;
    proposedEntityId = best.entity_id;
  } else if (resolutionState === "unresolved") {
    resolvedEntityId = null;
  }

  return {
    query,
    query_context: safeQueryContext,
    resolution_state: resolutionState,
    resolved_entity_id: resolvedEntityId,
    proposed_entity_id: proposedEntityId,
    entity: resolvedEntityId ? best.entity : null,
    proposed_entity: proposedEntityId ? best.entity : null,
    match_type: best.match_type,
    score: best.score,
    score_margin: scoreMargin,
    confidence,
    why_this_match: `Best candidate ${best.entity_id} via ${best.alias.text} (${best.match_type}); ${best.context_match_explanation}.${templateBasename != null && ranked.length > 0 ? ` Template basename fallback: ${templateBasename}.` : ""}`,
    candidate_trace: ranked.slice(0, 5).map((candidate) => ({
      entity_id: candidate.entity_id,
      score: candidate.score,
      match_type: candidate.match_type,
      context_match_explanation: candidate.context_match_explanation,
    })),
    refs: collectRefsForEntity(best.entity!, index.evidence),
    supporting_evidence: collectEvidenceForEntity(best.entity!, index),
    warnings,
  };
}

export { resolveQuery, resolveQueryWithIndex };
