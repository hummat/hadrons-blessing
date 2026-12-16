# AGENTS.md

AI agent instructions for the Hadron's Blessing project.

## Roles

The human owner (Matthias) provides high-level design directives, feature priorities, and architectural steering. All software engineering and software design decisions — implementation approach, data modeling, schema design, algorithm choice, error handling strategy, test design, etc. — are the AI agent's responsibility. Do not ask the human SWE/SWD/code questions; make the best decision, state your reasoning, and proceed. Escalate only when a decision requires domain knowledge about Darktide game mechanics that cannot be derived from the decompiled source, or when the decision has irreversible external consequences (e.g. pushing, publishing).

## What This Is

Source-backed Darktide entity resolution and build audit tooling. Maps community-facing names (talent labels, weapon names, blessing names, perks) to canonical internal IDs from the decompiled Darktide source (`Aussiemon/Darktide-Source-Code`).

This is a standalone project extracted from BetterBots. The long-term vision is a build intelligence platform: CLI + static web app for build ideation, creation, optimization, and debugging.

**Name etymology.** Hadron Thawn is the in-game Mechanicus tech-priest NPC who handles all weapon crafting in Darktide — naming the project after her positions it as the crafting/build-planning counterpart to her in-fiction role. Fallback name was "Omnissiah's Blessing".

