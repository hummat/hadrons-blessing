-- HbLocDump: writes the English text behind the loc keys hadrons-blessing needs (catalog items,
-- talents, classes) to mods/HbLocDump/loc-dump.json, once per game session, after the main menu
-- is entered. The decompiled source holds only loc keys; the strings live in the game's string
-- resources, which only the running game can read. Import with `npm run loc:apply -- <file>`.
--
-- Darktide APIs (Aussiemon/Darktide-Source-Code e46b892):
-- - Localize(key): global installed by LocalizationManager.init
--   (scripts/managers/localization/localization_manager.lua:124). A key that no localizer knows
--   returns "<unlocalized \"key\": string not found>" (:227-231, :244-248); a key without the loc_
--   prefix returns the same marker with "missing 'loc_' prefix" (:250-255). Strings with {param}
--   placeholders log an error and substitute "param:undefined" when called without context
--   (:285-293), so those are written raw from LocalizationManager._lookup (:198-217).
-- - LocalizationManager.is_ready / language (:331, :327).
-- - MasterItems.get_cached / has_data / get_cached_version (scripts/backend/master_items.lua:446,
--   :464, :452). StateMainMenu.on_enter reads MasterItems.get_cached()
--   (scripts/game_states/game/state_main_menu.lua:29), so the catalog is loaded there; it is
--   fetched during sign-in by MasterItems.refresh (scripts/managers/data_service/services/account_service.lua:103).
-- - Weapon family / pattern / mark loc ids: item.weapon_*_display_name.loc_id, the fields
--   Items.weapon_lore_family_name and siblings read (scripts/utilities/items.lua:378-427).
-- - ArchetypeTalents[archetype][talent] with display_name / description
--   (scripts/settings/ability/archetype_talents/archetype_talents.lua:5-41).
-- - Archetypes[name].archetype_name / archetype_title (scripts/settings/archetype/archetypes.lua:24,
--   e.g. scripts/settings/archetype/archetypes/cryptic_archetype.lua:18,22).
-- - Version: APPLICATION_SETTINGS.game_version and content_revision or LOCAL_CONTENT_REVISION, as
--   StateBoot prints them (scripts/game_states/state_boot.lua:12-13); BUILD_IDENTIFIER
--   (scripts/game_states/boot/boot_state_set_globals.lua:26).

local mod = get_mod("HbLocDump")

local DIR = "./../mods/HbLocDump/"
local PATH = DIR .. "loc-dump.json"
local WEAPON_LORE_FIELDS = { "weapon_family", "weapon_pattern", "weapon_mark" }

local dumped = false
local armed = false

-- JSON string quoting, as FullSoloProbe capture.lua does it. Lua strings are UTF-8 bytes, so only
-- control characters, quotes and backslashes need escapes.
local ESCAPES = { ['"'] = '\\"', ["\\"] = "\\\\", ["\b"] = "\\b", ["\f"] = "\\f", ["\n"] = "\\n", ["\r"] = "\\r", ["\t"] = "\\t" }

local function quote(s)
	return '"' .. s:gsub('[%c"\\]', function(c)
		return ESCAPES[c] or string.format("\\u%04x", c:byte())
	end) .. '"'
end

local sorted_keys

