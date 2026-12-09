import { basename } from "node:path";
import { normalizeText } from "./normalize.js";
import { classifySlugRole, normalizeClassName } from "./build-classification-registry.js";
import { ENTITIES_ROOT, listJsonFiles, loadJsonFile } from "./load.js";

export interface ScrapedTalentNode {
  slug?: string;
  name?: string;
  icon?: string;
  frame?: string;
}

export interface GlClassTreeLabelEntry {
  class: string;
  kind: "ability" | "blitz" | "aura" | "keystone" | "talent";
  internal_name: string;
  entity_id: string;
  display_name: string;
  normalized_text: string;
  source_url: string;
  asset_url: string;
  slug: string;
}

function isFrameAsset(url: string): boolean {
  return url.includes("/images/sites/darktide/talents/frames/");
}

export function entityKindFromAssetUrl(url: string | undefined): "ability" | "aura" | "keystone" | "talent" | "talent_modifier" | null {
  if (!url || isFrameAsset(url)) {
    return null;
  }

  if (url.includes("/ability/") || url.includes("/tactical/") || url.includes("/ability_choice/")) {
    return "ability";
  }

  if (url.includes("/aura/")) {
    return "aura";
  }

  if (url.includes("/keystone/")) {
    return "keystone";
  }

  if (url.includes("/ability_modifier/") || url.includes("/tactical_modifier/") || url.includes("/keystone_modifier/") || url.includes("/ability_choice_modifier/")) {
    return "talent_modifier";
  }

  // Hive Scum stimm tree nodes are talents too (`broker/broker_stimm/broker_stimm_celerity_1.webp`).
  if (url.includes("/default/") || url.includes("/broker_stimm/")) {
    return "talent";
  }

  return null;
}

function resolverKindFromAssetUrl(url: string | undefined): "ability" | "blitz" | "aura" | "keystone" | "talent" | null {
  if (!url || isFrameAsset(url)) {
    return null;
  }

  // Sister Novitiate faith acts (ability_choice) fill either slot; the registry defaults them to ability.
  if (url.includes("/ability/") || url.includes("/ability_choice/")) {
    return "ability";
  }

  if (url.includes("/tactical/")) {
    return "blitz";
  }

  if (url.includes("/aura/")) {
    return "aura";
  }

  if (url.includes("/keystone/")) {
    return "keystone";
  }

  if (url.includes("/ability_modifier/") || url.includes("/tactical_modifier/") || url.includes("/keystone_modifier/") || url.includes("/ability_choice_modifier/") || url.includes("/default/") || url.includes("/broker_stimm/")) {
    return "talent";
  }

  return null;
}

function resolverKindFromSlot(
  slot: "ability" | "blitz" | "aura" | "keystone" | "talents",
): "ability" | "blitz" | "aura" | "keystone" | "talent" {
  return slot === "talents" ? "talent" : slot;
}

export function internalNameFromScrapedNode(node: ScrapedTalentNode): string | null {
  const candidate = node.icon && !isFrameAsset(node.icon) ? node.icon : node.frame;
  if (!candidate || isFrameAsset(candidate)) {
    return null;
  }

  return basename(candidate).replace(/\.webp$/, "");
}

const CLASS_SIDE_KINDS: Record<string, true> = { ability: true, aura: true, keystone: true, talent: true, talent_modifier: true };
let classSideEntityIds: Map<string, string[]> | null = null;

/** Class-side entity ids keyed by `<domain>.<internal_name>`. */
function classSideEntityIdsByName(): Map<string, string[]> {
  if (classSideEntityIds == null) {
    classSideEntityIds = new Map();
    for (const path of listJsonFiles(ENTITIES_ROOT)) {
      for (const entity of loadJsonFile(path) as Array<{ id: string; kind: string; domain: string; internal_name: string }>) {
        if (!CLASS_SIDE_KINDS[entity.kind]) continue;
        const key = `${entity.domain}.${entity.internal_name}`;
        classSideEntityIds.set(key, [...(classSideEntityIds.get(key) ?? []), entity.id]);
      }
    }
  }
  return classSideEntityIds;
}

/**
 * The class-side entity a GL tree node's icon names, or null when it names none. GL files each icon
 * under the node type of its own tree export, which lags the game: 1.13 made some talents talent
 * modifiers that GL still files under `default/` (`veteran/default/veteran_extra_grenade.webp` is
 * `veteran.talent_modifier.veteran_extra_grenade`). The folder's kind only picks between entities
 * sharing the internal name.
 */
export function iconEntityId(domain: string, node: ScrapedTalentNode): string | null {
  const internalName = internalNameFromScrapedNode(node);
  if (internalName == null) return null;
  const ids = classSideEntityIdsByName().get(`${domain}.${internalName}`) ?? [];
  const folderKind = entityKindFromAssetUrl(node.icon && !isFrameAsset(node.icon) ? node.icon : node.frame);
  const folderId = `${domain}.${folderKind}.${internalName}`;
  if (ids.includes(folderId)) return folderId;
  return ids.length === 1 ? ids[0] : null;
}

export function buildClassSideAliasRecord(entry: {
  class: string;
  kind: string;
  display_name: string;
  normalized_text: string;
  entity_id: string;
}) {
  return {
    text: entry.display_name,
    normalized_text: entry.normalized_text,
    candidate_entity_id: entry.entity_id,
    alias_kind: "gameslantern_name",
    match_mode: "fuzzy_allowed",
    provenance: "gl-class-tree",
    confidence: "high",
    context_constraints: {
      require_all: [
        { key: "class", value: entry.class },
        { key: "kind", value: entry.kind },
      ],
      prefer: [],
    },
    rank_weight: 120,
    notes: "",
  };
}

export function normalizedClassDomain(className: string): string {
  return normalizeClassName(className).replace(/\s+/g, "_");
}

export function dedupeGlClassTreeLabelEntries(entries: GlClassTreeLabelEntry[]) {
  const deduped = new Map<string, GlClassTreeLabelEntry>();

  for (const entry of entries) {
    const key = `${entry.class}|${entry.kind}|${entry.entity_id}|${entry.display_name}`;
    deduped.set(key, entry);
  }

  return [...deduped.values()].sort((a, b) =>
    a.class.localeCompare(b.class)
    || a.kind.localeCompare(b.kind)
    || a.display_name.localeCompare(b.display_name)
    || a.entity_id.localeCompare(b.entity_id),
  );
}

export function buildGlClassTreeLabelEntry(
  className: string,
  node: ScrapedTalentNode,
  sourceUrl: string,
): GlClassTreeLabelEntry | null {
  const assetUrl = node.icon && !isFrameAsset(node.icon) ? node.icon : node.frame;
  const entityKind = entityKindFromAssetUrl(assetUrl);
  const registryRole = node.slug ? classifySlugRole(className, node.slug) : null;
  const kind = registryRole ? resolverKindFromSlot(registryRole.slot) : resolverKindFromAssetUrl(assetUrl);
  const internalName = internalNameFromScrapedNode(node);

  if (!kind || !entityKind || !internalName || !node.name) {
    return null;
  }

  const domain = normalizedClassDomain(className);
  return {
    class: domain,
    kind,
    internal_name: internalName,
    entity_id: iconEntityId(domain, node) ?? `${domain}.${entityKind}.${internalName}`,
    display_name: node.name,
    normalized_text: normalizeText(node.name),
    source_url: sourceUrl,
    asset_url: assetUrl!,
    slug: node.slug ?? "",
  };
}