**UX reference.** The build planner web app is modeled after [ranalds.gift](https://ranalds.gift) for Vermintide 2 — the closest existing community tool for the Fatshark *-tide* franchise. No equivalent exists for Darktide, which is the gap this project fills.

## Source Root Contract

All index builds and most tests require a pinned Darktide source checkout:

```bash
echo /path/to/Darktide-Source-Code > .source-root   # one-time setup (gitignored)
make check                                           # reads from .source-root
make data                                            # only the generated data hb analyze reads, no tests
make test                                            # or set env: GROUND_TRUTH_SOURCE_ROOT=... npm test
```

Current pin: `darktide-source.185d23f` (game version 1.14.3, recorded in `data/ground-truth/source-snapshots/manifest.json`).

CI checks out the revision the manifest pins (darktide-devkit's shared `darktide-source` action). An hourly `engine-drift` workflow runs `make source-check` against the newest upstream revision. When that revision differs from the pin, `scripts/source-check.sh` points the manifest at it (keeping the snapshot id), runs `make check` and fails if the check fails or a tracked file changes; the `engine-drift` issue stays open until a later run passes. A revision that changes no data passes, and the pin can stay until the next real change. Run it locally on a clean worktree; it leaves regenerated files in place for `git diff`. The cross-repo patch procedure is in darktide-devkit `docs/game-updates.md`.

Classes: eight class domains. Engine archetype names map to HB domains as `adamant` → `arbites`, `broker` → `hive_scum`, `cryptic` → `skitarii`, `dauntless` → `sister_novitiate`; the other four share their archetype name.

Never hardcode the source root. The Makefile reads `.source-root` as a fallback; the env var always takes precedence. Tests that require it are skipped when neither is set. Source-backed commands now also require the pinned checkout to have a clean tracked git worktree; local edits in `Darktide-Source-Code` invalidate the snapshot contract.

`npm test` alone runs ~914 tests but silently skips ~107 source-dependent integration tests (effects pipeline, talent settings parser, class-side manifest, GL alias coverage audit). Always use `make check` or `GROUND_TRUTH_SOURCE_ROOT="$(cat .source-root)" npm test` for full confidence (1028+ tests).

## Commands

```bash
npm install
npm test                                          # unit tests (no source root needed for most)
npm run edges:build                               # regenerate tree edges from Lua source
npm run trees:build                               # build class talent-tree DAG JSON from Lua source, with the game view's node sizes, frames, line colours and terms
npm run check                                     # build + index:build + test + index:check
make check                                        # full quality gate (edges:build + effects:build + breeds:build + profiles:build + check)
npm run effects:build                             # populate calc fields from Lua buff templates
npm run synergy -- data/builds/08-zealot-chorus-swiss-knife.json          # synergy analysis (text)
npm run synergy -- data/builds/08-zealot-chorus-swiss-knife.json --json   # synergy analysis (JSON)
npm run synergy -- data/builds/                                       # batch synergy (all builds)
npm run analyze -- data/sample-build.json                            # end-to-end user CLI surface (same as hb analyze)
npm run resolve -- --query "Warp Rider" --context '{"kind":"talent","class":"psyker"}'
npm run audit -- data/builds/08-zealot-chorus-swiss-knife.json
npm run canonicalize -- data/sample-build.json    # raw scrape → canonical build JSON
npm run reresolve -- --write data/builds          # batch re-resolve unresolved entries
npm run coverage                                  # domain/kind coverage summary
npm run inspect -- --id psyker.talent.psyker_damage_based_on_warp_charge
npm run export:bot-weapons                        # regenerate data/exports/bot-weapon-recommendations.json
npm run betterbots:sync                          # regenerate data/builds/bot/*.json and data/exports/bot-weapon-recommendations.json from ../BetterBots
npm run item-traits:build -- <item-catalog.json>  # rebuild data/ground-truth/item-trait-map.json from the item catalog darktide-devkit exports (python3 ../darktide-devkit/tools/item_catalog.py export --out <item-catalog.json>)
npm run report -- data/builds/08-zealot-chorus-swiss-knife.json           # human-readable text report
npm run report -- data/builds/08-zealot-chorus-swiss-knife.json --format md  # markdown report
npm run report -- data/builds/                                       # batch report (all builds)
npm run list                                                                    # list all builds (scorecard table)
npm run list -- --class psyker --sort breakpoint_relevance                      # filter + sort
npm run list -- --json                                                          # list as JSON (BuildSummary[])
npm run diff -- data/builds/08-zealot-chorus-swiss-knife.json data/builds/01-veteran-havoc40-2026.json          # compare two builds
npm run diff -- data/builds/08-zealot-chorus-swiss-knife.json data/builds/01-veteran-havoc40-2026.json --detailed  # with synergy + breakpoint diff
npm run diff -- data/builds/08-zealot-chorus-swiss-knife.json data/builds/01-veteran-havoc40-2026.json --json      # compare as JSON
npm run score -- data/builds/08-zealot-chorus-swiss-knife.json --json             # build scoring (with qualitative)
npm run score -- data/builds/08-zealot-chorus-swiss-knife.json --text             # build scoring (human-readable)
npm run recommend -- analyze-gaps data/builds/08-zealot-chorus-swiss-knife.json   # coverage gap analysis
npm run recommend -- swap-talent data/builds/08-zealot-chorus-swiss-knife.json --from <id> --to <id>  # talent swap delta
npm run recommend -- swap-weapon data/builds/08-zealot-chorus-swiss-knife.json --from <id> --to <id>  # weapon swap delta
npm run score:freeze                                                            # regenerate golden score snapshots
npm run scoring:calibrate                                                       # recalibrate score/grade cutoffs on data/builds (-- --check to verify)
npm run breeds:build                                                            # extract breed HP/armor/hitzones/stagger/hit_mass from Lua
npm run profiles:build                                                          # extract damage profiles/action maps from Lua
npm run calc -- data/builds/08-zealot-chorus-swiss-knife.json                     # breakpoint calculator (damage, default mode)
npm run calc -- data/builds/08-zealot-chorus-swiss-knife.json --json              # breakpoint calculator (JSON)
npm run calc -- data/builds/08-zealot-chorus-swiss-knife.json --compare data/builds/01-veteran-havoc40-2026.json  # compare two builds
npm run calc -- data/builds/                                                 # batch calc (all builds)
npm run calc -- data/builds/08-zealot-chorus-swiss-knife.json --mode stagger      # stagger analysis
npm run calc -- data/builds/08-zealot-chorus-swiss-knife.json --mode cleave       # cleave analysis
npm run calc -- data/builds/08-zealot-chorus-swiss-knife.json --mode toughness    # survivability analysis
npm run stagger -- data/builds/08-zealot-chorus-swiss-knife.json                  # stagger (alias)
npm run cleave -- data/builds/08-zealot-chorus-swiss-knife.json                   # cleave (alias)
npm run toughness -- data/builds/08-zealot-chorus-swiss-knife.json                # toughness (alias)
npm run calc:freeze                                                             # regenerate golden calc snapshots
npm run stagger:freeze                                                          # regenerate golden stagger snapshots
npm run cleave:freeze                                                           # regenerate golden cleave snapshots
npm run toughness:freeze                                                        # regenerate golden toughness snapshots
npm run stagger:build                                                             # extract stagger settings from Lua source
npm run perks:build                                                               # extract weapon perk and curio trait tier values from Lua source
npm run weapons:build                                                             # mirror website weapon art + emit static asset map
npm run gl-class-tree:build                                                       # scrape GL talent names + icon URLs, one current-tree build page per class
npm run icons:build                                                               # mirror the GL icon of every talent tree node, the node frames and the class start emblems + emit static asset maps
node dist/cli/extract-build.js <gl-url> --json    # live GL scrape → canonical (requires Playwright)
node dist/cli/extract-build.js <gl-url> --raw-json # live GL scrape → pre-canonical raw shape
# Website (run from website/)
cd website && npm run dev                                                         # local dev server
cd website && npm run build                                                       # production build → website/build/
cd website && npm run test                                                        # website tests (filter-sort)
make website-check                                                                # svelte-check (compiles the library first: generate-data.ts imports dist/); CI runs it
cd website && npx tsx scripts/generate-data.ts                                    # regenerate build summaries/details + copied tree DAGs + talent labels
make website-build                                                                # full pipeline: compile library → generate data → build site
make website-dev                                                                  # convenience: start dev server
```

## Data Architecture

```
data/ground-truth/
  entities/          # canonical entity records (one JSON per class/domain)
  aliases/           # alias records (display names → entity IDs)
  edges/             # relationships between entities
  evidence/          # source citations and justifications
  non-canonical/     # known-unresolved and display-only labels
  schemas/           # JSON Schema definitions for all record types
  source-snapshots/  # pinned source version metadata
  ui-strings.json    # English talent tree terms by loc key (tooltip type titles, view names), written by loc:apply
  generated/         # built artifacts (gitignored — regenerated by index:build, breeds:build, profiles:build, stagger:build, perks:build)
                     #   index.json         — entity index
                     #   breed-data.json    — breed HP (incl. havoc_40), armor, hitzones, difficulty scaling, stagger data, hit_mass; top-level `havoc` holds the modelled rank's challenge and tag health modifiers
                     #   damage-profiles.json — damage profiles, action maps, pipeline constants
                     #   stagger-settings.json — global stagger thresholds, categories, scalars
                     #   perk-tiers.json    — weapon perk and curio trait rank values (T1-T4) per slot
data/curated-scoring-opinion.json  # curated opinion, not game facts: curio trait ratings per class, with cited evidence
data/curated-breakpoint-checklist.json  # curated opinion, not game facts: breakpoint/stagger/cleave targets and weights, each with rationale and sources
data/exports/        # checked-in JSON artifacts for downstream consumers (BetterBots)
data/builds/         # 66 canonical build fixtures (at least 8 per class)
src/
  lib/               # typed library modules (.ts)
                     # resolve.ts, validate.ts, load.ts, normalize.ts,
                     # build-canonicalize.ts, blessing-pool.ts, build-classification.ts,
                     # build-classification-registry.ts, build-shape.ts,
                     # build-audit.ts, coverage.ts, inspect.ts,
                     # lua-tree-parser.ts, tree-edge-generator.ts,
                     # lua-data-reader.ts, talent-settings-parser.ts,
                     # condition-tagger.ts, buff-semantic-parser.ts,
                     # synergy-stat-families.ts, synergy-rules.ts,
                     # synergy-model.ts,
                     # damage-calculator.ts, breakpoint-checklist.ts,
                     # stagger-calculator.ts, cleave-calculator.ts,
                     # toughness-calculator.ts,
                     # index.ts (public API entry point)
  cli/               # CLI entry points (.ts, compiled to dist/cli/)
  generated/         # auto-generated types (schema-types.ts)
dist/                # compiled output (gitignored — regenerated by npm run build)
website/             # SvelteKit static site (separate npm package)
  src/routes/        # SvelteKit pages (+page.svelte, +page.ts)
  src/lib/           # shared types, filter-sort logic
  scripts/           # build-time data generation (generate-data.ts)
  static/data/       # pre-computed JSON (build-summaries.json — checked in)
  build/             # SvelteKit output (gitignored)
```

Entity ID format: `{domain}.{kind}.{internal_name}` — e.g. `psyker.talent.psyker_damage_based_on_warp_charge`

Shared cross-class entities use `shared` as domain: `shared.weapon.autogun_p1_m1`, `shared.gadget_trait.gadget_toughness_increase`. Family-level stat nodes: `shared.stat_node.toughness_boost`.

## Resolution States

- `resolved` — unambiguous match to a canonical entity
- `ambiguous` — multiple candidates above threshold, no winner
- `unresolved` — no match above threshold
- `proposed` — below threshold, best candidate surfaced with low confidence
- `non_canonical` — structurally unresolvable (e.g. multi-option guide labels listing alternatives). **Never** use as a parking spot for deferred work — missing aliases and unmodeled domains are `unresolved`.

## Known Coverage Gaps

**Curio cosmetic base labels** (198 `non_canonical` selections across the 66 build fixtures; 6 unique labels in the fixtures, 21 unique base labels confirmed by the runtime dump): the live runtime item catalog shows these as concrete variants like `Blessed Bullet (Caged|Casket|Reliquary)`. Games Lantern drops that suffix, so the scraped base label is structurally ambiguous rather than unresolved. Curio *perks* still resolve (`shared.gadget_trait.*`). The DMF mod for a one-shot live dump is `curio_dump` in [darktide-devkit](../darktide-devkit) (`mods/curio_dump/`).

**Residual fixture unresolveds:** none in the canonical 66-build fixture set. The last three unresolved entries were scrape-parser mistakes where the GL weapon perk string `Increase Ranged Critical Strike Chance by 2-5%` was misfiled into blessing slots; that extractor bug is fixed.

**Weapons with a single scraped perk (5 fixtures):** builds 03, 08, 11, 16 (ranged) and 21 (melee) each carry only one weapon perk, even though the live GL pages list two. The surviving perks are well-formed and resolve cleanly; the second row was dropped during scraping. The scoring pipeline handles missing perks correctly — it just understates perk coverage for these builds. Requires a re-scrape to confirm whether the extractor mis-classified the second row or GL itself omitted it.

**Skitarii (`skitarii` / archetype `cryptic`):** entities, tree DAG, tree edges, buff calc, and class base stats are source-generated, and English `ui_name`s come from the in-game localization dump. The classification registry maps the Skitarii GL slugs for abilities, blitzes, auras, keystones and their modifiers, and the class label `skitarii` has an alias. Build fixtures 43–45 and 54–58 are Skitarii. The breakpoint calculator skips the Arc Rifle, the Transonic Blades and the Phosphor Blast Pistol, so the calc snapshots for builds 44 and 45 have no weapons and build 43 only has the Arc Maul.

**Sister Novitiate (`sister_novitiate` / archetype `dauntless`, new in 1.14):** entities, tree DAG, tree edges, buff calc and class base stats are source-generated, and English `ui_name`s come from the 1.14 loc dump. Six of them stay unnamed because another entity keeps the name: the talents named `Lethal Proximity` (also a blessing), `Purge the Unclean` (also a zealot talent) and `Bloodlust` (also an arbites modifier), and the three that share `Shield of Aversion`: `dauntless_ability_prayer` and both dummy pools. The tree has no ability or blitz node. A build picks up to two faith acts (`ability_choice` nodes, HB kind `ability`; their modifiers `ability_choice_modifier` are `talent_modifier`), and Games Lantern badges each chosen act "Ability" or "Blitz" (`.darktide-slot-badge`); `classifySelectedNodes` takes the slot from that badge. A slot without an act gets the archetype's dummy pool (`dauntless_dummy_combat_ability_pool` / `dauntless_dummy_grenade_ability_pool`, `is_dummy_ability = true`), and the aura is always the archetype's base aura `dauntless_aura_base_02`, since the tree has no aura node. Those three entities are hand-written in `entities/sister_novitiate.json` with refs into `dauntless_archetype.lua` and `dauntless_talents.lua`; canonicalize finds them by `attributes.base_talent` and `coverage_slot`. GL talent nodes resolve by their icon path (`/<type dir>/<internal_name>.webp`) and GL weapons by their art file name, which is the weapon template, so the class needs no GL aliases. Build fixtures 59–66 are Sister Novitiate.

**Talent nodes removed by the 1.13.x trees:** class-side entities whose tree node no longer exists at `e46b892` were removed together with their edges and aliases. Fixture selections moved to the new ids for the 7 nodes that changed kind (for example `veteran.talent.veteran_extra_grenade` → `veteran.talent_modifier.veteran_extra_grenade`) and for 3 zealot renames that kept their `display_name` key. Build 06's `Blood Redemption` and `Punishment` have no 1.13.4 node; they are `non_canonical` and registered in `non-canonical/known-unresolved.json`.

**Games Lantern draws each build with the tree of the patch it was saved on:** an older build page still shows the old talents (psyker builds 09, 10, 12, 31 and 32 show `psyker_ranged_crits_vent` and miss three current talents). `gl-class-tree:build` tries a class's fixtures newest first and takes the first page that draws every non-stat node of the current trees (`data/ground-truth/generated/trees/`); when none does, it keeps the closest page and warns with the missing talents. Some pages also put a patch segment in their talent links (`/abilities/depths-of-the-damned/vultures-mark`, `/abilities/skitarii-class/...`); the extractor takes the last segment as the slug, since the full path turns into names like `Depths of the Damned/vultures Mark` that no alias matches.

**Stat nodes overcounted in pre-1.13 fixtures:** 1.13 removed most `base_*` stat nodes from the class trees (zealot, veteran and psyker keep 3 each, ogryn 1). The build fixtures were scraped before that, so 90 stat-node selections across 27 builds pick a `shared.stat_node.*` family that the class tree no longer has, or pick it more often than the tree offers. These selections still resolve, so audits stay clean, but scores for those fixtures overcount stat nodes until the builds are re-scraped. The damage calculator maps the Nth pick of a stat node to the Nth matching class talent in name order, so the excess picks add no damage.

## Known Scoring/Calculator Limitations

**Weapon blessing validation:** Blessing pools come only from the ground-truth edge graph (`weapon_has_trait_pool` → `instance_of`). A weapon with no source-backed pool gets `blessings.valid = null`. As of source 1.14.1 that is the bot-only weapons and the transonic knife/sword, whose bespoke trait files are empty.

**Melta beam:** the meltagun's beam deals one hit of its beam template's impact profile per auto-fire step (`action_shoot_beam.lua`), so its breakpoints count beam ticks. The beam's proximity burn and the Sister Novitiate holy damage over time are not modelled.

**Untiered curio traits:** The innate curio stats (`gadget_innate_health_increase`, `gadget_innate_max_wounds_increase`, `gadget_innate_toughness_increase`) and `gadget_stamina_increase` have empty rank buffs in `gadget_traits_common.lua`, so they carry no T1-T4. `scoreCurios` reports them with `tier: 0` and leaves them out of the average tier; their curated rating still counts. `perks:build` records their roll range from `gadget_buff_templates.lua` as `main_stat` (toughness 0.05-0.2, health 0.05-0.25, wounds 1, stamina 1-3).

**Curio main stat vs perk:** "+13-17% Toughness" (main stat) and "+2-5% Toughness" (perk) name the same stat. When a labelled value falls outside the resolved trait's source range, resolution (`pickTraitByValueRange` in `perk-tiers.ts`, used by canonicalize and `scoreCurios`) switches to the one trait of the same kind, slot and stat whose range holds it. Labels without a value keep the text match.

**lerped_stat_buff lerp factor:** `assembleBuildBuffStack` hardcodes `warp_charge` as the interpolation factor for all `lerped_stat_buff` effects. Validated: all 40 lerped effects in the corpus have null conditions, confirming warp_charge is the only interpolation variable in practice.

**talent population edge-only fallback:** If `_resolvedIds` is absent from synergy output (unlikely in production), the fallback counts only talents that participate in edges — isolated talents are invisible, inflating coherence scores.

**Cleave per-target damage falloff:** The profile extractor does not extract `targets[n]` per-target overrides from damage profiles (0/592 profiles have them). The cleave calculator uses the primary target's damage for all targets, which is conservative (real damage falls off for subsequent targets).

**Ranged breakpoint distance policy:** Breakpoint matrices no longer use one hidden `20m` default. Ranged entries now evaluate `sustained` at `ranged_close` (default 12.5m) and `aimed` / `burst` at the midpoint between `ranged_close` and `ranged_far` (default 21.25m). This is still a scoring policy assumption, not a source-backed combat-context fact.

**Survivability scoring policy:** The toughness calculator now feeds a class-relative `survivability` dimension. The score compares build profile vs baseline class profile at Damnation using effective HP, movement-state toughness, and recovery. It is still a scoring policy layer, not a direct source-backed combat truth.

**Havoc model (HP only):** Breakpoint matrices carry a `havoc_40` difficulty: Havoc rank 40 minion HP = base health at the rank's challenge × (1 + sum of the breed's tag modifiers: elite, special, interrupter, monster, horde). `breeds:build` parses it with no hand-typed values: rank → challenge from `Havoc.generate_havoc_data` (`scripts/utilities/havoc.lua`), rank → modifier levels from `havoc_modifier_config.lua`, level → value from `HavocSettings.modifier_templates`, tag → modifier from `GameModeExtensionHavoc.get_minion_health_modifier`. The rank → challenge and rank → modifier tables are the client's dev mirror of the backend data: live servers receive the modifier list and challenge in the backend's `havoc_data` string, so the model assumes the backend uses the same tables. The rank lives in `src/lib/havoc-difficulty.ts`. Not modelled: Havoc stagger-threshold overrides (`havoc_higher_stagger_thresholds`, ranks 16+), the horde hit-mass multiplier (`modify_horde_hit_mass`, up to ×2.7), the tougher-skin ranged damage reduction and other mutators. The stagger matrix excludes Havoc for that reason.

**Bot flags:** `src/lib/bot-flags.ts` derives `BOT:*` flags from each selected entity's extracted buff data (`calc` proc triggers, condition tags, stat names, keywords); blessings read the weapon trait the scorecard matched. Names and descriptions are never read, so an entity whose `calc` carries no such signal contributes no flag; fix the extraction instead of adding name patterns. Snapshots at `tests/fixtures/ground-truth/scores/` assert `bot_flags` deepEqual to lock the classifier against drift.

Each flag states a limitation BetterBots (BB) bots still have; premises cite `~/git/BetterBots`:
- `BOT:DODGE_CENTRIC_PLAYSTYLE`: two or more selections proc on or scale dodges or slides. Bots dodge only at random, cooldown-gated, in a random direction (`docs/bot/vanilla-capabilities.md:16`, `:349-362`), and never slide; BB adds no dodge timing.
- `BOT:NO_WEAKSPOT`: two or more selections pay out on melee weakspot hits. Bots aim melee at `bot_melee_aim_node`, default `j_spine` (`docs/bot/combat-actions.md:224`). Ranged weakspot dependence is not flagged: BB aims ranged shots at `j_head`/`j_spine` (#91, `scripts/mods/BetterBots/ranged_meta_data.lua:451-477`), but only for lasgun, autogun, bolter, bolt pistol, stub pistol/revolver, plasma, heavy stubber and galvanic families; shotguns, laspistols, autopistols, staffs and other ranged families still aim at the chest (`docs/bot/vanilla-capabilities.md:162`).
- `BOT:NO_POSITIONING`: a backstab selection, or two backstab/flank selections. Melee targeting has no angle awareness (`docs/bot/vanilla-capabilities.md:113`), and BB's own profiles swap backstab talents out (`scripts/mods/BetterBots/bot_profile_templates.lua:288-293`, `:413-420`).
- `BOT:NO_BLOCK_TIMING`: a selection procs on or is conditioned on a perfect block. Bots hold block while melee attackers are near and never time it (`docs/bot/vanilla-capabilities.md:15`, `:368-378`).
- `BOT:ABILITY_OK` / `BOT:ABILITY_MISSING`: whether both ability and blitz resolved. A resolution check only: BB drives every combat ability (`docs/classes/meta-builds-research.md:6`).

Retired: `BOT:NO_DODGE` (bots dodge natively), `BOT:NO_PERIL_MGT` (BB vents peril, `scripts/mods/BetterBots/weapon_action.lua:178-213`) and `BOT:AIM_DEPENDENT` (bots aim down sights, `docs/bot/vanilla-capabilities.md:19`; BB adds head aim). See `docs/classes/meta-builds-research.md:6`.

**Scorecard-deps degradation contract:** `loadScorecardDeps` warns (`console.warn`) and returns a partial deps object only when generated ground-truth/calc data is missing (ENOENT-class). Any other exception propagates. `analyzeScorecard` does the same per-dimension and records per-dimension failures in `ScorecardAnalysis.errors` (`synergy` / `calc` / `survivability`). Use `resetScorecardDepsCache()` in tests that need a clean singleton. Missing-data warnings exist so "data said no" and "no data loaded" are never confused.

## Adding New Entity Coverage

1. Add entity records to `data/ground-truth/entities/{domain}.json`
2. Add alias records to `data/ground-truth/aliases/{domain}.json` (or `shared.json`)
3. Add evidence records to `data/ground-truth/evidence/{domain}.json` for non-obvious mappings
4. Add edges to `data/ground-truth/edges/{domain}.json` for relationships
5. Add golden test cases to `tests/fixtures/ground-truth/resolver-golden.json`
6. Update coverage fixtures in `tests/fixtures/ground-truth/expected-*.json`
7. Run `make check` to verify

All `refs` fields in entity and evidence records must point to real file:line in the source root. The index build validates these.

### English names from the game

The decompiled source has loc keys but no English strings. After a patch, install the `loc_dump` mod from darktide-devkit (`../darktide-devkit/mods/loc_dump/`, see its README), start Darktide in English to the character-select screen, and it writes `<Darktide>/mods/loc_dump/loc-dump.json`. With the mod linked into the game's `mods` directory, `tools/autopilot.sh --stop-at main_menu --timeout 300 --mods autopilot,loc_dump` in darktide-devkit does the launch unattended and quits at character select. `npm run build && npm run loc:apply -- <loc-dump.json>` (add `--dry-run` to preview) then sets `ui_name` and fills null `loc_key` on talents, abilities, auras, keystones, talent modifiers, classes, weapons, perks, curio traits and blessing name families. It also writes the dump's talent tree terms (the tooltip title of each node type, the names of the talent and stimm views) to `ui-strings.json`, which `npm run trees:build` copies into each tree's `view`. Weapons match the catalog item `content/items/weapons/player/.../<internal_name>` and are named `<pattern> <mark> <family>`; an unfinished mark whose pattern is its template code (`P4` for `combatsword_p4_m2`) gets no name. Traits match through `item-trait-map.json`. Perk and curio-trait items have no display name key: their name is the description template without its `{param}` placeholders and trailing period (`{damage:%s} Damage (Maniacs)` gives `Damage (Maniacs)`), and their `loc_key` is the description key. The dump is the authority for display names: it replaces a differing existing `ui_name` and prints it as renamed. A name that holds only within a scope gets no `ui_name` (an existing one is dropped); instead loc:apply regenerates `provenance: "loc-dump"` aliases in `aliases/shared-guides.json`, one per name and scope: per weapon family for a blessing name family whose blessings carry different in-game names, per `slot` for perks and curio traits of different slots sharing a name (`Finesse`, `Strength`, the six `Damage (... Enemies)` perks on melee and ranged, `Block Efficiency` and `Sprint Efficiency` on melee and curio). It lists unresolved entities with a reason; entities the dump does not name keep their current `ui_name` (among perks and curio traits only `gadget_mission_reward_gear_instead_of_weapon_increase`, whose dump name is `++REDACTED++`). Rebuild the index afterwards (`npm run index:build`). `weapon-name-mapping.json` (Games Lantern names) only feeds GL weapon aliases for matching GL builds, never `ui_name`.

## Schemas

All records are validated against JSON schemas in `data/ground-truth/schemas/`. Never add a field that isn't in the schema. Never add a record that violates schema invariants (e.g. `loc_key` aliases cannot use `match_mode: fuzzy_allowed`; `inferred_ui_name` status is rejected on canonical entities).

## Build Fixtures

`data/builds/` contains 66 representative build JSON files (builds 01–66: the original 24-build cross-class set plus 4 additional Zealot fixtures, 4 additional Veteran fixtures, 6 additional Psyker fixtures, 4 additional Ogryn fixtures, 4 additional Arbites fixtures, 4 additional Hive Scum fixtures, 8 Skitarii fixtures and 8 Sister Novitiate fixtures; every class has at least 8) in canonical build shape. Each build stores `schema_version`, `title`, `class`, `provenance`, `ability`, `blitz`, `aura`, `keystone`, `talents[]`, `weapons[]`, and `curios[]`. Every selection carries `raw_label`, `canonical_entity_id`, and `resolution_status` (`resolved` / `unresolved` / `non_canonical`).

All 66 builds have been extracted from live GL pages with full talent trees, targeting Havoc 40 meta builds with diversity across keystones, weapons, and playstyles. Builds 53–58 were picked from each class's GL listing sorted by "Most viewed" (`/builds/<class>?sort=views`), current-patch (Depths of the Damned) builds only, in listing order, skipping builds already in the corpus, builds with no combat ability selected, and builds that repeat an existing fixture's ability, keystone and weapon pair. Builds 59–66 are the first eight Sister Novitiate builds of that listing at 1.14.1; no two share ability, keystone and weapons. Current fixture totals: 3545 resolved, 0 unresolved, 200 non_canonical. The checked-in fixture set no longer has any `unresolved` selections. The `non_canonical` bucket in the fixtures is build 06's two removed talents (see Known Coverage Gaps) and six curio cosmetic base labels whose concrete runtime variants are collapsed by the scrape: `Blessed Bullet`, `Gilded Inquisitorial Rosette`, `Gilded Mandible`, `Guardian Nocturnus`, `Laurel of the Righteous`, and `Scrap of Scripture`. The runtime dump confirms 21 such ambiguous base labels in the full curio catalog.

Frozen audit snapshots live in `tests/fixtures/ground-truth/audits/`. When the index or audit logic changes, re-freeze all snapshots with `npm run audit:freeze`. Do NOT use `npm run audit -- <file> > snapshot.json` — npm's stderr banner contaminates the JSON output.

Frozen calc snapshots live in `tests/fixtures/ground-truth/calc/`. Regression tests in `damage-calculator.test.ts` compare fresh `computeBreakpoints` output against these snapshots for every build. Re-freeze with `npm run calc:freeze` after pipeline changes.

## Canonical Build Shape

The canonical build format is the single shared shape consumed by `audit`, `score`, `canonicalize`, `reresolve`, and future website flows. Key design decisions:

- Decision-data only — no prose, no scrape artifacts
- Fixed structural slots: `ability`, `blitz`, `aura`, `keystone` (nullable)
- Flat `talents[]` for all other selected class-side nodes
- Blessings resolve to family-level IDs (`shared.name_family.blessing.*`), not concrete weapon-trait instances. One label can name several families (`Superiority` is `elite_kills_grants_stackable_power` on the crowbar and `elite_kills_grants_stackable_melee_power` on the Mechanicus power sword), so when the weapon has a source-backed trait pool that lacks the resolved family, `blessing-pool.ts` takes the best-ranked resolver candidate in the pool, else the one pooled family sharing a catalog item name (`item-trait-map.json`) with it
- Stat nodes resolve to family-level IDs (`shared.stat_node.*`), stripping GL positional numbers. Per-instance resolution deferred to tree DAG work.
- `ambiguous` is not a valid `resolution_status` in build files — if ingestion can't commit, store `unresolved`

## Synergy Model

`npm run synergy -- <build.json> [--json]` analyzes talent-weapon synergies. Produces structured output with synergy edges, anti-synergies, orphaned selections, and build coverage metrics.

**Architecture:** 3 modules in `src/lib/`:
- `synergy-stat-families.ts` — 241 stats mapped to 11 families (melee_offense, ranged_offense, general_offense, crit, toughness, damage_reduction, mobility, warp_resource, grenade, stamina, utility). Multi-membership supported.
- `synergy-rules.ts` — 5 pure-function rules: stat-family alignment, slot coverage, trigger-target chains, resource flow, orphan detection
- `synergy-model.ts` — orchestrator: selection resolution (direct calc, stat_node prefix match, blessing tier-4 traversal), stat aggregation (NHHI concentration, build identity, coverage gaps), output assembly. The stat_node prefix-match resolution path is mirrored in `damage-calculator.ts:assembleBuildBuffStack` for breakpoint accuracy.

**Coverage:** Effect-modeled coverage averages ~71.7% per build (56% min, 82% max) across the original 24-build baseline fixture set. Source-linked coverage averages ~89.1% (65% min, 97% max) on that same baseline. Blessing synergy remains partial because family-level blessing traversal still depends on `instance_of` → weapon_trait tier paths rather than full per-weapon runtime context.

**Output consumed by:** #9 (scoring) and #10 (recommendations). Design spec: `docs/superpowers/specs/2026-03-16-synergy-model-design.md`.

**Deferred:** Keyword affinity rule (no proficiency data in index), weak (1) strength edges, and genuine pairwise orphan/coverage semantics that remain after the `unknown_condition` cleanup. The current build corpus now has `0` opaque conditions in emitted entity calc data; remaining low-score cases are graph/model limitations, not raw condition-tagging failures.

Frozen synergy snapshots in `tests/fixtures/ground-truth/synergy/`. Re-freeze with `npm run synergy:freeze`.

## Build Scoring

`npm run score -- <build.json> [--json|--text]` produces a full scorecard with mechanical + qualitative dimensions.

**Mechanical:** `perk_optimality`, `curio_efficiency`. Perk tiers come from `data/ground-truth/generated/perk-tiers.json` (`npm run perks:build`, parsed from `weapon_perks_melee.lua`, `weapon_perks_ranged.lua` and `gadget_traits_common.lua` the way `TraitValueParser` formats them). A stale snapshot id throws and asks for a rebuild. Curio ratings (optimal/good/avoid per class) come from `data/curated-scoring-opinion.json`, keyed by gadget_trait internal name.

**Qualitative (from synergy model):** `talent_coherence` (talent-talent edges per talent, -0.5 per graph-isolated talent), `blessing_synergy` (edges involving a blessing per blessing, -1 per blessing in no edge), `role_coverage` (active stat families, -1 per coverage gap, -1 for melee/ranged ratio < 0.3). Each 1–5.

**Calculator-derived (from breakpoint matrix):** `breakpoint_relevance` (weighted share of the curated checklist met), `difficulty_scaling` (hold ratio: high-priority breakpoints met at Damnation plus met at Havoc 40 enemy HP, over twice the high-priority count; Auric shares Damnation's minion HP, so it no longer separates anything). Scored via `breakpoint-checklist.ts` against `data/curated-breakpoint-checklist.json` (curated opinion; each entry carries a `rationale` and `sources`).

**Survivability:** class-relative durability from the toughness calculator (effective HP, movement-state toughness, and recovery) at Damnation.

**Composite:** Sum of all 8 dimensions, scaled to /40 when survivability is present; without survivability the 7-dimension sum uses its own grade cutoffs. The scorecard carries the cutoffs it graded with as `grade_scale`.

**Calibration:** `data/scoring-calibration.json` holds every corpus-relative cutoff; the scorers read it, not constants. `npm run build && npm run scoring:calibrate` regenerates it from the Games Lantern meta builds in `data/builds/*.json` (bot fixtures in `data/builds/bot/` are scored but not calibrated on); `-- --check` fails if the committed file differs. Policy lives in `src/lib/calibrate-scoring.ts`, mechanics in `src/lib/scoring-calibration.ts`. `scoring-calibration.test.ts` fails when the corpus, source snapshot or scoring code no longer reproduces the file, so any scoring or corpus change means rerunning the command and refreezing score snapshots.
- The six continuous dimensions (talent edges per talent, blessing edges per blessing, active families, breakpoint share, difficulty hold ratio, survivability index) target quintiles: a 3 is a median meta build on that axis, a 5 its top fifth. Cutoffs sit on observed values chosen to minimise the gap to the targets, so tied values (family counts) never straddle a cutoff; the file records the realised shares. Penalties apply after bucketing.
- Letter grades target S top 10%, A next 30%, B next 35%, C next 20%, D bottom 5% of meta composites. A grade ranks a build against current meta builds; it is not an absolute quality bar.
- Kept fixed, with the reason recorded under `fixed` in the file: perk tier mapping (discrete source ranks, meta builds all roll T4), curio cutoffs (discrete curated ratings), stagger and cleave fractions (not in the composite, too few entries), penalty sizes, and the survivability index weights (0.5/0.25/0.25, cap 3).
- Equal dimension weights in the composite are an unvalidated modelling choice: nothing in the corpus says how to weight the axes.
- Judging rules: a rule that fires on more than half the meta corpus says nothing about a build, so it is fixed or removed. That retired the talent concentration bonus (fired on 83%) and the blessing-blessing bonus (98%), and made underinvested families corpus-relative (below). `rule_firing_rates` in the file lists every judging rule's current rate.

**Website verdict thresholds (UI opinion, `website/src/lib/verdict.ts`):** signature strengths are dimensions scoring >= 4 (top two meta quintiles), the risk bullet names the lowest dimension when it is 1 (bottom meta quintile), and effect-modeled coverage below 0.6 is flagged as a risk. These are presentation choices, not calibrated. The risk cut sits at 1 because at <= 2 it fired on 53 of 58 meta builds: with six quintile dimensions nearly every build has a second-quintile axis.

**Perk resolution:** A perk with a `canonical_entity_id` resolves directly. A bare label resolves through the weapon_perk / gadget_trait entities (game names from the loc dump, slot-scoped `loc-dump` aliases for names shared across slots) and their aliases: the full label first, then the label without its value, after `normalizePerkName()` rewrites the `"<stat> vs <target>"` form to the game's `"<stat> (<target>)"`. Community short forms (`DR vs Gunners`, `Damage (Carapace)`) resolve only where a build-fixture or GL alias carries them; there are no hand-typed perk names. Integration tests in `score-build.test.ts` verify the GL-scraped formats resolve.

Module: `src/lib/score-build.ts`. Frozen score snapshots in `tests/fixtures/ground-truth/scores/`. Re-freeze with `npm run score:freeze`.

**Curated opinion coverage:** `score-build.test.ts` checks that every curio rating names a real gadget_trait and every weapon role names a real weapon pattern.

## Build Recommendations

`npm run recommend -- <operation> <build.json> [--from <id> --to <id>] [--json]`

Three operations:
- `analyze-gaps` — coverage gap diagnosis (survivability, crit_chance_source, warp_charge_producer, slot_imbalance) + underinvested families: families at count <= 1 where at most 20% of the meta builds using that family also sit that low (`underinvested_families` in `data/scoring-calibration.json`). Plain `count <= 1` flagged 86% of meta builds, mostly stamina and grenade picks taken once.
- `swap-talent` — score delta + gained/lost synergy edges + tree reachability validation (parent_of + exclusive_with)
- `swap-weapon` — score delta + blessing cascade (same-family retains, cross-family removes) + available trait pool

**Deferred to v1.1:** `suggest-improvement` (brute-force candidate enumeration).

Module: `src/lib/build-recommendations.ts`. Formatter: `src/lib/recommend-formatter.ts`. Design spec: `docs/superpowers/specs/2026-03-17-scoring-and-recommendations-design.md`.

## Weapon Throughput (display only)

`src/lib/weapon-throughput.ts` gives every player weapon mark two build-independent numbers: seconds per kill against `mixed_melee_horde` (best sustained profile at its sustained rate, reloads included, cleave or area reach, native DoT) and seconds to kill an elite or special from a full magazine (geometric mean over those breeds, best of torso and weakspot). Damnation, quality 0.8, no buffs, perfect aim; attack rates come from `weapon-timing.json` per action-map key, and activated modes count by their `weapon_special` class from the source (module header has the rule). Heat and peril venting are not in the timing data, so heat never limits the rate. The scorecard carries them as `weapons[].throughput`, the text output prints `Throughput: <h> s/horde kill, <e> s/elite kill (not scored)`, the website shows them on the weapon card, and no score reads them.

The melta beam fires one damage tick per auto-fire step for its action's total_time and spends its ammunition once per beam (`only_consume_ammo_on_first_shot`), so its attack rate is ticks per second and its magazine holds four long beams. `weapon-timing.ts` has the rule in its header.

A role label (horde-clear, elite-killer, hybrid, control) derived from these calculators was tried and dropped: against 61 marks with a published community role the best rule (per hit) agreed on 27, the same rule on seconds on 17, and seconds for horde with hits for elites on 23.

## Stagger Calculator

`npm run stagger -- <build.json> [--text|--json]` computes stagger tiers for every weapon action against key breeds. Determines whether a weapon can interrupt specific enemies (e.g., "can this weapon stagger a Crusher out of overhead?").

**Architecture:** Mirrors the damage pipeline but uses `power_distribution.impact` instead of `.attack`. Computes impact power → applies impact ADM → applies breed stagger resistance/reduction → classifies stagger tier (none/light/medium/heavy) against per-breed thresholds.

**Data sources:** Per-profile `stagger_category` and `power_distribution.impact` from `damage-profiles.json`. Per-breed `stagger` object (resistance, reduction, thresholds, durations, immune times) from `breed-data.json`. Global stagger settings (type definitions, categories, rending multiplier) from `stagger-settings.json`.

**Scoring:** 3 stagger checklist entries in `curated-breakpoint-checklist.json` (Rager, Crusher, Mauler). Scored via `scoreStaggerRelevance()` in `breakpoint-checklist.ts`.

Module: `src/lib/stagger-calculator.ts`. CLI: `src/cli/stagger-build.ts`. Frozen snapshots in `tests/fixtures/ground-truth/stagger/`. Re-freeze with `npm run stagger:freeze`.

## Cleave Calculator

`npm run cleave -- <build.json> [--text|--json]` simulates multi-target melee sweeps. Given a weapon's cleave budget and a horde composition, determines how many enemies are hit and killed per swing.

**Architecture:** Resolves cleave budget from `cleave_distribution.attack` (lerped by quality). Simulates front-to-back sweep: each target consumes `hit_mass` from the budget until exhausted. Per-target damage computed via `computeHit` from the damage calculator.

**Horde compositions:** Two standard compositions defined as data — `mixed_melee_horde` (6 targets: poxwalkers, assault, melee) and `elite_mixed` (4 targets: assault, melee, rager). Sorted by hit_mass ascending.

**Known limitation:** Per-target damage falloff (`targets[n]` profile overrides) is not extracted. All targets receive primary target damage, which is conservative.

**Scoring:** 2 cleave checklist entries in `curated-breakpoint-checklist.json` (heavy 3+ kills, light 2+ kills in mixed horde). Scored via `scoreCleaveRelevance()` in `breakpoint-checklist.ts`.

Module: `src/lib/cleave-calculator.ts`. CLI: `src/cli/cleave-build.ts`. Frozen snapshots in `tests/fixtures/ground-truth/cleave/`. Re-freeze with `npm run cleave:freeze`.

## Toughness Calculator

`npm run toughness -- <build.json> [--text|--json]` computes survivability profiles. Given a build's defensive talents/blessings/curio perks, calculates effective toughness, damage reduction, effective HP, and toughness regeneration.

**Architecture:** Defender-side analysis. Collects DR sources from build entities (toughness_damage_taken_multiplier, damage_taken_multiplier, toughness_bonus, etc.). Computes multiplicative DR stacking, effective HP (health × wounds + toughness/DR), per-state TDR modifiers (dodge/slide/sprint), and coherency-based toughness regen rates.

**Data sources:** Per-class base stats (health, toughness, wounds per difficulty, state damage modifiers, regen rates) from `data/ground-truth/class-base-stats.json`. Build buff effects from the entity index.

**Curio sizing (endgame assumption):** A curio trait applies the stat values of its rank or main-stat roll, never the buff template's default `stat_buffs` (trait_override replaces those). Each build row is sized at its `value.max`, a fully upgraded curio, matching how `perk_optimality` treats T4 as the target. A row without a value (bot fixtures) takes the source maximum: the T4 rank of a perk, the top of a main stat's roll. Stacking follows `buff_settings.lua`: toughness_bonus, max_health_modifier, wounds, stamina and toughness_regen_rate_modifier add; damage_taken_by_<breed>_multiplier and toughness_regen_delay_multiplier multiply (two T4 gunner resists give x0.64). Per-breed multipliers are reported as `enemy_damage_taken_multipliers` and do not enter generic DR or effective HP; max stamina is reported as `max_stamina`.

**Scoring:** Feeds the `survivability` scorecard dimension via class-relative comparison against a stripped baseline build at Damnation.

Module: `src/lib/toughness-calculator.ts`. CLI: `src/cli/toughness-build.ts`. Frozen snapshots in `tests/fixtures/ground-truth/toughness/`. Re-freeze with `npm run toughness:freeze`.

## Build Browse and Compare

`npm run list [dir] [--class X] [--weapon X] [--grade X] [--sort X] [--reverse] [--json]` lists builds as a filterable, sortable scorecard table. `npm run diff -- <a> <b> [--detailed] [--json]` compares two builds with score deltas, structural diff, and optional analytical diff (synergy edges + breakpoint comparison).

**Architecture:** Two library modules (`build-list.ts`, `build-diff.ts`) backed by a shared `scorecard-deps.ts` helper for graceful degradation of synergy/calc data. Both modules exported from `index.ts` for #6 website consumption.

**`BuildSummary`** (from `build-list.ts`): flat table-row shape with file, title, class, ability, keystone, weapons, and all 8 scoring dimensions + composite + letter grade. Filtering: class (exact), weapon (substring on name/family), minGrade. Sorting: any dimension, descending default, nulls last.

**`BuildDiff`** (from `build-diff.ts`): score deltas (b - a for all 8 dimensions), structural diff (set operations on entity IDs for talents/weapons/blessings/curio_perks + slot diffs for ability/blitz/aura/keystone), and optional analytical diff (synergy edge set diff + breakpoint checklist HTK comparison).

Design spec: `docs/superpowers/specs/2026-03-31-build-browse-and-compare-design.md`.

## Classification Registry

`src/lib/build-classification-registry.ts` maps GL talent slugs to canonical build slots. Only slot-routing nodes need entries (abilities, blitz, auras, keystones, modifiers). Regular talents flow through to `talents[]` without registry entries. The registry is populated per-class from the decompiled source tree.

## Tech Stack

TypeScript (strict), Node.js ESM (`"type": "module"`). Compiled with `tsc` to `dist/`; CLI commands run via `node dist/cli/`. Tests run via `tsx --test` (not compiled). Runtime dependencies: `ajv`, `playwright`. Dev dependencies: `typescript`, `tsx`, and build/test tooling.

Library entry point: `src/lib/index.ts` (compiled to `dist/lib/index.js`) — public API for the website and downstream consumers.

Website: SvelteKit 2 + Svelte 5 + Tailwind CSS v4 + `@sveltejs/adapter-static` in `website/`. Deployed to GitHub Pages via GitHub Actions. Svelte Flow (xyflow) planned for synergy graph (v1 Plan 2).

## Decompiled Source

`Aussiemon/Darktide-Source-Code` — local at `../Darktide-Source-Code` relative to this repo. Pull before starting new entity work:

```bash
cd ../Darktide-Source-Code && git pull && cd -
```

Key paths for entity work:
- `scripts/ui/views/talent_builder_view/layouts/{class}_tree.lua` — talent tree node definitions (talent name, type, icon, exclusive groups)
- `scripts/settings/ability/archetype_talents/talents/{class}_talents.lua` — talent implementation details (buff definitions, display name loc keys)
- `scripts/settings/ability/archetype_talents/talents/base_talents.lua` — shared stat node definitions (138 passive buff templates across 14 families)
- `scripts/settings/equipment/weapons/` — weapon templates
- `scripts/settings/equipment/weapon_traits/` — blessing/perk templates
- `scripts/backend/item_definitions/` — backend item IDs
- `scripts/utilities/attack/damage_calculation.lua` — 13-stage damage pipeline (#5)
- `scripts/settings/damage/power_level_settings.lua` — scaling constants, ADM defaults, boost curves (#5)
- `scripts/settings/damage/armor_settings.lua` — armor types, rending multipliers (#5)
- `scripts/settings/damage/damage_profile_settings.lua` — lerp tables, cleave presets (#5)
- `scripts/settings/breed/breeds/{faction}/*_breed.lua` — breed HP, armor, hitzones (#5)
- `scripts/settings/difficulty/minion_difficulty_settings.lua` — difficulty scaling (#5)

## Roadmap

See [`docs/roadmap.md`](docs/roadmap.md) for the current implementation sequence, open issues, dependency chain, and completed milestones.

## BetterBots Integration

Issue `#4` resolved. `data/exports/` is the cross-repo handoff surface, and `data/builds/bot/` contains the checked-in canonical bot fixtures. BetterBots agents read exports via `../hadrons-blessing/data/exports/` or regenerate from BetterBots source via CLI (`npm run betterbots:sync`; `npm run export:bot-weapons` for export-only refreshes). The source of truth is `../BetterBots/scripts/mods/BetterBots/bot_profile_templates.lua` (`DEFAULT_PROFILE_TEMPLATES`). BetterBots names blessings, perks and curio traits by item id (`content/items/traits/...`, `content/items/perks/...`), and the item name often differs from the trait template it carries. `data/ground-truth/item-trait-map.json` holds that mapping from Darktide's backend item catalog; the decompiled source has no item definitions. When a sync fails with "not in the item trait map", start the current Darktide once so it caches the new catalog, export it with `python3 ../darktide-devkit/tools/item_catalog.py export --out <item-catalog.json>`, then run `npm run item-traits:build -- <item-catalog.json>`. See `data/exports/README.md` for the contract and `docs/superpowers/specs/2026-03-15-betterBots-integration-contract-design.md` for the original design spec.

**Weapon export scoring:** Picks are evaluated against 4 bot-incompatibility criteria: dodge-dependent, block-timing-dependent, weapon-special-dependent (until BetterBots #33), and weakspot-aim-dependent. The export declares `"assumes": "betterbots"` — ADS, peril, force staves, and melee selection are handled by BetterBots and are not exclusion criteria.

## No Unsourced Claims

Every factual claim about Darktide mechanics must be sourced from a file you've actually read. If you haven't read the source, say so — never guess. Entity IDs, talent names, field names, buff values — all must be verified against the decompiled source before being added to ground-truth data.

## Writing for readers

Decide what each text must convey before writing it, and keep only that. The README does two jobs: say what Hadron's Blessing does for a player and why it is worth using, then get it running. Release notes and issue comments state the change or finding in a few plain sentences. Details a reader may want (scoring rules, coverage counts, maintainer commands, source citations) go into supporting docs under `docs/` ([development.md](docs/development.md) for maintainer material), linked once; no reader should need them. Write README, release and website text for players, not developers.
