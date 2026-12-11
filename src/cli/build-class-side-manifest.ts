import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { runCliMain } from "../lib/cli.js";
import { buildArchetypeBaseTalents, buildClassSideManifest } from "../lib/class-side-manifest.js";
import { validateSourceSnapshot } from "../lib/validate.js";

await runCliMain("class-side:build", async () => {
  const snapshot = validateSourceSnapshot();
  const manifest = buildClassSideManifest(snapshot.source_root);
  const outFile = resolve("data/ground-truth/generated/class-tree-manifest.json");
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`Wrote ${manifest.length} class-side manifest entries to ${outFile}`);

  const baseTalents = buildArchetypeBaseTalents(snapshot.source_root);
  const baseTalentsFile = resolve("data/ground-truth/generated/archetype-base-talents.json");
  writeFileSync(baseTalentsFile, JSON.stringify(baseTalents, null, 2) + "\n");
  console.log(`Wrote ${baseTalents.length} archetype base talents to ${baseTalentsFile}`);
});
