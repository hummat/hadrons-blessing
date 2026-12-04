import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runCliMain } from "../lib/cli.js";
import { buildClassSideAliasRecord } from "../lib/gl-class-tree-labels.js";
import { buildGlAliases } from "../lib/gl-alias-writer.js";
import { normalizeText } from "../lib/normalize.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRecord = Record<string, any>;

const __dirname = dirname(fileURLToPath(import.meta.url));

// Display names for weapons, weapon perks, curio traits and blessing families come from the
// localization dump (`npm run loc:apply`). This command only adds GL-derived names for blessing
// families the dump leaves unnamed, plus GL weapon names as aliases for matching GL builds.

const NAME_FAMILY_PREFIX = "shared.name_family.blessing.";

const TITLE_CASE_ARTICLES = new Set([
  "a", "an", "and", "at", "but", "by", "for", "in", "of", "on", "or", "the", "to", "vs",
]);

function titleCaseSlug(slug: string) {
  return slug
    .split("_")
    .map((word, i) => {
      if (i !== 0 && TITLE_CASE_ARTICLES.has(word)) return word;
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

function enrichBlessingNamesFromSlugs(entities: AnyRecord[], glBlessings: AnyRecord[]) {
  const glNames = new Set(glBlessings.map((b) => b.display_name.toLowerCase()));
  let count = 0;
  for (const entity of entities) {
    if (entity.kind !== "name_family") continue;
    if (entity.ui_name != null) continue;
    if (!entity.id.startsWith(NAME_FAMILY_PREFIX)) continue;
    const slug = entity.id.slice(NAME_FAMILY_PREFIX.length);
    const candidate = titleCaseSlug(slug);
    if (!glNames.has(candidate.toLowerCase())) continue;
    entity.ui_name = candidate;
    count++;
  }
  return count;
}

function generateWeaponAliases(mapping: AnyRecord[], entities: AnyRecord[]) {
  const entityByInternalName = new Map(entities.map((e) => [e.internal_name, e]));
  const aliases = [];
  for (const entry of mapping) {
    const entity = entityByInternalName.get(entry.template_id);
    if (!entity) continue;
    aliases.push({
      text: entry.gl_name,
      normalized_text: normalizeText(entry.gl_name),
      candidate_entity_id: entity.id,
      alias_kind: "gameslantern_name",
      match_mode: "fuzzy_allowed",
      provenance: "gl-catalog",
      confidence: "high",
      context_constraints: {
        require_all: [{ key: "slot", value: entity.attributes.slot }],
        prefer: [],
      },
      rank_weight: 120,
      notes: "",
    });
  }
  return aliases;
}

function mergeAliases(existingAliases: AnyRecord[], newAliases: AnyRecord[]) {
  const existingByEntity = new Map();
  for (let i = 0; i < existingAliases.length; i++) {
    const key = [
      existingAliases[i].candidate_entity_id,
      existingAliases[i].alias_kind,
      existingAliases[i].text,
    ].join("|");
    existingByEntity.set(key, i);
  }

  const merged = [...existingAliases];
  let added = 0;
  let updated = 0;
  for (const alias of newAliases) {
    const key = [
      alias.candidate_entity_id,
      alias.alias_kind,
      alias.text,
    ].join("|");
    const existingIndex = existingByEntity.get(key);
    if (existingIndex != null) {
      merged[existingIndex] = alias;
      updated++;
    } else {
      merged.push(alias);
      existingByEntity.set(key, merged.length - 1);
      added++;
    }
  }
  return { merged, added, updated };
}

function generateClassSideAliases(entries: AnyRecord[]) {
  return entries.map((entry) =>
    buildClassSideAliasRecord({
      class: entry.class,
      kind: entry.kind,
      display_name: entry.display_name,
      normalized_text: entry.normalized_text,
      entity_id: entry.entity_id,
    }),
  );
}

async function main() {
  const ENTITIES_ROOT = resolve(__dirname, "..", "..", "data", "ground-truth", "entities");
  const ALIASES_ROOT = resolve(__dirname, "..", "..", "data", "ground-truth", "aliases");

  const weaponsPath = resolve(ENTITIES_ROOT, "shared-weapons.json");
  const namesPath = resolve(ENTITIES_ROOT, "shared-names.json");
  const aliasesPath = resolve(ALIASES_ROOT, "shared-guides.json");

  const weaponEntities = JSON.parse(readFileSync(weaponsPath, "utf8"));
  const nameEntities = JSON.parse(readFileSync(namesPath, "utf8"));
  const existingAliases = JSON.parse(readFileSync(aliasesPath, "utf8"));

  let slugBlessingCount = 0;
  const glCatalogPath = resolve(__dirname, "..", "..", "data", "ground-truth", "generated", "gl-catalog.json");
  if (existsSync(glCatalogPath)) {
    const catalog = JSON.parse(readFileSync(glCatalogPath, "utf8"));
    slugBlessingCount = enrichBlessingNamesFromSlugs(nameEntities, catalog.blessings);
  } else {
    console.warn("Warning: gl-catalog.json not found, skipping slug-based blessing enrichment");
  }
  let allNewAliases: AnyRecord[] = [];

  const weaponMappingPath = resolve(__dirname, "..", "..", "data", "ground-truth", "weapon-name-mapping.json");
  if (existsSync(weaponMappingPath)) {
    const weaponMapping = JSON.parse(readFileSync(weaponMappingPath, "utf8"));
    const weaponAliases = generateWeaponAliases(weaponMapping, weaponEntities);
    allNewAliases = [...allNewAliases, ...weaponAliases];
    console.log(`Weapon aliases: ${weaponAliases.length} generated`);
  } else {
    console.warn("Warning: weapon-name-mapping.json not found, skipping weapon enrichment");
  }

  const glAliasCorpusPath = resolve(__dirname, "..", "..", "data", "ground-truth", "generated", "gl-alias-corpus.json");
  let generatedGlAliases: AnyRecord[] = [];
  let glAliasReview = null;
  if (existsSync(glAliasCorpusPath)) {
    const corpus = JSON.parse(readFileSync(glAliasCorpusPath, "utf8"));
    const result = await buildGlAliases({ corpus });
    generatedGlAliases = result.sharedAliases;
    glAliasReview = result.review;
    allNewAliases = [...allNewAliases, ...result.sharedAliases];
  }

  const { merged, added, updated } = mergeAliases(existingAliases, allNewAliases);

  writeFileSync(namesPath, JSON.stringify(nameEntities, null, 2) + "\n");
  writeFileSync(aliasesPath, JSON.stringify(merged, null, 2) + "\n");
  if (glAliasReview) {
    writeFileSync(
      resolve(__dirname, "..", "..", "data", "ground-truth", "generated", "gl-alias-review.json"),
      JSON.stringify(glAliasReview, null, 2) + "\n",
    );
  }

  const glClassTreePath = resolve(__dirname, "..", "..", "data", "ground-truth", "generated", "gl-class-tree-labels.json");
  const classAliasStats: Array<{ className: string; added: number; updated: number; total: number }> = [];
  if (existsSync(glClassTreePath)) {
    const classEntries = JSON.parse(readFileSync(glClassTreePath, "utf8"));
    const byClass = new Map<string, AnyRecord[]>();
    for (const entry of classEntries) {
      if (!byClass.has(entry.class)) {
        byClass.set(entry.class, []);
      }
      byClass.get(entry.class)!.push(entry);
    }

    for (const [className, entries] of byClass) {
      const classAliasesPath = resolve(ALIASES_ROOT, `${className}.json`);
      if (!existsSync(classAliasesPath)) {
        console.warn(`Warning: alias file not found for class "${className}" at ${classAliasesPath}, skipping`);
        continue;
      }
      const existingClassAliases = JSON.parse(readFileSync(classAliasesPath, "utf8"));
      const generatedAliases = generateClassSideAliases(entries);
      const result = mergeAliases(existingClassAliases, generatedAliases);
      writeFileSync(classAliasesPath, JSON.stringify(result.merged, null, 2) + "\n");
      classAliasStats.push({
        className,
        added: result.added,
        updated: result.updated,
        total: generatedAliases.length,
      });
    }
  } else {
    console.warn("Warning: gl-class-tree-labels.json not found, skipping class-side alias enrichment");
  }

  console.log(`Aliases merged: ${added} added, ${updated} updated (${allNewAliases.length} total)`);
  console.log(`  - GL corpus aliases: ${generatedGlAliases.length}`);
  console.log(`Name families: ${slugBlessingCount} ui_name set (from GL slugs)`);
  for (const stat of classAliasStats.sort((a, b) => a.className.localeCompare(b.className))) {
    console.log(`Class aliases (${stat.className}): ${stat.added} added, ${stat.updated} updated (${stat.total} generated)`);
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await runCliMain("entities:enrich", async () => { await main(); });
}

export {
  buildGlAliases,
  enrichBlessingNamesFromSlugs,
  generateWeaponAliases,
  mergeAliases,
  generateClassSideAliases,
};
