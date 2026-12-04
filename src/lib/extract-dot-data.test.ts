/**
 * Unit tests for the dots:build parsers, one per source pattern.
 */
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import {
  parseBreedDotMultiplier,
  parseBurninatingTemplates,
  parseBurninatingTraits,
  parseDotBuffs,
  parseFlamerGasTemplates,
  parseProcApplications,
  parseShotshellApplications,
  parseWeaponDotRefs,
} from "../cli/extract-dot-data.js";

const BUFFS = `local templates = {}
templates.flamer_assault = {
	class_name = "interval_buff",
	duration = 4,
	interval = 0.5,
	interval_stack_removal = true,
	max_stacks = 31,
	max_stacks_cap = 31,
	refresh_duration_on_stack = true,
	keywords = {
		buff_keywords.burning,
	},
	interval_func = function (template_data, template_context, template)
		local unit = template_context.unit

		if HEALTH_ALIVE[unit] then
			local damage_template = DamageProfileTemplates.burning
			local stack_multiplier = template_context.stack_count / template.max_stacks
			local smoothstep_multiplier = stack_multiplier * stack_multiplier * (3 - 2 * stack_multiplier)
			local power_level = smoothstep_multiplier * 500

			Attack.execute(unit, damage_template, "power_level", power_level, "damage_type", damage_types.burning, "attack_type", attack_types.buff)
		end
	end,
}
templates.neurotoxin_interval_buff3 = {
	class_name = "interval_buff",
	duration = 2.6,
	interval = 0.35,
	interval_stack_removal = true,
	max_stacks = 30,
	max_stacks_cap = 30,
	refresh_duration_on_stack = true,
	interval_func = function (template_data, template_context, template)
		local damage_template = DamageProfileTemplates.toxin_variant_3
		local stack_multiplier = template_context.stack_count / template.max_stacks
		local power_level = stack_multiplier * 500

		Attack.execute(unit, damage_template, "power_level", power_level, "damage_type", damage_types.toxin, "attack_type", attack_types.buff)
	end,
}
templates.shock_interval = {
	class_name = "interval_buff",
	interval = 0.3,
	max_stacks = 1,
	interval_func = function (template_data, template_context, template)
		Attack.execute(unit, DamageProfileTemplates.shock, "power_level", 500)
	end,
}
templates.needlepistol_p1_toxins = {
	class_name = "proc_buff",
	extra_dots_crit = 2,
	extra_dots_weakspots = 2,
	number_of_dots = 6,
	number_of_dots_special = 2,
	proc_events = {
		[buff_proc_events.on_hit] = 1,
	},
	special_disabled_hit_debuffs = {
		"neurotoxin_interval_buff3",
	},
	special_enabled_hit_debuffs = {
		"neurotoxin_interval_buff3",
		"toxin_death_explosion",
	},
	specific_check_proc_funcs = {
		[buff_proc_events.on_hit] = function (params, template_data, template_context)
			if not CheckProcFunctions.on_ranged_hit(params, template_data, template_context) then
				return false
			end

			return true
		end,
	},
}
templates.m2_toxins = table.clone(templates.needlepistol_p1_toxins)
templates.m2_toxins.special_enabled_hit_debuffs = {
	"neurotoxin_interval_buff3",
	"toxin_death_explosion_gas",
}
templates.m2_toxins.extra_dots_weakspots = 1
templates.m2_toxins.extra_dots_crit = 1
templates.phosphor_burn_on_ranged = {
	class_name = "proc_buff",
	proc_events = {
		[buff_proc_events.on_hit] = 1,
	},
	target_buff_data = {
		internal_buff_name = "flamer_assault",
		max_stacks = 1,
		num_stacks_on_proc = 1,
	},
	check_proc_func = CheckProcFunctions.all(CheckProcFunctions.on_item_match, CheckProcFunctions.on_ranged_hit),
}
templates.rending_on_hit = {
	class_name = "proc_buff",
	target_buff_data = {
		internal_buff_name = "rending_debuff",
		max_stacks = 1,
		num_stacks_on_proc = 1,
	},
}

return templates
`;

