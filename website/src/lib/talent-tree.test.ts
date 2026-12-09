import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isTalentTreeNodeSelected, talentTreeIds } from "./talent-tree.ts";

describe("isTalentTreeNodeSelected", () => {
  it("matches stat nodes through their shared family ids", () => {
    const selected = new Set(["shared.stat_node.toughness_boost"]);

    assert.equal(
      isTalentTreeNodeSelected(
        {
          entity_id: "zealot.talent.base_toughness_node_buff_medium_2",
          selection_ids: [
            "zealot.talent.base_toughness_node_buff_medium_2",
            "shared.stat_node.toughness_boost",
          ],
        },
        selected,
      ),
      true,
    );
  });

  it("falls back to entity_id when alternate selection ids are absent", () => {
    const selected = new Set(["zealot.talent.zealot_alpha"]);

    assert.equal(
      isTalentTreeNodeSelected(
        { entity_id: "zealot.talent.zealot_alpha" },
        selected,
      ),
      true,
    );
  });
});

describe("talentTreeIds", () => {
  it("returns the class tree for normal classes", () => {
    assert.deepEqual(talentTreeIds("zealot", ["zealot.talent.zealot_alpha"]), ["zealot"]);
  });

  it("adds the stimm tree when a hive scum build includes stimm picks", () => {
    assert.deepEqual(
      talentTreeIds("hive_scum", [
        "hive_scum.talent.broker_passive_first_target_damage",
        "hive_scum.talent.broker_stimm_combat_1",
      ]),
      ["hive_scum", "hive_scum-stimm"],
    );
  });
});
