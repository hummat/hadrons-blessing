/**
 * Mirrors GamesLantern talent icons, node frames and start emblems into the website's static folder.
 *
 * Data source: data/ground-truth/generated/gl-class-tree-labels.json
 * (`npm run gl-class-tree:build`) — each entry already carries the resolved
 * GL CDN asset_url, so no HTML scraping is needed. Images are downloaded
 * verbatim and icon-assets.json maps each node of the generated tree DAGs
 * (`npm run trees:build`) to its mirrored path by entity_id. Stat nodes are
 * drawn with a bare frame, in the game and on GL, so they get no icon.
 *
 * talent-frame-assets.json maps the frame textures the trees' `view` names and the
 * start nodes' icon keys to mirrored paths. GL names frame files after the game texture
 * (talents/frames/hex_frame.webp) and start emblems after the archetype
 * (talent_root/veteran.webp for starting_points/starting_point_veteran).
 *
 * Usage:
 *   npm run icons:build              # downloads missing icons
 *   npm run icons:build -- --force   # redownload everything
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { REPO_ROOT, GENERATED_ROOT } from "../lib/load.js";
import { runCliMain } from "../lib/cli.js";

const WEBSITE_STATIC = join(REPO_ROOT, "website", "static");
const ICONS_DIR = join(WEBSITE_STATIC, "icons", "talents");
const ASSET_MAP_PATH = join(WEBSITE_STATIC, "data", "icon-assets.json");
const FRAME_ASSET_MAP_PATH = join(WEBSITE_STATIC, "data", "talent-frame-assets.json");
const TREES_DIR = join(GENERATED_ROOT, "trees");
const GL_IMAGES = "https://darktide.gameslantern.com/images/sites/darktide";

const USER_AGENT = "hadrons-blessing-asset-mirror (+https://github.com/matthiashumt/hadrons-blessing)";
const REQUEST_DELAY_MS = 120;

interface GlTreeLabel {
  class: string;
  kind: string;
  internal_name: string;
  entity_id: string;
  display_name: string;
  asset_url: string | null;
}

interface TreeDag {
  nodes: Array<{ entity_id: string | null; type: string; icon_key: string | null }>;
  view: { node_types: Record<string, { frame: string | null; selected_frame: string | null }> } | null;
}

interface IconRecord {
  entity_id: string;
  class: string;
  kind: string;
  asset_url: string;
  image_path: string; // e.g. /icons/talents/veteran/default/foo.webp
  scraped_at: string;
}

function parseArgs(argv: string[]): { force: boolean } {
  return { force: argv.includes("--force") };
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function downloadImage(url: string, dest: string): Promise<number> {
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength === 0) throw new Error("zero-byte image");
  writeFileSync(dest, buf);
  return buf.byteLength;
}

/** Download `url` to `dest` unless a non-empty copy is already there and `force` is off. */
async function mirrorImage(url: string, dest: string, force: boolean): Promise<void> {
  if (!force && existsSync(dest) && statSync(dest).size > 0) return;
  mkdirSync(dirname(dest), { recursive: true });
  await downloadImage(url, dest);
  await sleep(REQUEST_DELAY_MS);
}

