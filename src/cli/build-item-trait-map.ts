// Rebuild data/ground-truth/item-trait-map.json (item id -> trait template name) from the item
// catalog JSON that darktide-devkit exports from Darktide's http_cache.db. After a game patch,
// start Darktide once so it downloads the new catalog, then run in ../darktide-devkit
// `python3 tools/item_catalog.py export --out item-catalog.json` and pass that file here.
//
// Usage: npm run item-traits:build -- <item-catalog.json> [output.json]

import { writeFileSync } from "node:fs";
import { isCliEntryPoint, runCliMain } from "../lib/cli.js";
import { loadJsonFile } from "../lib/load.js";
import { DEFAULT_ITEM_TRAIT_MAP_PATH, itemTraitMapFromCatalog } from "../lib/item-trait-map.js";

interface ItemCatalogExport {
  catalog_version: string;
  items: Record<string, unknown>;
}

export function main(argv: string[] = process.argv.slice(2)): void {
  const catalogPath = argv[0];
  if (!catalogPath) {
    throw new Error(
      "Usage: npm run item-traits:build -- <item-catalog.json> [output.json] (export it with darktide-devkit tools/item_catalog.py)",
    );
  }
  const outputPath = argv[1] || DEFAULT_ITEM_TRAIT_MAP_PATH;

  const catalog = loadJsonFile(catalogPath) as ItemCatalogExport;
  const map = itemTraitMapFromCatalog(catalog.catalog_version, catalog.items);

  writeFileSync(outputPath, JSON.stringify(map, null, 2) + "\n");
  process.stderr.write(
    `Wrote ${Object.keys(map.items).length} item ids from catalog ${catalog.catalog_version} to ${outputPath}\n`,
  );
}

if (isCliEntryPoint(import.meta.url)) {
  await runCliMain("build-item-trait-map", async () => {
    main();
  });
}
