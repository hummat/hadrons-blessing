# Hadron's Blessing

Darktide builds get shared as [Games Lantern](https://darktide.gameslantern.com/) pages, which list what someone picked but not what the picks add up to. Hadron's Blessing reads a build and works that out from the game's own data: how many hits each weapon needs against each enemy, how its attacks stagger and cleave, how much toughness the build keeps, and how well its talents, blessings and perks work together. It grades the build on eight scores, from perks and curios to role coverage and survivability. It matches every talent, weapon, blessing and perk to its definition in the game's [decompiled source](https://github.com/Aussiemon/Darktide-Source-Code) and takes the numbers from there.

## Browse builds

[The website](https://hummat.github.io/hadrons-blessing/) grades 66 community builds from Games Lantern, at least eight per class. A build's page shows its grade and the eight scores behind it, the loadout with seconds per kill for each weapon, the talents, the synergies between picks and a breakpoint matrix. Select two builds in the list to compare them side by side.

## Grade your own build

`npm run analyze` grades a build from a Games Lantern URL or a build JSON file. It prints how many picks it recognized, the grade, the build's gaps in role coverage and the talent families it underinvests in; `--json` prints the full scorecard. `npm link` puts the same command on your PATH as `hb analyze`.

You need Node.js 22, git and a Unix shell (Linux, macOS or WSL on Windows). The tool generates its game data from the decompiled source, at the revision this repo pins:

```sh
git clone https://github.com/Aussiemon/Darktide-Source-Code.git
git clone https://github.com/hummat/hadrons-blessing.git
cd hadrons-blessing
git -C ../Darktide-Source-Code checkout "$(node -p "require('./data/ground-truth/source-snapshots/manifest.json').git_revision")"
realpath ../Darktide-Source-Code > .source-root
npm install
make data                          # generates the game data
npx playwright install chromium    # only for Games Lantern URLs
npm run analyze -- https://darktide.gameslantern.com/builds/9a565016-bd70-4fe0-8c82-1080bc73412e/veteran-squad-leader
```

After a game update, run `git pull` here and `git -C ../Darktide-Source-Code fetch`, then check out the newly pinned revision as above and run `make data` again.

## Bot profiles for BetterBots

[BetterBots](https://github.com/hummat/BetterBots) 2.0 can give a bot your build. It reads custom profiles from `betterbots_profiles.json` in Darktide's config folder, `%APPDATA%\Fatshark\Darktide` on Windows. Save your build from Games Lantern, then turn it into a profile, which replaces a profile with the same id in that file:

```sh
# Linux; under WSL use /mnt/c/Users/<you>/AppData/Roaming/Fatshark/Darktide
CONFIG=~/.local/share/Steam/steamapps/compatdata/1361210/pfx/drive_c/users/steamuser/AppData/Roaming/Fatshark/Darktide
node dist/cli/extract-build.js <gameslantern-url> --json > my-build.json
npm run betterbots:profile -- my-build.json --out "$CONFIG/betterbots_profiles.json"
```

The id is the file name without a leading number (`--id` sets another), and BetterBots lists the profile as `user_<id>`. Curios stay out, since a build names curios rather than the items a bot needs. The exporter warns about stat nodes it cannot place. If the talents it can place no longer connect to the start of the class tree, it lists the disconnected ones and leaves the file alone.

## Development

Maintainer commands, the coverage of the game data and the roadmap are in [docs/development.md](docs/development.md).

## License

MIT
