import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { extractBuild, postProcessTalentNodes } from "./extract-build.js";
import { runCliMain } from "../lib/cli.js";
import {
  buildGlClassTreeLabelEntry,
  dedupeGlClassTreeLabelEntries,
  internalNameFromScrapedNode,
  normalizedClassDomain,
  type GlClassTreeLabelEntry,
  type ScrapedTalentNode,
} from "../lib/gl-class-tree-labels.js";

interface CanonicalBuildFixture {
  class?: {
    raw_label?: string;
  };
  provenance?: {
    source_kind?: string;
    source_url?: string;
  };
}

interface TreeDag {
  nodes: Array<{ entity_id: string | null; type: string; talent_internal_name: string | null }>;
}

const BUILDS_DIR = resolve("data/builds");
const TREES_DIR = resolve("data/ground-truth/generated/trees");
const OUTPUT_FILE = resolve("data/ground-truth/generated/gl-class-tree-labels.json");

// Every Games Lantern fixture URL per class, newest fixture first. GL draws a build with the talent
// tree of the patch it was made on, so newer builds are likelier to show the current tree.
function pickSeedUrls(): Map<string, string[]> {
  const seedUrls = new Map<string, string[]>();

  for (const file of readdirSync(BUILDS_DIR).filter((entry) => entry.endsWith(".json")).sort().reverse()) {
    const fixture = JSON.parse(readFileSync(resolve(BUILDS_DIR, file), "utf8")) as CanonicalBuildFixture;
    const className = fixture.class?.raw_label;
    const sourceUrl = fixture.provenance?.source_url;
    if (!className || !sourceUrl || fixture.provenance?.source_kind !== "gameslantern") {
      continue;
    }
    seedUrls.set(className, [...(seedUrls.get(className) ?? []), sourceUrl]);
  }

  return seedUrls;
}

/** Talents of the class's current trees (`npm run trees:build`); stat nodes have no icon to name them. */
function currentTreeTalents(domain: string): string[] {
  return readdirSync(TREES_DIR)
    .filter((file) => file === `${domain}.json` || file.startsWith(`${domain}-`))
    .flatMap((file) => {
      const dag: TreeDag = JSON.parse(readFileSync(join(TREES_DIR, file), "utf8"));
      return dag.nodes
        .filter((node) => node.entity_id != null && node.type !== "stat" && node.talent_internal_name != null)
        .map((node) => node.talent_internal_name!);
    });
}

await runCliMain("gl-class-tree:build", async () => {
  const seedUrls = pickSeedUrls();
  if (seedUrls.size === 0) {
    throw new Error(
      "No GamesLantern-provenance build fixtures found in data/builds/. "
      + "GL class-tree label generation requires at least one build per class with source_kind: 'gameslantern'.",
    );
  }
  const entries: GlClassTreeLabelEntry[] = [];

  for (const [className, sourceUrls] of seedUrls) {
    const required = currentTreeTalents(normalizedClassDomain(className));
    let best: { sourceUrl: string; nodes: ScrapedTalentNode[]; missing: string[] } | null = null;
    for (const sourceUrl of sourceUrls) {
      console.error(`Scraping ${className} labels from ${sourceUrl}`);
      const rawBuild = await extractBuild(sourceUrl);
      if (!rawBuild.talents) {
        console.warn(`  Warning: no talent tree on ${sourceUrl}; trying the next ${className} build`);
        continue;
      }
      const nodes = [
        ...postProcessTalentNodes(rawBuild.talents.active, rawBuild.class),
        ...postProcessTalentNodes(rawBuild.talents.inactive, rawBuild.class),
      ];
      const drawn = new Set(nodes.map((node) => internalNameFromScrapedNode(node)));
      const missing = required.filter((talent) => !drawn.has(talent));
      if (best == null || missing.length < best.missing.length) best = { sourceUrl, nodes, missing };
      if (missing.length === 0) break;
      console.warn(`  Warning: ${sourceUrl} draws an outdated tree (${missing.length} current talents missing); trying the next ${className} build`);
    }
    if (best == null) {
      throw new Error(`No ${className} build in data/builds/ has a talent tree on GamesLantern.`);
    }
    if (best.missing.length > 0) {
      console.warn(`  Warning: no ${className} build draws the current tree; using ${best.sourceUrl}, missing ${best.missing.join(", ")}`);
    }

    let skipped = 0;
    for (const node of best.nodes) {
      const entry = buildGlClassTreeLabelEntry(className, node, best.sourceUrl);
      if (entry) {
        entries.push(entry);
      } else if (node.name) {
        skipped++;
      }
    }
    if (skipped > 0) {
      console.warn(`  Warning: ${skipped} named nodes skipped for ${className} (unrecognized asset URL pattern)`);
    }
  }

  const deduped = dedupeGlClassTreeLabelEntries(entries);
  mkdirSync(dirname(OUTPUT_FILE), { recursive: true });
  writeFileSync(OUTPUT_FILE, JSON.stringify(deduped, null, 2) + "\n");
  console.log(`Wrote ${deduped.length} GL class-tree label entries to ${OUTPUT_FILE}`);
});
