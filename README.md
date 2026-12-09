# Hadron's Blessing

Darktide build intelligence. Maps community names to canonical game entities,
computes damage breakpoints via a 13-stage calculator, and scores builds
across 8 dimensions including survivability.

## Status: paused (2026-04-23)

Active development is paused at this boundary. The shipped surface is usable
as-is:

- **Engine:** entity resolution, synergy model, 8-dimension scoring,
  damage / stagger / cleave / toughness calculators, build audit / browse /
  compare. Full test suite green (~1430 tests, 0 failures).
- **Data:** 66 canonical build fixtures (eight classes, at least 8 each),
  3545 resolved / 0 unresolved / 200 non_canonical selections. Entity corpus
  and generated artifacts are pinned to the `Aussiemon/Darktide-Source-Code`
  snapshot `53cc427` (game version 1.14.1), recorded in
  `data/ground-truth/source-snapshots/manifest.json`. `.source-root` must point
  at a clean checkout of that revision.
- **CLI:** `hb analyze` installed from the release tarball runs the full
  pipeline on a Games Lantern URL, a canonical build JSON, or a raw scrape.
  Normal flows do not require `GROUND_TRUTH_SOURCE_ROOT`.
- **Website:** SvelteKit static site on GitHub Pages. List, detail, and
  compare pages render the checked-in fixture corpus. Detail + list routes
  use the "Imperial Dataslate" theme; the compare page is still on the
  original `panel-strong` theme.
- **BetterBots:** `data/exports/bot-weapon-recommendations.json` and
  `data/builds/bot/*.json` are in sync with `../BetterBots`'s
  `bot_profile_templates.lua` as of the last commit.

What's open and parked: see [`docs/roadmap.md`](docs/roadmap.md). The main
gaps are website bring-your-own-build import (`#6 Plan 4`), the compare-page
IA pass (`#26`), and the hover-card rollout (`#25`). None block use of the
existing tooling.

If you're picking this up again later, start with this README and
[`docs/roadmap.md`](docs/roadmap.md). `AGENTS.md` / `CLAUDE.md` still apply
for agent sessions.

## User CLI

The public CLI surface is one command:

```bash
hb analyze <gameslantern-url|build.json> [--json]
```

It accepts:

- a Games Lantern build URL
- a canonical build JSON file
- a raw scrape-shaped build JSON file

Normal `hb analyze` flows work from the shipped repo data and do **not**
require `GROUND_TRUTH_SOURCE_ROOT`.

Examples:

```bash
hb analyze https://darktide.gameslantern.com/builds/9a565016-bd70-4fe0-8c82-1080bc73412e/veteran-squad-leader
hb analyze data/builds/09-psyker-2026.json
hb analyze data/sample-build.json --json
```

Default output is human-readable. Use `--json` for machine-readable output.

## Install

The supported end-user install path is the release tarball:

```bash
npm install -g hadrons-blessing-0.1.0.tgz
hb analyze data/sample-build.json
```

For local development from a clone:

```bash
npm install
npm run build
npm run analyze -- data/sample-build.json
```

## Maintainer Commands

The repo still exposes lower-level maintainer tooling through `npm run ...`.
Those commands remain useful for refresh, validation, and debugging, but they
are not the public MVP surface.

Commands that read the pinned decompiled source require a clean
`Aussiemon/Darktide-Source-Code` checkout via `GROUND_TRUTH_SOURCE_ROOT`:

```bash
GROUND_TRUTH_SOURCE_ROOT=../Darktide-Source-Code npm run resolve -- --query "Warp Rider" --context '{"kind":"talent","class":"psyker"}'
GROUND_TRUTH_SOURCE_ROOT=../Darktide-Source-Code npm run audit -- data/builds/08-zealot-chorus-swiss-knife.json
GROUND_TRUTH_SOURCE_ROOT=../Darktide-Source-Code make check
```

Source-root-dependent commands:

- `resolve`
- `audit`
- `canonicalize`
- `reresolve`
- `index:build` / `index:check` / `test` / `check`
- `trees:build` / `breeds:build` / `profiles:build` / `stagger:build`
- source refresh / freeze workflows that rebuild generated artifacts

Source-root-free analysis commands:

