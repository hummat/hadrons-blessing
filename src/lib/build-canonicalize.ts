import { ENTITIES_ROOT, listJsonFiles, loadJsonFile } from "./load.js";
import { pickTraitByValueRange } from "./perk-tiers.js";
import { blessingFamilyForWeapon, weaponAcceptsBlessingFamily } from "./blessing-pool.js";
import { classifyKnownUnresolved as defaultClassifyKnownUnresolved } from "./non-canonical.js";
import { resolveQuery as defaultResolveQuery } from "./resolve.js";
import type { ResolveResult } from "./resolve.js";
import { assertValidCanonicalBuild } from "./build-shape.js";
import { classifySelectedNodes, extractDescriptionSelections } from "./build-classification.js";
import { BUILD_CLASSIFICATION_REGISTRY, registryForClass } from "./build-classification-registry.js";
import type { SlotClassification } from "./build-classification-registry.js";
import { parsePerkString } from "./score-build.js";
import { resolveClassDomain } from "./class-domain.js";
import { entityKindFromAssetUrl, internalNameFromScrapedNode } from "./gl-class-tree-labels.js";
import type { KnownUnresolvedSchemaJson } from "../generated/schema-types.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface Selection {
  raw_label: string;
  canonical_entity_id: string | null;
  resolution_status: string;
  value?: PerkValue | null;
}

interface PerkValue {
  min: number;
  max: number;
  unit: string;
}

interface CanonicalWeapon {
  slot: string;
  name: Selection;
  perks: Selection[];
  blessings: Selection[];
}

interface CanonicalCurio {
  name: Selection;
  perks: Selection[];
}

interface Provenance {
  source_kind: string;
  source_url: string;
  author: string;
  scraped_at: string;
}

export interface CanonicalBuild {
  schema_version: number;
  title: string;
  class: Selection;
  provenance: Provenance;
  ability: Selection;
  blitz: Selection;
  aura: Selection;
  keystone: Selection | null;
  talents: Selection[];
  weapons: CanonicalWeapon[];
  curios: CanonicalCurio[];
}

type ClassRegistry = Record<string, SlotClassification>;

type ResolveQueryFn = (text: string, queryContext: unknown) => Promise<ResolveResult>;
type ClassifyKnownUnresolvedFn = (text: string, queryContext: unknown) => KnownUnresolvedSchemaJson | null;

interface CanonicalizeDeps {
  resolveQuery?: ResolveQueryFn;
  classifyKnownUnresolved?: ClassifyKnownUnresolvedFn;
  value?: PerkValue | null;
  provenance?: Partial<Provenance>;
  scrapedAt?: string;
  classificationRegistry?: Record<string, ClassRegistry>;
  classifySlugRole?: ((slug: string, node: Record<string, unknown>) => SlotClassification | null) | null;
}

