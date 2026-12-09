// Set entity ui_name (and fill missing loc_key) from the English localization dump the loc_dump
// mod writes in-game (darktide-devkit mods/loc_dump/README.md). The dump wins: a differing existing name is
// replaced and listed as renamed. A name that holds only within a scope gets one alias that
// requires it instead (provenance "loc-dump", regenerated on every run): per weapon family for a
// blessing name_family whose blessings carry several in-game names, per slot for perks and curio
// traits of different slots that share one name. The dump's talent tree terms replace
// data/ground-truth/ui-strings.json, which `npm run trees:build` reads.
//
// Usage: npm run loc:apply -- <loc-dump.json> [--dry-run]

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isCliEntryPoint, runCliMain } from "../lib/cli.js";
import { loadItemTraitMap } from "../lib/item-trait-map.js";
import { ALIASES_ROOT, EDGES_ROOT, ENTITIES_ROOT, listJsonFiles, loadJsonFile } from "../lib/load.js";
import type { AliasSchemaJson } from "../generated/schema-types.js";
import {
  applyLocalizationDump,
  LOC_ALIAS_PROVENANCE,
  LocDumpIndex,
  type LocDump,
  type LocEdge,
  type LocEntity,
} from "../lib/localization-dump.js";
import { normalizeText } from "../lib/normalize.js";
import { UI_STRINGS_PATH } from "../lib/talent-view-settings.js";

const LOC_ALIAS_FILE = join(ALIASES_ROOT, "shared-guides.json");

