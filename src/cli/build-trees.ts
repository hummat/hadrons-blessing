import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GENERATED_ROOT, REPO_ROOT } from "../lib/load.js";
import { validateSourceSnapshot } from "../lib/validate.js";
import { parseLuaTree } from "../lib/lua-tree-parser.js";
import { buildTreeDag, parseTreeHeader } from "../lib/tree-dag-builder.js";
import {
  loadUiStrings,
  parseTalentViewSettings,
  talentTreeView,
  TALENT_NODE_DEFINITIONS_PATH,
  TALENT_VIEW_SETTINGS_PATH,
  UI_STRINGS_PATH,
} from "../lib/talent-view-settings.js";
import { runCliMain } from "../lib/cli.js";

// The game names each tree by the inventory tab that opens its view
// (scripts/ui/views/inventory_background_view/inventory_background_view.lua:1674, :1734).
const TALENT_VIEW_TITLE = "loc_talent_view_display_name";
const STIMM_VIEW_TITLE = "loc_broker_stimm_builder_view_display_name";

const TREE_SPECS = [
  { outputKey: "arbites", domain: "arbites", luaRelPath: "scripts/ui/views/talent_builder_view/layouts/adamant_tree.lua", titleKey: TALENT_VIEW_TITLE },
  { outputKey: "hive_scum", domain: "hive_scum", luaRelPath: "scripts/ui/views/talent_builder_view/layouts/broker_tree.lua", titleKey: TALENT_VIEW_TITLE },
  {
    outputKey: "hive_scum-stimm",
    domain: "hive_scum",
    luaRelPath: "scripts/ui/views/broker_stimm_builder_view/layouts/broker_stimm_tree.lua",
    titleKey: STIMM_VIEW_TITLE,
  },
  { outputKey: "ogryn", domain: "ogryn", luaRelPath: "scripts/ui/views/talent_builder_view/layouts/ogryn_tree.lua", titleKey: TALENT_VIEW_TITLE },
  { outputKey: "psyker", domain: "psyker", luaRelPath: "scripts/ui/views/talent_builder_view/layouts/psyker_tree.lua", titleKey: TALENT_VIEW_TITLE },
  { outputKey: "veteran", domain: "veteran", luaRelPath: "scripts/ui/views/talent_builder_view/layouts/veteran_tree.lua", titleKey: TALENT_VIEW_TITLE },
  { outputKey: "zealot", domain: "zealot", luaRelPath: "scripts/ui/views/talent_builder_view/layouts/zealot_tree.lua", titleKey: TALENT_VIEW_TITLE },
  { outputKey: "skitarii", domain: "skitarii", luaRelPath: "scripts/ui/views/talent_builder_view/layouts/cryptic_tree.lua", titleKey: TALENT_VIEW_TITLE },
  {
    outputKey: "sister_novitiate",
    domain: "sister_novitiate",
    luaRelPath: "scripts/ui/views/talent_builder_view/layouts/dauntless_tree.lua",
    titleKey: TALENT_VIEW_TITLE,
  },
] as const;
const OUTPUT_ROOT = join(GENERATED_ROOT, "trees");
const SHARED_STAT_NODES_PATH = join(REPO_ROOT, "data", "ground-truth", "entities", "shared-stat-nodes.json");

type SharedStatNode = {
  id: string;
  internal_name: string;
};

function loadSharedStatNodePrefixes(): Record<string, string> {
  const records = JSON.parse(readFileSync(SHARED_STAT_NODES_PATH, "utf8")) as SharedStatNode[];
  const byPrefix: Record<string, string> = {};
  for (const record of records) {
    byPrefix[record.internal_name] = record.id;
  }
  return byPrefix;
}

await runCliMain("trees:build", async () => {
  const snapshot = validateSourceSnapshot();
  const sourceRoot = snapshot.source_root;
  const snapshotId = snapshot.id;
  const sharedStatNodeIdByInternalPrefix = loadSharedStatNodePrefixes();
  const viewSettings = parseTalentViewSettings(
    readFileSync(join(sourceRoot, TALENT_VIEW_SETTINGS_PATH), "utf8"),
    readFileSync(join(sourceRoot, TALENT_NODE_DEFINITIONS_PATH), "utf8"),
  );
  const uiStrings = loadUiStrings();
  const untranslated = new Set<string>();

  if (!existsSync(OUTPUT_ROOT)) {
    mkdirSync(OUTPUT_ROOT, { recursive: true });
  }

  let totalNodes = 0;
  for (const spec of TREE_SPECS) {
    const { domain, luaRelPath, outputKey, titleKey } = spec;
    const luaAbsPath = join(sourceRoot, luaRelPath);
    const luaSource = readFileSync(luaAbsPath, "utf8");
    const nodes = parseLuaTree(luaSource);
    const archetype = parseTreeHeader(luaSource).archetype_name;
    if (!archetype) throw new Error(`${luaRelPath} has no archetype_name`);
    const view = talentTreeView(viewSettings, {
      archetype,
      titleKey,
      nodeTypes: nodes.map((node) => node.type),
      uiStrings,
    });
    for (const text of [view.title, ...Object.values(view.node_types).map((type) => type.display_name)]) {
      if (text && text.text === null) untranslated.add(text.loc_key);
    }

    const dag = buildTreeDag({
      luaSource,
      nodes,
      domain,
      sourceFile: luaRelPath,
      snapshotId,
      sharedStatNodeIdByInternalPrefix,
      view,
    });

    const outPath = join(OUTPUT_ROOT, `${outputKey}.json`);
    writeFileSync(outPath, JSON.stringify(dag, null, 2) + "\n");

    const withIcon = dag.nodes.filter((n) => n.icon_key !== null).length;
    console.log(
      `${outputKey}: ${dag.nodes.length} nodes (${withIcon} with icons), canvas ${dag.canvas.width}×${dag.canvas.height}`,
    );
    totalNodes += dag.nodes.length;
  }

  console.log(`\nTotal: ${totalNodes} nodes across ${TREE_SPECS.length} trees`);
  if (untranslated.size > 0) {
    console.warn(
      `No English text in ${UI_STRINGS_PATH} for ${[...untranslated].sort().join(", ")}; ` +
        "run the loc_dump mod and `npm run loc:apply` (AGENTS.md, English names from the game).",
    );
  }
});
