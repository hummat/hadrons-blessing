// Keystone status of Games Lantern talent slugs, read from the talent tree layout.
// A tree node with `type = "keystone"` in scripts/ui/views/talent_builder_view/layouts/<archetype>_tree.lua
// is a keystone; the tree_node entities in data/ground-truth/entities/<domain>_tree.json carry
// that type as attributes.tree_type. Its GL slug comes from the talent's ui_name and aliases.

import { basename } from "node:path";
import { ALIASES_ROOT, ENTITIES_ROOT, listJsonFiles, loadJsonFile } from "./load.js";
import { normalizeText } from "./normalize.js";

interface EntityRecord {
  id: string;
  kind: string;
  domain: string;
  internal_name: string;
  ui_name?: string | null;
  attributes?: { tree_type?: string; talent_internal_name?: string };
}

interface AliasRecord {
  text: string;
  candidate_entity_id: string;
}

const TREE_FILE_SUFFIX = "_tree.json";

let _keystoneSlugsByDomain: Map<string, Set<string>> | null = null;

/** Games Lantern talent slug for a display name: "Marksman's Focus" -> "marksmans-focus". */
export function glTalentSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function loadKeystoneSlugsByDomain(): Map<string, Set<string>> {
  if (_keystoneSlugsByDomain) return _keystoneSlugsByDomain;

  const namesByEntityId = new Map<string, Set<string>>();
  const keystoneEntityIdsByDomain = new Map<string, string[]>();

  for (const treePath of listJsonFiles(ENTITIES_ROOT).filter((path) => path.endsWith(TREE_FILE_SUFFIX))) {
    const domain = basename(treePath).slice(0, -TREE_FILE_SUFFIX.length);
    const keystoneTalents = new Set(
      (loadJsonFile(treePath) as EntityRecord[])
        .filter((node) => node.attributes?.tree_type === "keystone" && node.attributes.talent_internal_name)
        .map((node) => node.attributes!.talent_internal_name!),
    );
    const ids: string[] = [];
    for (const entity of loadJsonFile(treePath.replace(TREE_FILE_SUFFIX, ".json")) as EntityRecord[]) {
      if (entity.kind === "tree_node" || !keystoneTalents.has(entity.internal_name)) continue;
      ids.push(entity.id);
      namesByEntityId.set(entity.id, new Set(entity.ui_name ? [entity.ui_name] : []));
    }
    keystoneEntityIdsByDomain.set(domain, ids);
  }

  for (const aliasPath of listJsonFiles(ALIASES_ROOT)) {
    for (const alias of loadJsonFile(aliasPath) as AliasRecord[]) {
      namesByEntityId.get(alias.candidate_entity_id)?.add(alias.text);
    }
  }

  _keystoneSlugsByDomain = new Map(
    [...keystoneEntityIdsByDomain].map(([domain, ids]) => [
      domain,
      new Set(ids.flatMap((id) => [...namesByEntityId.get(id)!].map(glTalentSlug))),
    ]),
  );
  return _keystoneSlugsByDomain;
}

/** Whether a GL talent slug names a keystone node in the class's talent tree ("hive scum" -> hive_scum). */
export function isKeystoneSlug(className: string, slug: string): boolean {
  return loadKeystoneSlugsByDomain().get(normalizeText(className).replace(/ /g, "_"))?.has(slug) ?? false;
}
