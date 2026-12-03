# HbLocDump

A Darktide Mod Framework (DMF) mod that writes the English text behind the loc keys hadrons-blessing uses. The decompiled source holds only `loc_*` keys; the strings live in the game's string resources, which only the running game can read through `Localize`.

Once per game session, after the character-select screen (`StateMainMenu`) is entered and both the localization manager and the item catalog are ready, the mod writes `mods/HbLocDump/loc-dump.json` in the Darktide install and prints in chat:

```
HbLocDump: wrote N items, M talents to ./../mods/HbLocDump/loc-dump.json
```

`N` and `M` count entries whose display name the game could localize. The chat command `/hb_loc_dump` writes the file again at any later point.

## Install

Requires Darktide Mod Loader and DMF. The game language must be English; the importer rejects other languages.

1. Link this directory into the game's `mods` directory (Steam on Linux shown; adjust the game path):

   ```sh
   DARKTIDE="$HOME/.local/share/Steam/steamapps/common/Warhammer 40,000 DARKTIDE"
   ln -s "$HOME/git/hadrons-blessing/tools/hb-loc-dump" "$DARKTIDE/mods/HbLocDump"
   ```

   On Windows, copy the directory to `<Darktide>\mods\HbLocDump` instead.

2. Add a line `HbLocDump` to `<Darktide>/mods/mod_load_order.txt`. Any position works; DMF always loads first.

## Run

1. Launch Darktide and continue past the title screen to character select.
2. Wait for the chat line above.
3. The output is `<Darktide>/mods/HbLocDump/loc-dump.json`; with the symlink it is also `tools/hb-loc-dump/loc-dump.json`, which `.gitignore` excludes.
4. In hadrons-blessing: `npm run build && npm run loc:apply -- tools/hb-loc-dump/loc-dump.json` (add `--dry-run` to only print the counts), then `npm run index:build`.

Remove the `HbLocDump` line from `mod_load_order.txt` when done.

## Output

```json
{
  "format": 1,
  "language": "en",
  "game_version": "...",
  "content_revision": "...",
  "engine_revision": "...",
  "catalog_version": "139617",
  "archetypes": {
    "cryptic": {"archetype_name_key":"loc_class_cryptic_name","archetype_name":"...","archetype_title_key":"loc_class_cryptic_title","archetype_title":"..."}
  },
  "items": {
    "content/items/weapons/player/ranged/arc_rifle_p1_m1": {"display_name_key":"loc_arc_rifle_p1_m1","display_name":"...","description_key":"loc_arc_rifle_p1_m1_desc","description":"...","weapon_template":"arc_rifle_p1_m1","weapon_family_key":"loc_weapon_family_arc_rifle_p1_m1","weapon_family":"...","weapon_pattern_key":"loc_weapon_pattern_arc_rifle_p1_m1","weapon_pattern":"...","weapon_mark_key":"loc_weapon_mark_arc_rifle_p1_m1","weapon_mark":"..."},
    "content/items/traits/bespoke_arc_rifle_p1/ammo_refill_from_reserve_on_crit": {"display_name_key":"loc_trait_bespoke_ammo_refill_from_reserve_on_crit","display_name":"...","description_key":"...","description":"...","trait":"weapon_trait_bespoke_arc_rifle_p1_ammo_from_reserve_on_crit"}
  },
  "talents": {
    "cryptic_discharge": {"display_name_key":"loc_talent_cryptic_discharge","display_name":"...","description_key":"loc_talent_cryptic_discharge_desc","description":"..."}
  }
}
```

- `items`: every catalog item with a non-empty `display_name`. Perk and curio-trait items mostly have an empty `display_name` and are left out.
- `talents`: every talent in `ArchetypeTalents`, all archetypes, keyed by talent name.
- A text field is `null` when the game has no string for the key. Strings with `{param}` placeholders or `$macro$` tokens are written raw, without parameters.
- The version fields are `null` when the game does not set them.