await runCliMain("icons:build", async () => {
  const args = parseArgs(process.argv.slice(2));

  for (const dir of [ICONS_DIR, join(WEBSITE_STATIC, "data")]) {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  }

  const labels = JSON.parse(readFileSync(join(GENERATED_ROOT, "gl-class-tree-labels.json"), "utf8")) as GlTreeLabel[];
  const assetByEntity = new Map<string, GlTreeLabel & { asset_url: string }>();
  for (const label of labels.filter((l): l is GlTreeLabel & { asset_url: string } => l.asset_url !== null)) {
    assetByEntity.set(label.entity_id, label);
  }
  const dags = readdirSync(TREES_DIR)
    .filter((file) => file.endsWith(".json"))
    .map((file): TreeDag => JSON.parse(readFileSync(join(TREES_DIR, file), "utf8")));
  const nodes = dags.flatMap((dag) => dag.nodes);

  console.log(`Mirroring icons for ${nodes.length} tree nodes from ${assetByEntity.size} GL assets.`);

  const existing: Record<string, IconRecord> = existsSync(ASSET_MAP_PATH)
    ? JSON.parse(readFileSync(ASSET_MAP_PATH, "utf8"))
    : {};
  const results: Record<string, IconRecord> = {};
  const fetched = new Set<string>();
  const missing: string[] = [];
  let downloaded = 0;
  const failures: { entity_id: string; reason: string }[] = [];

  for (const node of nodes) {
    if (node.entity_id == null || node.type === "stat") continue;
    const asset = assetByEntity.get(node.entity_id);
    if (asset == null) {
      missing.push(node.entity_id);
      continue;
    }

    const ext = extname(new URL(asset.asset_url).pathname).toLowerCase() || ".webp";
    const subdir = join(ICONS_DIR, asset.class, asset.kind);
    const filename = `${asset.internal_name}${ext}`;
    const destLocal = join(subdir, filename);
    const record: IconRecord = {
      entity_id: node.entity_id,
      class: asset.class,
      kind: asset.kind,
      asset_url: asset.asset_url,
      image_path: `/icons/talents/${asset.class}/${asset.kind}/${filename}`,
      scraped_at: existing[node.entity_id]?.scraped_at ?? new Date().toISOString(),
    };

    const onDisk = existsSync(destLocal) && statSync(destLocal).size > 0;
    if (fetched.has(destLocal) || (onDisk && !args.force)) {
      results[node.entity_id] = record;
      continue;
    }

    if (!existsSync(subdir)) mkdirSync(subdir, { recursive: true });

    try {
      await downloadImage(asset.asset_url, destLocal);
      fetched.add(destLocal);
      downloaded++;
      results[node.entity_id] = { ...record, scraped_at: new Date().toISOString() };
      if (downloaded % 25 === 0) {
        console.log(`  downloaded ${downloaded}…`);
      }
    } catch (error) {
      if (onDisk) results[node.entity_id] = record;
      failures.push({
        entity_id: node.entity_id,
        reason: error instanceof Error ? error.message : String(error),
      });
    }

    await sleep(REQUEST_DELAY_MS);
  }

  const sorted: Record<string, IconRecord> = {};
  for (const key of Object.keys(results).sort()) sorted[key] = results[key];
  writeFileSync(ASSET_MAP_PATH, JSON.stringify(sorted, null, 2) + "\n");

  console.log(
    `\nSummary: downloaded=${downloaded}, failed=${failures.length}, total-in-map=${Object.keys(sorted).length}`,
  );
  if (missing.length > 0) {
    console.log(`No GL asset for ${missing.length} tree node icons: ${missing.join(", ")}`);
  }
  if (failures.length > 0) {
    console.log("First failures:");
    for (const f of failures.slice(0, 8)) console.log(`  ${f.entity_id}: ${f.reason}`);
    if (failures.length > 8) console.log(`  ... and ${failures.length - 8} more`);
  }

  const frameNames = new Set<string>();
  const startIconKeys = new Set<string>();
  for (const dag of dags) {
    for (const type of Object.values(dag.view?.node_types ?? {})) {
      if (type.frame) frameNames.add(type.frame);
      if (type.selected_frame) frameNames.add(type.selected_frame);
    }
    for (const node of dag.nodes) {
      if (node.type === "start" && node.icon_key) startIconKeys.add(node.icon_key);
    }
  }

  const frameAssets: { frames: Record<string, string>; start: Record<string, string> } = { frames: {}, start: {} };
  const unavailable: string[] = [];
  for (const name of [...frameNames].sort()) {
    const imagePath = `/icons/talents/frames/${name}.webp`;
    try {
      await mirrorImage(`${GL_IMAGES}/talents/frames/${name}.webp`, join(WEBSITE_STATIC, imagePath), args.force);
      frameAssets.frames[name] = imagePath;
    } catch (error) {
      unavailable.push(`frame ${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  for (const iconKey of [...startIconKeys].sort()) {
    const archetype = iconKey.match(/^starting_points\/starting_point_(\w+)$/)?.[1];
    if (!archetype) {
      unavailable.push(`start ${iconKey}: no Games Lantern emblem`);
      continue;
    }
    const imagePath = `/icons/talents/start/${archetype}.webp`;
    try {
      await mirrorImage(`${GL_IMAGES}/talent_root/${archetype}.webp`, join(WEBSITE_STATIC, imagePath), args.force);
      frameAssets.start[iconKey] = imagePath;
    } catch (error) {
      unavailable.push(`start ${iconKey}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  writeFileSync(FRAME_ASSET_MAP_PATH, JSON.stringify(frameAssets, null, 2) + "\n");
  console.log(
    `Frames: ${Object.keys(frameAssets.frames).length} of ${frameNames.size}, start emblems: ` +
      `${Object.keys(frameAssets.start).length} of ${startIconKeys.size}`,
  );
  for (const line of unavailable) console.log(`  not mirrored: ${line}`);
});
