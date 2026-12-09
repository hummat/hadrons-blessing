import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import {
  extractBuildFromHtml,
  parseItemCardLines,
  normalizeScrapedClass,
  postProcessTalentNodes,
  slugToName,
  validateRawScrape,
} from "../cli/extract-build.js";

describe("extractBuildFromHtml (saved Games Lantern page, SVG talent tree)", () => {
  const url = "https://darktide.gameslantern.com/builds/a2118fdf-ca77-4118-b1da-50a382e9c59f/meta-voltaic-mauler";
  const html = readFileSync(
    new URL("../../tests/fixtures/gameslantern/meta-voltaic-mauler.html", import.meta.url),
    "utf8",
  );

  it("extracts title, class, talents, weapons and curios", async () => {
    const raw = await extractBuildFromHtml(html, url);

    assert.equal(raw.url, url);
    assert.equal(raw.title, "META Voltaic Mauler");
    assert.equal(raw.author, "Wolfnacht");
    assert.equal(raw.class, "skitarii");
    assert.deepEqual(validateRawScrape(raw), []);

    assert.equal(raw.talents.active.length, 30);
    assert.equal(raw.talents.inactive.length, 67);
    const keystone = raw.talents.active.find((t: { slug: string }) => t.slug === "power-overload");
    assert.equal(keystone?.tier, "keystone");
    assert.match(keystone?.icon ?? "", /cryptic_overload_keystone\.webp$/);
    const ability = raw.talents.active.find((t: { slug: string }) => t.slug === "voltaic-emitter");
    assert.equal(ability?.tier, "ability");

    assert.deepEqual(
      raw.weapons.map((w: { name: string; blessings: { name: string }[] }) => [w.name, w.blessings.map((b) => b.name)]),
      [
        ["Branx Mk III Arc Maul", ["Enhanced Voltaic Arcs", "Execution"]],
        ["Branx Mk IV Arc Rifle", ["Enhanced Voltaic Arcs", "Dumdum"]],
      ],
    );
    assert.equal(raw.curios.length, 3);
    assert.match(raw.description, /\S/);
  });

  it("takes the talent slug from ability links that carry a patch segment", async () => {
    const patched = html.replace(/\/abilities\/([a-z0-9-]+)"/g, '/abilities/depths-of-the-damned/$1"');
    assert.notEqual(patched, html, "fixture should contain ability links to rewrite");
    const raw = await extractBuildFromHtml(patched, url);

    const keystone = raw.talents.active.find((t: { slug: string }) => t.slug === "power-overload");
    assert.equal(keystone?.tier, "keystone", "slug must drop the patch segment to match the class tree");
    assert.equal(keystone?.name, "Power Overload");
    assert.equal(raw.talents.active.length + raw.talents.inactive.length, 97);
  });
});

describe("slugToName", () => {
  it("keeps known special-case Games Lantern names readable", () => {
    assert.equal(slugToName("scriers-gaze"), "Scrier's Gaze");
    assert.equal(slugToName("marksmans-focus"), "Marksman's Focus");
  });
});

describe("normalizeScrapedClass", () => {
  it("drops the archetype suffix GL now puts in base-class model images", () => {
    assert.equal(normalizeScrapedClass("zealot preacher"), "zealot");
    assert.equal(normalizeScrapedClass("ogryn skullbreaker"), "ogryn");
    assert.equal(normalizeScrapedClass("hive scum"), "hive scum");
    assert.equal(normalizeScrapedClass("arbites"), "arbites");
  });
});

describe("postProcessTalentNodes", () => {
  it("preserves source hints while deriving name and tier", () => {
    const [activeTalent] = postProcessTalentNodes([
      {
        slug: "exploit-weakness",
        frame: "/images/sites/darktide/talents/frames/circular_frame.webp",
        icon: "https://gameslantern.com/storage/sites/darktide/exporter/talents/veteran/default/veteran_crits_apply_rending.webp",
      },
    ], "veteran");

    assert.deepEqual(activeTalent, {
      slug: "exploit-weakness",
      frame: "/images/sites/darktide/talents/frames/circular_frame.webp",
      icon: "https://gameslantern.com/storage/sites/darktide/exporter/talents/veteran/default/veteran_crits_apply_rending.webp",
      name: "Exploit Weakness",
      tier: "talent",
    });
  });

  it("promotes keystones from the class talent tree without dropping icon hints", () => {
    const [keystone] = postProcessTalentNodes([
      {
        slug: "focus-target",
        frame: "/images/sites/darktide/talents/frames/circular_frame.webp",
        icon: "https://gameslantern.com/storage/sites/darktide/exporter/talents/veteran/keystone/veteran_improved_tag.webp",
      },
    ], "veteran");

    assert.equal(keystone.name, "Focus Target");
    assert.equal(keystone.tier, "keystone");
    assert.match(keystone.icon, /veteran_improved_tag\.webp$/);
  });

  it("keys keystone status on the class: a slug from another class's tree stays a talent", () => {
    const [node] = postProcessTalentNodes([
      { slug: "focus-target", frame: "/images/sites/darktide/talents/frames/circular_frame.webp" },
    ], "zealot");

    assert.equal(node.tier, "talent");
  });

  it("promotes Until Death, a keystone node in the 1.13 zealot tree (zealot_tree.lua:68)", () => {
    const [node] = postProcessTalentNodes([
      { slug: "until-death", frame: "/images/sites/darktide/talents/frames/circular_frame.webp" },
    ], "zealot");

    assert.equal(node.tier, "keystone");
  });
});

describe("validateRawScrape", () => {
  it("returns empty array for complete scrape", () => {
    const raw = {
      title: "Test Build",
      class: "veteran",
      weapons: [{ name: "Weapon" }],
      talents: { active: [{ slug: "talent" }], inactive: [] },
    };
    assert.deepEqual(validateRawScrape(raw), []);
  });

  it("reports all missing fields for empty scrape", () => {
    const raw = {
      title: "",
      class: "",
      weapons: [],
      talents: { active: [], inactive: [] },
    };
    const problems = validateRawScrape(raw);
    assert.equal(problems.length, 4);
    assert.ok(problems.includes("title not found"));
    assert.ok(problems.includes("class not detected"));
    assert.ok(problems.includes("no weapons extracted"));
    assert.ok(problems.includes("no talents extracted"));
  });

  it("reports only missing fields for partial scrape", () => {
    const raw = {
      title: "Test Build",
      class: "veteran",
      weapons: [{ name: "Weapon" }],
      talents: { active: [], inactive: [] },
    };
    assert.deepEqual(validateRawScrape(raw), ["no talents extracted"]);
  });

  it("accepts inactive-only talent scrapes", () => {
    const raw = {
      title: "Test Build",
      class: "veteran",
      weapons: [{ name: "Weapon" }],
      talents: { active: [], inactive: [{ slug: "talent" }] },
    };
    assert.deepEqual(validateRawScrape(raw), []);
  });
});

describe("parseItemCardLines", () => {
  it("keeps suffix-range weapon perks out of blessing slots", () => {
    const item = parseItemCardLines([
      "Nomanus Mk VI Electrokinetic Force Staff",
      "Transcendant",
      "Increase Ranged Critical Strike Chance by 2-5%",
      "10-25% Damage (Flak Armoured Enemies)",
      "Surge",
      "Critical Hits have a chance to fire 2 shots on the next attack instead of one.",
      "Warp Nexus",
      "Increases Critical Chance by 5-20% based on current Peril.",
    ]);

    assert.deepEqual(item, {
      name: "Nomanus Mk VI Electrokinetic Force Staff",
      rarity: "Transcendant",
      perks: [
        "Increase Ranged Critical Strike Chance by 2-5%",
        "10-25% Damage (Flak Armoured Enemies)",
      ],
      blessings: [
        {
          name: "Surge",
          description: "Critical Hits have a chance to fire 2 shots on the next attack instead of one.",
        },
        {
          name: "Warp Nexus",
          description: "Increases Critical Chance by 5-20% based on current Peril.",
        },
      ],
    });
  });

  it("keeps non-percent range perks out of blessing slots", () => {
    const item = parseItemCardLines([
      "Catachan Mk III Combat Blade",
      "Transcendant",
      "1-2 Stamina",
      "5-20% Sprint Efficiency",
      "Uncanny Strike",
      "+24% Rending on Enemy Weak Spot Hit for 3.5s. Stacks 5 times.",
      "Precognition",
      "+60% Finesse Damage for 2s on successful Dodge.",
    ]);

    assert.deepEqual(item, {
      name: "Catachan Mk III Combat Blade",
      rarity: "Transcendant",
      perks: [
        "1-2 Stamina",
        "5-20% Sprint Efficiency",
      ],
      blessings: [
        {
          name: "Uncanny Strike",
          description: "+24% Rending on Enemy Weak Spot Hit for 3.5s. Stacks 5 times.",
        },
        {
          name: "Precognition",
          description: "+60% Finesse Damage for 2s on successful Dodge.",
        },
      ],
    });
  });
});
