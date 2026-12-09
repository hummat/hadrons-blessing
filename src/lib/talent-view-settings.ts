/**
 * Reads how the game's talent view draws a tree, so the website can draw it the same way: per
 * node type the box size, frame texture, chosen-state texture and tooltip type title
 * (`settings_by_node_type` in talent_builder_view_settings.lua, `frame_selected` passes in
 * talent_builder_view_node_definitions.lua), per archetype the colour of a chosen connection
 * (`archetype_glow_colors`, applied to lines and chosen frames in talent_builder_view.lua
 * `on_archetype_name_changed`).
 *
 * A node box sits with its top-left corner at the layout's x, y: the "talent" scenegraph in
 * talent_builder_view_definitions.lua aligns left/top, and `_get_node_definition_by_type` sets
 * its size per type.
 */

import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { tableAssignedAt } from "./lua-blocks.js";
import { parseLuaTable, type LuaRef, type LuaValue } from "./lua-data-reader.js";
import { GROUND_TRUTH_ROOT } from "./load.js";

export const TALENT_VIEW_SETTINGS_PATH = "scripts/ui/views/talent_builder_view/talent_builder_view_settings.lua";
export const TALENT_NODE_DEFINITIONS_PATH = "scripts/ui/views/talent_builder_view/talent_builder_view_node_definitions.lua";
/** English text per UI loc key, written by `npm run loc:apply` from the loc_dump `ui` section. */
export const UI_STRINGS_PATH = join(GROUND_TRUTH_ROOT, "ui-strings.json");

export interface LocText {
  loc_key: string;
  /** English text from the loc dump; null until a dump names the key. */
  text: string | null;
}

export interface TalentNodeTypeView {
  /** Node box in source pixels; the layout's x, y is its top-left corner. */
  size: [number, number];
  /** Frame texture name, e.g. "hex_frame"; null for start nodes, which draw only their icon. */
  frame: string | null;
  /** Texture the game draws over a chosen node, e.g. "hex_filled"; null when the type has none. */
  selected_frame: string | null;
  /** Type title the node tooltip shows. */
  display_name: LocText | null;
}

export interface TalentTreeView {
  /** Name of the game view that shows the tree. */
  title: LocText;
  /** CSS colours of a chosen connection, also used for a chosen node's selected frame. */
  line_chosen: { fill_color: string; blur_color: string };
  node_types: Record<string, TalentNodeTypeView>;
}

interface NodeTypeSettings {
  size: [number, number];
  frame: string | null;
  selected_frame: string | null;
  display_name_key: string | null;
}

export interface TalentViewSettings {
  nodeTypes: Record<string, NodeTypeSettings>;
  lineChosenByArchetype: Record<string, TalentTreeView["line_chosen"]>;
}

function assignedTable(lua: string, prefix: string, file: string): LuaValue {
  const table = tableAssignedAt(lua, prefix);
  if (table == null) throw new Error(`${prefix.trim()} not found in ${file}`);
  return parseLuaTable(table);
}

// Darktide colours are { alpha, red, green, blue } arrays of 0-255.
function cssColor([alpha, red, green, blue]: number[]): string {
  return `rgba(${red}, ${green}, ${blue}, ${Number((alpha / 255).toFixed(3))})`;
}

/** Texture name of the `frame_selected` pass of each `node_definition*` widget. */
function selectedFrameByDefinition(nodeDefinitionsLua: string): Record<string, string> {
  const widgets = [...nodeDefinitionsLua.matchAll(/^\t(\w+) = UIWidget\.create_definition\(/gm)];
  const result: Record<string, string> = {};
  widgets.forEach((widget, i) => {
    const body = nodeDefinitionsLua.slice(widget.index, widgets[i + 1]?.index ?? nodeDefinitionsLua.length);
    const selected = body.match(/style_id = "frame_selected",\s*value = "([^"]+)"/);
    if (selected) result[widget[1]] = basename(selected[1]);
  });
  return result;
}

export function parseTalentViewSettings(settingsLua: string, nodeDefinitionsLua: string): TalentViewSettings {
  const selectedFrames = selectedFrameByDefinition(nodeDefinitionsLua);
  const byType = assignedTable(settingsLua, "\tsettings_by_node_type", TALENT_VIEW_SETTINGS_PATH) as Record<
    string,
    { size: [number, number]; frame?: string; display_name?: string; node_definition?: LuaRef }
  >;
  const nodeTypes: Record<string, NodeTypeSettings> = {};
  for (const [type, settings] of Object.entries(byType)) {
    const definition = settings.node_definition?.$ref.replace(/^node_definitions\./, "");
    nodeTypes[type] = {
      size: settings.size,
      frame: settings.frame ? basename(settings.frame) : null,
      selected_frame: (definition && selectedFrames[definition]) ?? null,
      display_name_key: settings.display_name ?? null,
    };
  }

  const glowColors = assignedTable(settingsLua, "\tarchetype_glow_colors", TALENT_VIEW_SETTINGS_PATH) as Record<
    string,
    { line_chosen: { fill_color: number[]; blur_color: number[] } }
  >;
  const lineChosenByArchetype: TalentViewSettings["lineChosenByArchetype"] = {};
  for (const [archetype, colors] of Object.entries(glowColors)) {
    lineChosenByArchetype[archetype] = {
      fill_color: cssColor(colors.line_chosen.fill_color),
      blur_color: cssColor(colors.line_chosen.blur_color),
    };
  }

  return { nodeTypes, lineChosenByArchetype };
}

/** The view settings one tree needs: its archetype's colours and the node types it uses. */
export function talentTreeView(
  settings: TalentViewSettings,
  { archetype, titleKey, nodeTypes, uiStrings }: {
    archetype: string;
    titleKey: string;
    nodeTypes: Iterable<string>;
    uiStrings: Record<string, string>;
  },
): TalentTreeView {
  const locText = (key: string): LocText => ({ loc_key: key, text: uiStrings[key] ?? null });
  const lineChosen = settings.lineChosenByArchetype[archetype];
  if (!lineChosen) throw new Error(`No archetype_glow_colors entry for "${archetype}" in ${TALENT_VIEW_SETTINGS_PATH}`);

  const types: Record<string, TalentNodeTypeView> = {};
  for (const type of [...new Set(nodeTypes)].sort()) {
    const typeSettings = settings.nodeTypes[type];
    if (!typeSettings) throw new Error(`Node type "${type}" has no settings_by_node_type entry in ${TALENT_VIEW_SETTINGS_PATH}`);
    types[type] = {
      size: typeSettings.size,
      frame: typeSettings.frame,
      selected_frame: typeSettings.selected_frame,
      display_name: typeSettings.display_name_key ? locText(typeSettings.display_name_key) : null,
    };
  }

  return { title: locText(titleKey), line_chosen: lineChosen, node_types: types };
}

export function loadUiStrings(): Record<string, string> {
  return existsSync(UI_STRINGS_PATH) ? JSON.parse(readFileSync(UI_STRINGS_PATH, "utf8")) : {};
}