- `hb analyze`
- `npm run analyze -- <target>`
- `npm run score -- <build.json>`
- `npm run list -- data/builds`
- `npm run diff -- <a> <b>`
- `npm run recommend -- analyze-gaps <build.json>`

Useful maintainer examples:

```bash
npm run score -- data/builds/08-zealot-chorus-swiss-knife.json --text
npm run recommend -- analyze-gaps data/builds/08-zealot-chorus-swiss-knife.json
GROUND_TRUTH_SOURCE_ROOT=../Darktide-Source-Code npm run calc -- data/builds/08-zealot-chorus-swiss-knife.json --json
GROUND_TRUTH_SOURCE_ROOT=../Darktide-Source-Code npm run edges:build
GROUND_TRUTH_SOURCE_ROOT=../Darktide-Source-Code npm run trees:build
```

Website browser smoke flow:

```bash
# terminal 1: serve static preview
make website-preview

# terminal 2: open compare page in named Playwright session
make website-smoke ARGS='open-compare 09-psyker-2026 01-veteran-havoc40-2026'

# terminal 2: inspect current page
make website-smoke ARGS='snapshot'
make website-smoke ARGS='screenshot'

# terminal 2: close browser session
make website-smoke ARGS='close'
```

Notes:

- `scripts/website-smoke.sh` defaults to `PLAYWRIGHT_CLI_SESSION=hb-website`, `HB_WEBSITE_HOST=127.0.0.1`, `HB_WEBSITE_PORT=4173`
- the Playwright CLI wrapper must exist and be executable at `~/.codex/skills/playwright/scripts/playwright_cli.sh`
- under Codex, browser launch and local port binding usually require sandbox escape; run these commands outside sandbox if you hit Chromium or `listen EPERM` errors

## Coverage snapshot

Current entity coverage at `darktide-source.53cc427` (3261 total: 2475 non-tree + 786 tree_node):

| Domain    | Entities | Tree Nodes | Aliases | Edges | Notes |
|-----------|----------|------------|---------|-------|-------|
| Shared    | 1180 | — | 312 | 2222 | weapons, weapon traits, weapon perks, curio perks, blessing families, stat nodes, classes, buffs |
| Psyker    | 260 | 106 | 152 | 302 | full tree DAG with exclusive_with edges |
| Ogryn     | 263 | 97 | 171 | 294 | tree DAG |
| Arbites   | 267 | 109 | 161 | 335 | tree DAG |
| Hive Scum | 253 | 83 | 173 | 309 | tree DAG + stimm lattice |
| Skitarii  | 281 | 101 | — | 369 | tree DAG; display names from the loc dump, no GL aliases |
| Sister Novitiate | 272 | 103 | — | 396 | tree DAG; GL nodes resolve by icon path; no display names until a 1.14 loc dump |
| Zealot    | 248 | 91 | 96 | 291 | tree DAG |
| Veteran   | 237 | 96 | 81 | 307 | tree DAG |

Entity counts include each domain's buff entities. Tree edges are generated from Lua
source via `npm run edges:build`; `belongs_to_tree_node` edges for talents without a
ground-truth entity are skipped (none are skipped at this snapshot).

All 66 build fixtures are stored in canonical build shape: the original
cross-class corpus plus later additions per class (every class has at least
8, Psyker 10), all re-extracted from live Games Lantern pages with full talent
trees. Builds 59–66 are Sister Novitiate.

Audit totals across all 66 fixtures: **3545 resolved / 0 unresolved / 200
non_canonical / 0 ambiguous**. The checked-in fixture set no longer has any
`unresolved` selections. Two `non_canonical` selections are build 06's
`Blood Redemption` and `Punishment`, talents the 1.13 zealot tree removed. The
rest are six curio cosmetic base labels whose concrete runtime variants are
collapsed by the
Games Lantern scrape: `Blessed Bullet`, `Gilded Inquisitorial Rosette`,
`Gilded Mandible`, `Guardian Nocturnus`, `Laurel of the Righteous`, and
`Scrap of Scripture`. The `curio_dump` live dump mod in
[darktide-devkit](https://github.com/hummat/darktide-devkit) confirms 21 such
ambiguous base labels in the full curio catalog.

## Roadmap

Full roadmap (completed + parked) lives in [`docs/roadmap.md`](docs/roadmap.md).
MVP-level gap analysis is in [`docs/mvp.md`](docs/mvp.md).

## License

MIT