describe("parseDotBuffs", () => {
  it("reads tick data, profile and power curve from interval buffs that execute attacks", () => {
    const buffs = parseDotBuffs(BUFFS, "w.lua");
    assert.deepEqual(Object.keys(buffs).sort(), ["flamer_assault", "neurotoxin_interval_buff3"]);
    const burn = buffs.flamer_assault;
    assert.equal(burn.source, "w.lua:2");
    assert.equal(burn.interval, 0.5);
    assert.equal(burn.duration, 4);
    assert.equal(burn.max_stacks_cap, 31);
    assert.equal(burn.damage_profile, "burning");
    assert.equal(burn.damage_type, "burning");
    assert.equal(burn.power_curve, "smoothstep");
    assert.equal(burn.power_level_scale, 500);
    assert.deepEqual(burn.keywords, ["burning"]);
    assert.equal(buffs.neurotoxin_interval_buff3.power_curve, "linear");
    assert.equal(buffs.neurotoxin_interval_buff3.damage_type, "toxin");
  });
});

describe("parseProcApplications", () => {
  const dots = new Set(["flamer_assault", "neurotoxin_interval_buff3"]);
  const procs = parseProcApplications(BUFFS, "w.lua", dots, "weapon");

  it("reads number_of_dots procs and resolves clone patches", () => {
    assert.deepEqual(procs.needlepistol_p1_toxins.stacks, { base: 6, special: 2, crit: 2, weakspot: 2 });
    assert.equal(procs.needlepistol_p1_toxins.attack, "ranged");
    const m2 = procs.m2_toxins;
    assert.deepEqual(m2.stacks, { base: 6, special: 2, crit: 1, weakspot: 1 });
    assert.deepEqual(m2.debuffs, ["neurotoxin_interval_buff3"]);
    assert.deepEqual(m2.debuffs_special, ["neurotoxin_interval_buff3", "toxin_death_explosion_gas"]);
  });

  it("reads target_buff_data procs and drops procs without a DoT debuff", () => {
    const phosphor = procs.phosphor_burn_on_ranged;
    assert.deepEqual(phosphor.debuffs, ["flamer_assault"]);
    assert.equal(phosphor.stacks.base, 1);
    assert.equal(phosphor.application_max_stacks, 1);
    assert.equal(phosphor.attack, "ranged");
    assert.equal(procs.rending_on_hit, undefined);
  });
});

describe("flamer stack application", () => {
  it("reads gas templates with their DoT buff, stacks and direct-hit profile", () => {
    const gas = parseFlamerGasTemplates(`local flamer_gas_templates = {}
flamer_gas_templates.auto = {
	dot_buff_name = "flamer_assault",
	num_extra_stacks_crit = 1,
	num_stacks_base = 1,
	num_stacks_hit_mass_limit = 1,
	damage = {
		impact = {
			damage_profile = DamageProfileTemplates.default_flamer_assault,
		},
	},
}
return flamer_gas_templates
`, "g.lua");
    assert.deepEqual(
      { ...gas.auto, source: undefined },
      { name: "auto", source: undefined, dot_buff_name: "flamer_assault", num_stacks_base: 1, num_stacks_hit_mass_limit: 1, num_extra_stacks_crit: 1, damage_profile: "default_flamer_assault" },
    );
  });

  it("reads burninating lerp ranges and trait stat/perk rows", () => {
    const templates = parseBurninatingTemplates(`local weapon_burninating_templates = {
	flamer_p1_m1 = {
		initial_burn_delay = 0.1,
		max_stacks = {
			lerp_basic = 4,
			lerp_perfect = 20,
		},
		stack_application_rate = {
			lerp_basic = 0.5,
			lerp_perfect = 0.25,
		},
	},
}

return settings("WeaponBurninatingTemplates", weapon_burninating_templates)
`, "b.lua");
    assert.deepEqual(templates.flamer_p1_m1.max_stacks, { lerp_basic: 4, lerp_perfect: 20 });
    assert.equal(templates.flamer_p1_m1.source, "b.lua:2");
    const traits = parseBurninatingTraits(`local burninating_trait_templates = {}

burninating_trait_templates.flamer_p1_m1_burninating_stat = {
	{
		"max_stacks",
		{
			max = 0.75,
			min = 0.25,
		},
	},
}
burninating_trait_templates.flamer_p1_m1_burninating_perk = {
	{
		"max_stacks",
		0.1,
	},
}

return burninating_trait_templates
`, "t.lua");
    assert.deepEqual(traits.flamer_p1_m1_burninating_stat.values, { max_stacks: { min: 0.25, max: 0.75 } });
    assert.deepEqual(traits.flamer_p1_m1_burninating_perk.values, { max_stacks: 0.1 });
  });
});

