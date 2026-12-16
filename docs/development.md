# Development

Agent sessions follow [AGENTS.md](../AGENTS.md), which also lists every `npm run` command. Open work is in [roadmap.md](roadmap.md), the MVP gap analysis in [mvp.md](mvp.md) and the scoring rules in [build-scoring-rubric.md](build-scoring-rubric.md).

## Source checkout

The entity data and every generated artifact are pinned to an `Aussiemon/Darktide-Source-Code` snapshot, recorded in `data/ground-truth/source-snapshots/manifest.json`. `.source-root` (or `GROUND_TRUTH_SOURCE_ROOT`) must point at a clean checkout of that revision.

## Maintainer commands

Commands that read the pinned decompiled source require that checkout:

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

Once `make data` (or `make check`) has generated the data, these run without the source:

- `hb analyze`
- `npm run analyze -- <target>`
- `npm run score -- <build.json>`
- `npm run list -- data/builds`
- `npm run diff -- <a> <b>`
- `npm run recommend -- analyze-gaps <build.json>`
- `npm run betterbots:profile -- <build.json> --out <file>`

Examples:

```bash
npm run score -- data/builds/08-zealot-chorus-swiss-knife.json --text
npm run recommend -- analyze-gaps data/builds/08-zealot-chorus-swiss-knife.json
GROUND_TRUTH_SOURCE_ROOT=../Darktide-Source-Code npm run calc -- data/builds/08-zealot-chorus-swiss-knife.json --json
GROUND_TRUTH_SOURCE_ROOT=../Darktide-Source-Code npm run edges:build
GROUND_TRUTH_SOURCE_ROOT=../Darktide-Source-Code npm run trees:build
```

## Website smoke test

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

- `scripts/website-smoke.sh` defaults to `PLAYWRIGHT_CLI_SESSION=hb-website`, `HB_WEBSITE_HOST=127.0.0.1`, `HB_WEBSITE_PORT=4173`.
- The Playwright CLI wrapper must exist and be executable at `~/.codex/skills/playwright/scripts/playwright_cli.sh`.
- Under Codex, browser launch and local port binding usually require a sandbox escape; run these commands outside the sandbox if you hit Chromium or `listen EPERM` errors.

## Coverage

Current entity coverage at `darktide-source.185d23f` (3261 total: 2475 non-tree + 786 tree_node):

| Domain    | Entities | Tree Nodes | Aliases | Edges | Notes |
|-----------|----------|------------|---------|-------|-------|
| Shared    | 1180 | — | 318 | 2222 | weapons, weapon traits, weapon perks, curio perks, blessing families, stat nodes, classes, buffs |
| Psyker    | 260 | 106 | 157 | 302 | full tree DAG with exclusive_with edges |
| Ogryn     | 263 | 97 | 200 | 294 | tree DAG |
| Arbites   | 267 | 109 | 164 | 335 | tree DAG |
| Hive Scum | 253 | 83 | 203 | 309 | tree DAG + stimm tree |
| Skitarii  | 281 | 101 | 97 | 369 | tree DAG; display names from the loc dump |
| Sister Novitiate | 272 | 103 | 101 | 396 | tree DAG; display names from the loc dump |
| Zealot    | 248 | 91 | 106 | 291 | tree DAG |
| Veteran   | 237 | 96 | 82 | 307 | tree DAG |

Entity counts include each domain's buff entities. Tree edges are generated from Lua source via `npm run edges:build`; `belongs_to_tree_node` edges for talents without a ground-truth entity are skipped (none are skipped at this snapshot).

All 66 build fixtures are stored in canonical build shape: the original cross-class corpus plus later additions per class (every class has at least 8, Psyker 10), all re-extracted from live Games Lantern pages with full talent trees. Builds 59–66 are Sister Novitiate.

Audit totals across all 66 fixtures: 3545 resolved / 0 unresolved / 200 non_canonical / 0 ambiguous. Two `non_canonical` selections are build 06's `Blood Redemption` and `Punishment`, talents the 1.13 zealot tree removed. The rest are six curio cosmetic base labels whose concrete runtime variants the Games Lantern scrape collapses: `Blessed Bullet`, `Gilded Inquisitorial Rosette`, `Gilded Mandible`, `Guardian Nocturnus`, `Laurel of the Righteous` and `Scrap of Scripture`. The `curio_dump` mod in [darktide-devkit](https://github.com/hummat/darktide-devkit) finds 21 such ambiguous base labels in the full curio catalog.
