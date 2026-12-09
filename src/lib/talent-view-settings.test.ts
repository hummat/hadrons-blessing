import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveSourceRoot } from "./load.js";
import {
  parseTalentViewSettings,
  talentTreeView,
  TALENT_NODE_DEFINITIONS_PATH,
  TALENT_VIEW_SETTINGS_PATH,
} from "./talent-view-settings.js";

const SOURCE_ROOT = resolveSourceRoot();

describe("talentTreeView", () => {
  const settings = {
    nodeTypes: {
      default: { size: [80, 80] as [number, number], frame: "circular_frame", selected_frame: "circular_filled", display_name_key: "loc_default" },
    },
    lineChosenByArchetype: { veteran: { fill_color: "rgba(1, 2, 3, 1)", blur_color: "rgba(4, 5, 6, 1)" } },
  };

  it("names the tree's node types from the UI strings and leaves unnamed keys null", () => {
    const view = talentTreeView(settings, {
      archetype: "veteran",
      titleKey: "loc_title",
      nodeTypes: ["default", "default"],
      uiStrings: { loc_default: "Talent" },
    });
    assert.deepEqual(view.title, { loc_key: "loc_title", text: null });
    assert.deepEqual(view.node_types.default.display_name, { loc_key: "loc_default", text: "Talent" });
    assert.deepEqual(Object.keys(view.node_types), ["default"]);
  });

  it("rejects a node type the game view has no settings for", () => {
    assert.throws(
      () => talentTreeView(settings, { archetype: "veteran", titleKey: "loc_title", nodeTypes: ["new_type"], uiStrings: {} }),
      /new_type/,
    );
  });
});

describe("parseTalentViewSettings — pinned source", { skip: !SOURCE_ROOT }, () => {
  it("reads each node type's box, frames and title key, and the class line colours", () => {
    const settings = parseTalentViewSettings(
      readFileSync(join(SOURCE_ROOT!, TALENT_VIEW_SETTINGS_PATH), "utf8"),
      readFileSync(join(SOURCE_ROOT!, TALENT_NODE_DEFINITIONS_PATH), "utf8"),
    );
    assert.deepEqual(settings.nodeTypes.ability, {
      size: [132, 132],
      frame: "hex_frame",
      selected_frame: "hex_filled",
      display_name_key: "loc_glossary_term_class_ability",
    });
    assert.equal(settings.nodeTypes.stat.selected_frame, "circular_small_filled", "stat nodes have their own small fill");
    assert.deepEqual(settings.nodeTypes.start, { size: [120, 120], frame: null, selected_frame: null, display_name_key: null });
    assert.deepEqual(settings.lineChosenByArchetype.veteran, {
      fill_color: "rgba(224, 250, 255, 1)",
      blur_color: "rgba(99, 167, 176, 1)",
    });
  });
});