describe("parseShotshellApplications", () => {
  it("reads buff_to_add shells with the pellet stack settings", () => {
    const shells = parseShotshellApplications(`local shotshell_templates = {}
shotshell_templates.shotgun_burninating_special = {
	num_pellets = 18,
	min_num_hits = {
		[armor_types.unarmored] = 6,
	},
	damage = {
		impact = {
			buff_to_add = "flamer_assault",
			max_stack_per_attack = 6,
			max_stacks = 10,
			stacks_per_pellet = 0.45,
			damage_profile = DamageProfileTemplates.shotgun_assault_burninating,
		},
	},
}
shotshell_templates.shotgun_p3_m1_hip_special = {
	damage = {
		impact = {
			buff_to_add = "shotgun_special_rending_debuff",
		},
	},
}
return shotshell_templates
`, "s.lua", new Set(["flamer_assault"]));
    assert.deepEqual(Object.keys(shells), ["shotgun_burninating_special"]);
    const shell = shells.shotgun_burninating_special;
    assert.equal(shell.max_stacks, 10);
    assert.equal(shell.max_stack_per_attack, 6);
    assert.equal(shell.stacks_per_pellet, 0.45);
    assert.equal(shell.damage_profile, "shotgun_assault_burninating");
    assert.deepEqual(shell.min_num_hits, { unarmored: 6 });
  });
});

describe("parseWeaponDotRefs", () => {
  it("reads on_equip buffs, flamer and shotshell actions with their enclosing action", () => {
    const weapon = parseWeaponDotRefs(`local weapon_template = {}
weapon_template.actions = {
	action_shoot_braced = {
		kind = "flamer_gas",
		fire_configuration = {
			flamer_gas_template = FlamerGasTemplates.auto,
		},
	},
	action_shoot_hip = {
		kind = "shoot_pellets",
		fire_configuration = {
			shotshell_special = ShotshellTemplates.shotgun_burninating_special,
		},
	},
}
weapon_template.burninating_template = "flamer_p1_m1"
weapon_template.base_stats = {
	burninating = { burninating_trait_templates.flamer_p1_m1_burninating_stat },
}
weapon_template.buffs = {
	on_equip = {
		"needlepistol_p1_toxins",
	},
}
`, "x.lua", "x");
    assert.deepEqual(weapon.on_equip_applications, ["needlepistol_p1_toxins"]);
    assert.equal(weapon.burninating_template, "flamer_p1_m1");
    assert.deepEqual(weapon.burninating_traits, ["flamer_p1_m1_burninating_stat"]);
    assert.deepEqual(weapon.flamer_actions, [{ action: "action_shoot_braced", kind: "flamer_gas", source: "x.lua:6", flamer_gas_template: "auto" }]);
    assert.equal(weapon.shotshell_actions[0].action, "action_shoot_hip");
    assert.equal(weapon.shotshell_actions[0].slot, "shotshell_special");
  });
});

describe("parseBreedDotMultiplier", () => {
  it("reads per-damage-type DoT multipliers keyed by breed name", () => {
    const parsed = parseBreedDotMultiplier(`local breed_name = "renegade_wizard"
local breed_data = {
	dot_damage_multiplier = {
		[damage_types.bleeding] = 0.3,
		[damage_types.warpfire] = 0.25,
	},
}
`);
    assert.deepEqual(parsed, { breed: "renegade_wizard", multipliers: { bleeding: 0.3, warpfire: 0.25 }, line: 3 });
  });
});
