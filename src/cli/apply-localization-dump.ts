// Fill missing entity ui_name / loc_key values from the English localization dump the HbLocDump
// mod writes in-game (tools/hb-loc-dump/README.md). Existing names are never overwritten;
// differing ones are listed as conflicts.
//
// Usage: npm run loc:apply -- <loc-dump.json> [--dry-run]

import { writeFileSync } from "node:fs";
import { isCliEntryPoint, runCliMain } from "../lib/cli.js";
import { loadItemTraitMap } from "../lib/item-trait-map.js";
import { ALIASES_ROOT, EDGES_ROOT, ENTITIES_ROOT, listJsonFiles, loadJsonFile } from "../lib/load.js";
import type { AliasSchemaJson } from "../generated/schema-types.js";
import {
  applyLocalizationDump,
  LocDumpIndex,
  type LocDump,
  type LocEdge,
  type LocEntity,
} from "../lib/localization-dump.js";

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

  console.log(
    `Dump: game ${dump.game_version ?? "?"}, content ${dump.content_revision ?? "?"}, catalog ${dump.catalog_version ?? "?"}`,
  );
  console.log("domain/kind: ui_name set, loc_key set, already named, conflicts, unresolved");
  for (const key of Object.keys(result.stats).sort()) {
    const stats = result.stats[key];
    console.log(
      `  ${key}: ${stats.ui_name_set}, ${stats.loc_key_set}, ${stats.already_named}, ${stats.conflicts}, ${stats.unresolved}`,
    );
  }

  const reasons = new Map<string, number>();
  for (const { reason } of result.unresolved) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  console.log(`Unresolved: ${result.unresolved.length}${[...reasons].map(([reason, count]) => `, ${reason} ${count}`).join("")}`);
  for (const { id, reason } of result.unresolved) console.log(`  ${id}: ${reason}`);

  console.log(`Conflicts (kept existing ui_name): ${result.conflicts.length}`);
  for (const conflict of result.conflicts) {
    console.log(`  ${conflict.id}: "${conflict.ui_name}" vs dump "${conflict.dump_name}"`);
  }

  console.log(`Dropped as duplicate names (ui_name left null, index forbids two entities per name): ${result.duplicates.length}`);
  for (const duplicate of result.duplicates) {
    console.log(`  ${duplicate.id}: "${duplicate.name}" already used by ${duplicate.other_ids.join(", ")}`);
  }

  console.log(dryRun ? "Dry run: no files written" : `Wrote ${filesWritten} entity files`);
}

if (isCliEntryPoint(import.meta.url)) {
  await runCliMain("loc:apply", async () => {
    main();
  });
}