interface RawBuild {
  class?: string;
  title?: string;
  url?: string;
  author?: string;
  description?: string;
  source_kind?: string;
  dumped_at?: string;
  class_selections?: Record<string, string | null>;
  talents?: { active?: Array<{ slug?: string; name?: string; icon?: string; frame?: string; [key: string]: unknown }> };
  weapons?: Array<{
    name?: string;
    perks?: string[];
    blessings?: Array<string | { name?: string; description?: string }>;
    [key: string]: unknown;
    template_id?: string;
  }>;
  curios?: Array<{
    name?: string;
    perks?: string[];
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const PRESENTATION_MARKUP_RE = /\{#.*?\}/g;

let _entityRecords: Array<Record<string, unknown>> | null = null;

function entityRecords(): Array<Record<string, unknown>> {
  _entityRecords ??= listJsonFiles(ENTITIES_ROOT).flatMap((path) => loadJsonFile(path) as Array<Record<string, unknown>>);
  return _entityRecords;
}

/** Weapon perk and curio trait entities, the pool a labelled value picks its trait from. */
function traitEntities(): Array<Record<string, unknown>> {
  return entityRecords().filter((entity) => entity.kind === "weapon_perk" || entity.kind === "gadget_trait");
}

/**
 * The base talent an archetype puts in a slot the tree leaves empty. Sister Novitiate has no aura
 * node (the archetype grants `dauntless_aura_base_02`), and a faith-act slot without a chosen act
 * holds the archetype's dummy ability pool.
 */
function baseSlotSelection(classEntityId: string | null, slot: "ability" | "blitz" | "aura"): Selection | null {
  const domain = resolveClassDomain(classEntityId);
  const base = domain == null
    ? undefined
    : entityRecords().find((entity) => {
      const attributes = entity.attributes as Record<string, unknown> | undefined;
      return entity.domain === domain && attributes?.base_talent === true && attributes.coverage_slot === slot;
    });
  if (base == null) {
    return null;
  }

  return {
    raw_label: String(base.ui_name ?? base.internal_name),
    canonical_entity_id: String(base.id),
    resolution_status: "resolved",
  };
}

type ScrapedNode = { name: string; icon?: string; frame?: string };

/**
 * A GL tree node as a selection. GL draws each node with the game's icon, named after the talent and
 * filed under its tree type (`.../talents/<archetype>/<type>/<talent>.webp`), so the icon names the
 * entity outright; the display name is resolved only when the icon names no known entity.
 */
async function nodeSelection(
  node: ScrapedNode,
  queryContext: Record<string, unknown>,
  classEntityId: string | null,
  deps: CanonicalizeDeps,
): Promise<Selection> {
  const internalName = internalNameFromScrapedNode(node);
  const kind = entityKindFromAssetUrl(node.icon);
  const domain = resolveClassDomain(classEntityId);
  const iconEntityId = internalName && kind && domain ? `${domain}.${kind}.${internalName}` : null;
  if (iconEntityId != null && entityRecords().some((entity) => entity.id === iconEntityId)) {
    return {
      raw_label: sanitizeRawLabel(node.name) || internalName!,
      canonical_entity_id: iconEntityId,
      resolution_status: "resolved",
    };
  }

  return toSelection(node.name, queryContext, deps);
}

function inferredWeaponFamily(entityId: string | null | undefined): string | null {
  const internalName = entityId?.split(".").pop() ?? null;
  if (internalName == null) {
    return null;
  }

  return internalName.replace(/_m\d+$/, "");
}

function valueUnitFromRawLabel(rawLabel: string): string {
  return rawLabel.includes("%") ? "percent" : "flat";
}

function placeholderSelection(rawLabel: string): Selection {
  return {
    raw_label: rawLabel,
    canonical_entity_id: null,
    resolution_status: "unresolved",
  };
}

function sanitizeRawLabel(rawLabel: unknown): string {
  return String(rawLabel ?? "")
    .replace(PRESENTATION_MARKUP_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function fallbackResolveQueries(text: string, queryContext: Record<string, unknown>): string[] {
  const queries = [text];
  const kind = typeof queryContext.kind === "string" ? queryContext.kind : "";

  if (kind === "weapon_perk" || kind === "gadget_trait") {
    const parsed = parsePerkString(text);
    if (parsed?.name && parsed.name !== text) {
      queries.push(parsed.name);
    }
  }

  return [...new Set(queries.filter((query) => query.length > 0))];
}

async function resolveSelectionFromQueries(
  rawLabel: string,
  queries: string[],
  queryContext: Record<string, unknown>,
  deps: CanonicalizeDeps = {},
): Promise<Selection> {
  const {
    resolveQuery = defaultResolveQuery,
    classifyKnownUnresolved = defaultClassifyKnownUnresolved,
    value = null,
  } = deps;

  for (const query of [...new Set(queries.map(sanitizeRawLabel).filter((entry) => entry.length > 0))]) {
    const result = await resolveQuery(query, queryContext);

    if (result.resolution_state === "resolved" && result.resolved_entity_id) {
      return {
        raw_label: rawLabel,
        canonical_entity_id: value == null || result.entity == null
          ? result.resolved_entity_id
          : pickTraitByValueRange(result.entity, value, traitEntities()),
        resolution_status: "resolved",
        ...(value == null ? {} : { value }),
      };
    }
  }

  const nonCanonicalRecord = classifyKnownUnresolved(rawLabel, queryContext);
  if (nonCanonicalRecord) {
    return {
      raw_label: rawLabel,
      canonical_entity_id: null,
      resolution_status: "non_canonical",
      ...(value == null ? {} : { value }),
    };
  }

  return {
    raw_label: rawLabel,
    canonical_entity_id: null,
    resolution_status: "unresolved",
    ...(value == null ? {} : { value }),
  };
}

async function toSelection(
  rawLabel: unknown,
  queryContext: Record<string, unknown>,
  deps: CanonicalizeDeps = {},
): Promise<Selection> {
  const text = sanitizeRawLabel(rawLabel);

  if (text.length === 0) {
    return placeholderSelection("Unknown");
  }

  return resolveSelectionFromQueries(text, fallbackResolveQueries(text, queryContext), queryContext, deps);
}

async function canonicalizeBlessings(
  rawBlessings: Array<string | { name?: string; [key: string]: unknown }> | undefined,
  queryContext: Record<string, unknown>,
  deps: CanonicalizeDeps = {},
  weaponEntityId: string | null = null,
): Promise<Selection[]> {
  const selections: Selection[] = [];
  const resolveQuery = deps.resolveQuery ?? defaultResolveQuery;

  for (const blessing of rawBlessings ?? []) {
    const label = typeof blessing === "string" ? blessing : (blessing as { name?: string })?.name;
    const selection = await toSelection(label, queryContext, deps);
    if (
      selection.resolution_status === "resolved"
      && !selection.canonical_entity_id!.startsWith("shared.name_family.blessing.")
    ) {
      selection.resolution_status = "unresolved";
      selection.canonical_entity_id = null;
    }
    if (
      selection.resolution_status === "resolved"
      && weaponEntityId != null
      && !weaponAcceptsBlessingFamily(weaponEntityId, selection.canonical_entity_id!)
    ) {
      // The label's best family is not on this weapon: take the family the weapon pools.
      const candidates = (await resolveQuery(sanitizeRawLabel(label), queryContext)).candidate_trace ?? [];
      selection.canonical_entity_id = blessingFamilyForWeapon(
        weaponEntityId,
        selection.canonical_entity_id!,
        candidates.map((candidate) => candidate.entity_id),
      );
    }
    selections.push(selection);
  }

  return selections;
}

async function canonicalizePerks(
  rawPerks: string[] | undefined,
  queryContext: Record<string, unknown>,
  deps: CanonicalizeDeps = {},
): Promise<Selection[]> {
  const selections: Selection[] = [];

  for (const perk of rawPerks ?? []) {
    const cleanPerk = sanitizeRawLabel(perk);
    const parsed = parsePerkString(cleanPerk);
    const value: PerkValue | null = parsed == null
      ? null
      : {
        min: parsed.min,
        max: parsed.max,
        unit: valueUnitFromRawLabel(cleanPerk),
      };

    selections.push(await toSelection(perk, queryContext, {
      ...deps,
      value,
    }));
  }

  return selections;
}

async function canonicalizeWeapon(
  rawWeapon: { name?: string; display_name?: string; template_id?: string; perks?: string[]; blessings?: Array<string | { name?: string; description?: string }> },
  slot: string,
  deps: CanonicalizeDeps = {},
): Promise<CanonicalWeapon> {
  const displayName = sanitizeRawLabel(rawWeapon.display_name);
  const internalName = sanitizeRawLabel(rawWeapon.name);
  const rawLabel = displayName || internalName;
  // GL names its weapon art after the weapon template, which names the entity outright.
  const templateEntityId = rawWeapon.template_id ? `shared.weapon.${rawWeapon.template_id}` : null;
  const nameSelection = rawLabel.length === 0
    ? placeholderSelection("Unknown")
    : templateEntityId != null && entityRecords().some((entity) => entity.id === templateEntityId)
      ? { raw_label: rawLabel, canonical_entity_id: templateEntityId, resolution_status: "resolved" }
      : await resolveSelectionFromQueries(
        rawLabel,
        [
          ...fallbackResolveQueries(rawLabel, { kind: "weapon", slot }),
          ...(internalName.length > 0 && internalName !== rawLabel ? [internalName] : []),
        ],
        { kind: "weapon", slot },
        deps,
      );
  const weaponFamily = inferredWeaponFamily(nameSelection.canonical_entity_id);

  return {
    slot,
    name: nameSelection,
    perks: await canonicalizePerks(rawWeapon.perks, { kind: "weapon_perk", slot }, deps),
    blessings: await canonicalizeBlessings(rawWeapon.blessings, {
      kind: "weapon_trait",
      slot,
      ...(weaponFamily == null ? {} : { weapon_family: weaponFamily }),
    }, deps, nameSelection.canonical_entity_id),
  };
}

async function canonicalizeCurio(
  rawCurio: { name?: string; perks?: string[] },
  className: string,
  deps: CanonicalizeDeps = {},
): Promise<CanonicalCurio> {
  return {
    name: await toSelection(rawCurio.name, {
      kind: "gadget_item",
      class: className,
      slot: "curio",
    }, deps),
    perks: await canonicalizePerks(rawCurio.perks, {
      kind: "gadget_trait",
      slot: "curio",
    }, deps),
  };
}

function classifyBuildNodes(rawBuild: RawBuild, deps: CanonicalizeDeps = {}): Record<string, unknown> {
  const {
    classificationRegistry = BUILD_CLASSIFICATION_REGISTRY,
    classifySlugRole = null,
  } = deps;
  const classRegistry = registryForClass(rawBuild.class, classificationRegistry as Record<string, Record<string, SlotClassification>>);
  const descriptionSelections = extractDescriptionSelections(rawBuild?.description ?? "");
  const hasDescriptionFallback = Object.values(descriptionSelections).some((value) => value != null);
  const selectedNodes = rawBuild?.talents?.active ?? [];
  const preserveUnclassifiedAsTalents = selectedNodes.length > 0;

  return classifySelectedNodes(selectedNodes, {
    className: rawBuild.class,
    description: rawBuild?.description ?? "",
    explicitSelections: rawBuild?.class_selections ?? null,
    preserveUnclassifiedAsTalents,
    classificationRegistry: classificationRegistry as Record<string, Record<string, SlotClassification>>,
    ...(classifySlugRole == null ? {} : { classifySlugRole }),
  }) as any;
}

async function canonicalizeScrapedBuild(rawBuild: RawBuild, deps: CanonicalizeDeps = {}): Promise<CanonicalBuild> {
  const classified = classifyBuildNodes(rawBuild, deps) as {
    ability: ScrapedNode | null;
    blitz: ScrapedNode | null;
    aura: ScrapedNode | null;
    keystone: ScrapedNode | null;
    talents: ScrapedNode[];
  };
  const className = String(rawBuild.class ?? "").trim().toLowerCase();
  const rawSourceKind = String(rawBuild.source_kind ?? "").trim();
  const rawDumpedAt = String(rawBuild.dumped_at ?? "").trim();
  const sourceKind = deps.provenance?.source_kind ?? (rawSourceKind || "gameslantern");
  const scrapedAt = deps.provenance?.scraped_at ?? (rawDumpedAt || deps.scrapedAt || new Date().toISOString());
  const provenance: Provenance = {
    source_kind: sourceKind,
    source_url: deps.provenance?.source_url ?? String(rawBuild.url ?? "").trim(),
    author: deps.provenance?.author ?? (String(rawBuild.author ?? "").trim() || "unknown"),
    scraped_at: scrapedAt,
  };

  const classSelection = await toSelection(className, { kind: "class", class: className }, deps);
  const classEntityId = classSelection.canonical_entity_id;
  const build: CanonicalBuild = {
    schema_version: 1,
    title: String(rawBuild.title ?? "").trim() || "Untitled Build",
    class: classSelection,
    provenance,
    ability: classified.ability
      ? await nodeSelection(classified.ability, { kind: "ability", class: className }, classEntityId, deps)
      : baseSlotSelection(classEntityId, "ability") ?? placeholderSelection("Unknown ability"),
    blitz: classified.blitz
      ? await nodeSelection(classified.blitz, { kind: "blitz", class: className }, classEntityId, deps)
      : baseSlotSelection(classEntityId, "blitz") ?? placeholderSelection("Unknown blitz"),
    aura: classified.aura
      ? await nodeSelection(classified.aura, { kind: "aura", class: className }, classEntityId, deps)
      : baseSlotSelection(classEntityId, "aura") ?? placeholderSelection("Unknown aura"),
    keystone: classified.keystone
      ? await nodeSelection(classified.keystone, { kind: "keystone", class: className }, classEntityId, deps)
      : null,
    talents: [],
    weapons: [],
    curios: [],
  };

  for (const node of classified.talents) {
    build.talents.push(await nodeSelection(node, { kind: "talent", class: className }, classEntityId, deps));
  }

  const rawWeapons = rawBuild.weapons ?? [];
  for (const [index, weapon] of rawWeapons.entries()) {
    build.weapons.push(await canonicalizeWeapon(weapon, index === 0 ? "melee" : "ranged", deps));
  }

  for (const curio of rawBuild.curios ?? []) {
    build.curios.push(await canonicalizeCurio(curio, className, deps));
  }

  assertValidCanonicalBuild(build);
  return build;
}

async function canonicalizeBuildFile(inputPath: string, deps: CanonicalizeDeps = {}): Promise<CanonicalBuild> {
  const rawBuild = loadJsonFile(inputPath) as RawBuild;
  return canonicalizeScrapedBuild(rawBuild, deps);
}

export {
  canonicalizeBlessings,
  canonicalizeBuildFile,
  canonicalizeCurio,
  canonicalizePerks,
  canonicalizeScrapedBuild,
  canonicalizeWeapon,
  classifyBuildNodes,
  toSelection,
};