export function main(argv: string[] = process.argv.slice(2)): void {
  const dryRun = argv.includes("--dry-run");
  const dumpPath = argv.find((arg) => !arg.startsWith("--"));
  if (!dumpPath) {
    throw new Error("Usage: npm run loc:apply -- <loc-dump.json> [--dry-run]");
  }

  const dump = loadJsonFile(dumpPath) as LocDump;
  if (dump.language && dump.language !== "en") {
    throw new Error(`${dumpPath} was written with game language "${dump.language}"; switch Darktide to English and dump again`);
  }

  const entityFiles = listJsonFiles(ENTITIES_ROOT).map((path) => ({ path, entities: loadJsonFile(path) as LocEntity[] }));
  const edges = listJsonFiles(EDGES_ROOT).flatMap((path) => loadJsonFile(path) as LocEdge[]);
  const index = new LocDumpIndex(dump, loadItemTraitMap());

  // Curated aliases that land in the same collision bucket as a synthetic ui_name alias
  // (fuzzy, rank 100, no context constraints) reserve their text for their entity.
  const reservedNames = new Map<string, Set<string>>();
  for (const alias of listJsonFiles(ALIASES_ROOT).flatMap((path) => loadJsonFile(path) as AliasSchemaJson[])) {
    const constraints = alias.context_constraints;
    if (alias.match_mode !== "fuzzy_allowed" || alias.rank_weight !== 100
      || constraints.require_all.length > 0 || constraints.prefer.length > 0) continue;
    const ids = reservedNames.get(alias.text) ?? new Set<string>();
    ids.add(alias.candidate_entity_id);
    reservedNames.set(alias.text, ids);
  }

  const result = applyLocalizationDump(entityFiles.flatMap((file) => file.entities), edges, index, reservedNames);

  let filesWritten = 0;
  for (const file of entityFiles) {
    if (dryRun || !file.entities.some((entity) => result.changedIds.has(entity.id))) continue;
    writeFileSync(file.path, JSON.stringify(file.entities, null, 2) + "\n");
    filesWritten++;
  }

  // A blessing name holds on its weapon family's blessings only, so it never matches fuzzily.
  // A slot-scoped perk name is that perk's ui_name within its slot, fuzzy like any ui_name.
  const scopedAliases: AliasSchemaJson[] = result.scopedNames.map(({ id, name, locKey, scope }) => ({
    text: name,
    normalized_text: normalizeText(name),
    candidate_entity_id: id,
    alias_kind: "ui_name",
    match_mode: scope.key === "slot" ? "fuzzy_allowed" : "exact_only",
    provenance: LOC_ALIAS_PROVENANCE,
    confidence: "high",
    context_constraints: {
      require_all: [{ key: scope.key, value: scope.value }],
      prefer: scope.key === "weapon_family" ? [{ key: "kind", value: "weapon_trait" }] : [],
    },
    rank_weight: 100,
    notes: scope.key === "slot"
      ? `${locKey ?? "dump name"}; perks or curio traits of other slots carry the same in-game name.`
      : `${locKey ?? "dump name"} on ${scope.value} blessings; the family's blessings carry several in-game names.`,
  }));
  const aliasFile = loadJsonFile(LOC_ALIAS_FILE) as AliasSchemaJson[];
  const nextAliases = [...aliasFile.filter((alias) => alias.provenance !== LOC_ALIAS_PROVENANCE), ...scopedAliases];
  const aliasesChanged = JSON.stringify(nextAliases) !== JSON.stringify(aliasFile);
  if (!dryRun && aliasesChanged) {
    writeFileSync(LOC_ALIAS_FILE, JSON.stringify(nextAliases, null, 2) + "\n");
  }

  let uiStringsChanged = false;
  if (dump.ui) {
    const uiStrings: Record<string, string> = {};
    const unnamed: string[] = [];
    for (const key of Object.keys(dump.ui).sort()) {
      const text = dump.ui[key].text;
      if (text == null) unnamed.push(key);
      else uiStrings[key] = text;
    }
    const next = JSON.stringify(uiStrings, null, 2) + "\n";
    uiStringsChanged = !existsSync(UI_STRINGS_PATH) || readFileSync(UI_STRINGS_PATH, "utf8") !== next;
    if (!dryRun && uiStringsChanged) writeFileSync(UI_STRINGS_PATH, next);
    console.log(`UI strings: ${Object.keys(uiStrings).length} named${unnamed.length > 0 ? `, no text for ${unnamed.join(", ")}` : ""}`);
  } else {
    console.log(`UI strings: the dump has no ui section, ${UI_STRINGS_PATH} left as is`);
  }

  console.log(
    `Dump: game ${dump.game_version ?? "?"}, content ${dump.content_revision ?? "?"}, catalog ${dump.catalog_version ?? "?"}`,
  );
  console.log("domain/kind: ui_name set, loc_key set, already named, renamed, slot-scoped, unresolved");
  for (const key of Object.keys(result.stats).sort()) {
    const stats = result.stats[key];
    console.log(
      `  ${key}: ${stats.ui_name_set}, ${stats.loc_key_set}, ${stats.already_named}, ${stats.renamed}, ${stats.scoped}, ${stats.unresolved}`,
    );
  }

  const reasons = new Map<string, number>();
  for (const { reason } of result.unresolved) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  console.log(`Unresolved: ${result.unresolved.length}${[...reasons].map(([reason, count]) => `, ${reason} ${count}`).join("")}`);
  for (const { id, reason } of result.unresolved) console.log(`  ${id}: ${reason}`);

  console.log(`Renamed (dump replaced or dropped existing ui_name): ${result.renamed.length}`);
  for (const rename of result.renamed) {
    console.log(`  ${rename.id}: "${rename.previous}" -> ${rename.ui_name == null ? "null (scoped name, or no blessing in the family carries it)" : `"${rename.ui_name}"`}`);
  }

  console.log(`Dropped as duplicate names (ui_name left null, index forbids two entities per name): ${result.duplicates.length}`);
  for (const duplicate of result.duplicates) {
    console.log(`  ${duplicate.id}: "${duplicate.name}" already used by ${duplicate.other_ids.join(", ")}`);
  }

  console.log(`Scoped names (alias requires weapon_family or slot): ${result.scopedNames.length}`);
  for (const { id, name, scope } of result.scopedNames) {
    console.log(`  ${id} [${scope.key}=${scope.value}]: "${name}"`);
  }

  console.log(dryRun
    ? "Dry run: no files written"
    : `Wrote ${filesWritten} entity files${aliasesChanged ? ` and ${LOC_ALIAS_FILE}` : ""}${uiStringsChanged ? ` and ${UI_STRINGS_PATH}` : ""}`);
}

if (isCliEntryPoint(import.meta.url)) {
  await runCliMain("loc:apply", async () => {
    main();
  });
}
