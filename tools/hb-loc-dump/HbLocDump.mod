return {
	run = function()
		if not rawget(_G, "new_mod") then
			error("HbLocDump must be lower than Darktide Mod Framework in your mod load order.")
		end

		new_mod("HbLocDump", {
			mod_script = "HbLocDump/scripts/mods/HbLocDump/HbLocDump",
			mod_data = "HbLocDump/scripts/mods/HbLocDump/HbLocDump_data",
		})
	end,
	packages = {},
}