-- Strings, numbers, and flat tables of them (talent format_values) as JSON.
local function scalar(value)
	if value == nil then
		return "null"
	end

	if type(value) == "table" then
		local parts = {}
		local keys = sorted_keys(value)

		for i = 1, #keys do
			parts[#parts + 1] = quote(tostring(keys[i])) .. ":" .. scalar(value[keys[i]])
		end

		return "{" .. table.concat(parts, ",") .. "}"
	end

	return quote(tostring(value))
end

sorted_keys = function(map)
	local keys = {}

	for key in pairs(map) do
		keys[#keys + 1] = key
	end

	table.sort(keys)

	return keys
end

-- One flat record: required fields are always written (null when missing), optional ones only when set.
local function encode_record(record, required, optional)
	local parts = {}

	for i = 1, #required do
		local field = required[i]

		parts[#parts + 1] = quote(field) .. ":" .. scalar(record[field])
	end

	for i = 1, #optional do
		local field = optional[i]

		if record[field] ~= nil then
			parts[#parts + 1] = quote(field) .. ":" .. scalar(record[field])
		end
	end

	return "{" .. table.concat(parts, ",") .. "}"
end

-- A map of records, one record per line so the dump diffs cleanly.
local function encode_section(out, name, map, required, optional, last)
	out[#out + 1] = "  " .. quote(name) .. ": {"

	local keys = sorted_keys(map)

	for i = 1, #keys do
		local key = keys[i]
		local separator = i < #keys and "," or ""

		out[#out + 1] = "    " .. quote(key) .. ": " .. encode_record(map[key], required, optional) .. separator
	end

	out[#out + 1] = "  }" .. (last and "" or ",")
end

local function localization_manager()
	local managers = rawget(_G, "Managers")

	return managers and managers.localization
end

-- English text for a loc key, or nil when the game has no string for it.
local function localize(key)
	if type(key) ~= "string" or key == "" then
		return nil
	end

	local manager = localization_manager()
	local ok, raw = pcall(manager._lookup, manager, key)

	if not ok or type(raw) ~= "string" then
		return nil
	end

	-- Macros ($name$) and parameters ({name:%s}) need a context; keep the raw text.
	if raw:find("[{$]") then
		return raw
	end

	local text = Localize(key)

	if type(text) ~= "string" or text:sub(1, 13) == "<unlocalized " then
		return nil
	end

	return text
end

-- Only string keys: some talent descriptions are per-index tables (talent_settings_broker.lua:83-86).
local function loc_key(value)
	return type(value) == "string" and value ~= "" and value or nil
end

local function text_record(display_name_key, description_key)
	display_name_key, description_key = loc_key(display_name_key), loc_key(description_key)

	return {
		display_name_key = display_name_key,
		display_name = localize(display_name_key),
		description_key = description_key,
		description = localize(description_key),
	}
end

-- Scalar format values, e.g. the stimm tier numeral behind "Spur {tier:%s}"
-- (talent_settings_broker.lua:28, cloned into ArchetypeTalents at broker_talents.lua:3195).
local function scalar_format_values(format_values)
	if type(format_values) ~= "table" then
		return nil
	end

	local values, any = {}, false

	for key, value in pairs(format_values) do
		local value_type = type(value)

		if type(key) == "string" and (value_type == "string" or value_type == "number") then
			values[key] = value
			any = true
		end
	end

	return any and values or nil
end

local function require_table(path)
	local ok, value = pcall(require, path)

	return ok and type(value) == "table" and value or nil
end

local function collect_items(MasterItems)
	local items, named = {}, 0

	for id, item in pairs(MasterItems.get_cached()) do
		if type(item) == "table" and type(item.display_name) == "string" and item.display_name ~= "" then
			local description_key = type(item.description) == "string" and item.description ~= "" and item.description or nil
			local record = text_record(item.display_name, description_key)

			if type(item.trait) == "string" and item.trait ~= "" then
				record.trait = item.trait
			end

			if type(item.weapon_template) == "string" and item.weapon_template ~= "" then
				record.weapon_template = item.weapon_template
			end

			for i = 1, #WEAPON_LORE_FIELDS do
				local field = WEAPON_LORE_FIELDS[i]
				local lore = item[field .. "_display_name"]
				local loc_id = type(lore) == "table" and lore.loc_id

				if type(loc_id) == "string" and loc_id ~= "" then
					record[field .. "_key"] = loc_id
					record[field] = localize(loc_id)
				end
			end

			items[id] = record

			if record.display_name then
				named = named + 1
			end
		end
	end

	return items, named
end

local function collect_talents(ArchetypeTalents)
	local talents, named = {}, 0

	for _, archetype_talents in pairs(ArchetypeTalents) do
		for talent_name, talent in pairs(archetype_talents) do
			-- base_talents are copied into every archetype (archetype_talents.lua:17-21); keep one.
			if not talents[talent_name] and type(talent) == "table" then
				local record = text_record(talent.display_name, talent.description)

				record.format_values = scalar_format_values(talent.format_values)

				talents[talent_name] = record

				if record.display_name then
					named = named + 1
				end
			end
		end
	end

	return talents, named
end

local function collect_archetypes(Archetypes)
	local archetypes = {}

	for name, archetype in pairs(Archetypes) do
		archetypes[name] = {
			archetype_name_key = archetype.archetype_name,
			archetype_name = localize(archetype.archetype_name),
			archetype_title_key = archetype.archetype_title,
			archetype_title = localize(archetype.archetype_title),
		}
	end

	return archetypes
end

local function open_file(path)
	-- DML keeps the io library in Mods.lua.io; FullSoloProbe capture.lua:181-183 found no global io early on.
	local mods = rawget(_G, "Mods")
	local io_lib = type(mods) == "table" and type(mods.lua) == "table" and mods.lua.io or rawget(_G, "io")

	if type(io_lib) ~= "table" or type(io_lib.open) ~= "function" then
		return nil, "no io library"
	end

	return io_lib.open(path, "w")
end

local TEXT_FIELDS = { "display_name_key", "display_name", "description_key", "description" }
local ITEM_OPTIONAL_FIELDS = {
	"trait",
	"weapon_template",
	"weapon_family_key",
	"weapon_family",
	"weapon_pattern_key",
	"weapon_pattern",
	"weapon_mark_key",
	"weapon_mark",
}
local ARCHETYPE_FIELDS = { "archetype_name_key", "archetype_name", "archetype_title_key", "archetype_title" }

local function ready()
	local manager = localization_manager()

	if not manager or not manager:is_ready() or type(rawget(_G, "Localize")) ~= "function" then
		return false
	end

	local MasterItems = require_table("scripts/backend/master_items")
	local ok, has_data = pcall(function()
		return MasterItems and MasterItems.has_data()
	end)

	return ok and has_data
end

local function dump()
	local MasterItems = require_table("scripts/backend/master_items")
	local ArchetypeTalents = require_table("scripts/settings/ability/archetype_talents/archetype_talents")
	local Archetypes = require_table("scripts/settings/archetype/archetypes")

	if not (MasterItems and ArchetypeTalents and Archetypes) then
		return nil, "could not require MasterItems, ArchetypeTalents or Archetypes"
	end

	local items, item_count = collect_items(MasterItems)
	local talents, talent_count = collect_talents(ArchetypeTalents)
	local archetypes = collect_archetypes(Archetypes)
	local settings = rawget(_G, "APPLICATION_SETTINGS") or {}
	local catalog_ok, catalog_version = pcall(MasterItems.get_cached_version)
	local out = { "{" }

	out[#out + 1] = '  "format": 1,'
	out[#out + 1] = '  "language": ' .. scalar(localization_manager():language()) .. ","
	out[#out + 1] = '  "game_version": ' .. scalar(settings.game_version) .. ","
	out[#out + 1] = '  "content_revision": ' .. scalar(settings.content_revision or rawget(_G, "LOCAL_CONTENT_REVISION")) .. ","
	out[#out + 1] = '  "engine_revision": ' .. scalar(rawget(_G, "BUILD_IDENTIFIER")) .. ","
	out[#out + 1] = '  "catalog_version": ' .. scalar(catalog_ok and catalog_version or nil) .. ","

	encode_section(out, "archetypes", archetypes, ARCHETYPE_FIELDS, {}, false)
	encode_section(out, "items", items, TEXT_FIELDS, ITEM_OPTIONAL_FIELDS, false)
	encode_section(out, "talents", talents, TEXT_FIELDS, { "format_values" }, true)

	out[#out + 1] = "}"
	out[#out + 1] = ""

	local file, open_error = open_file(PATH)

	if not file then
		return nil, tostring(open_error)
	end

	file:write(table.concat(out, "\n"))
	file:close()

	return item_count, talent_count
end

local function run_dump()
	local ok, item_count, talent_count = pcall(dump)

	if not ok then
		mod:echo("HbLocDump: failed: " .. tostring(item_count))
	elseif not item_count then
		mod:echo("HbLocDump: failed: " .. tostring(talent_count))
	else
		dumped = true
		mod:echo(string.format("HbLocDump: wrote %d items, %d talents to %s", item_count, talent_count, PATH))
	end
end

mod:command("hb_loc_dump", "HbLocDump: write mods/HbLocDump/loc-dump.json now", function()
	if ready() then
		run_dump()
	else
		mod:echo("HbLocDump: localization or item catalog not ready yet")
	end
end)

mod.on_game_state_changed = function(status, state_name)
	if status == "enter" and state_name == "StateMainMenu" then
		armed = true
	end
end

mod.update = function()
	if armed and not dumped and ready() then
		armed = false
		run_dump()
	end
end
