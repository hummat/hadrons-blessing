// Rebuild data/ground-truth/item-trait-map.json (item id -> trait template name) from the item
// catalog Darktide caches in http_cache.db. After a game patch, start Darktide once so it
// downloads the new catalog, then rerun.
//
// Usage: npm run item-traits:build -- [http_cache.db] [output.json]

import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isCliEntryPoint, runCliMain } from "../lib/cli.js";
import { DEFAULT_ITEM_TRAIT_MAP_PATH, itemTraitMapFromCatalog } from "../lib/item-trait-map.js";

// Steam Proton prefix on Linux.
const DEFAULT_ITEM_CATALOG_PATH = join(
  homedir(),
  ".local/share/Steam/steamapps/compatdata/1361210/pfx/drive_c/users/steamuser",
  "AppData/Roaming/Fatshark/Darktide/http_cache.db",
);

const CATALOG_MARKER = "/items/versions/";

export function main(argv: string[] = process.argv.slice(2)): void {
  const catalogPath = argv[0] || DEFAULT_ITEM_CATALOG_PATH;
  const outputPath = argv[1] || DEFAULT_ITEM_TRAIT_MAP_PATH;

  const database = new DatabaseSync(catalogPath, { readOnly: true });
  let row: { url: string; body: string | Uint8Array } | undefined;
  try {
    row = database
      .prepare(`SELECT url, body FROM resources WHERE url LIKE '%${CATALOG_MARKER}%' ORDER BY created_at DESC LIMIT 1`)
      .get() as typeof row;
  } finally {
    database.close();
  }
  if (!row) {
    throw new Error(`${catalogPath} holds no item catalog; start Darktide once so it downloads one`);
  }

  const catalogVersion = row.url.split(CATALOG_MARKER)[1].split("/")[0];
  const body = typeof row.body === "string" ? row.body : new TextDecoder().decode(row.body);
  const map = itemTraitMapFromCatalog(catalogVersion, JSON.parse(body) as Record<string, unknown>);

  writeFileSync(outputPath, JSON.stringify(map, null, 2) + "\n");
  process.stderr.write(
    `Wrote ${Object.keys(map.items).length} item ids from catalog ${catalogVersion} to ${outputPath}\n`,
  );
}

if (isCliEntryPoint(import.meta.url)) {
  await runCliMain("build-item-trait-map", async () => {
    main();
  });
}
