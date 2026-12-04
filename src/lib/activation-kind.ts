/**
 * How an action-map hit is reached, for checklist scoring.
 *
 * Base hits belong to the plain moveset. Mode variants
 * (`<category>:<mode>`, see action-category.ts) need a weapon state or a
 * trigger; how freely that state is available decides which checklist
 * entries the hit may answer.
 */

import { actionCategory } from "./action-category.js";
import type { ActionAoe, ActionVariant } from "./action-aoe.js";

/**
 * - `base`: plain moveset hit (including always-sticky hits).
 * - `sustained`: special state the player can hold indefinitely (toggles).
 * - `area`: hit that lands on every target in an explosion, chain or shout.
 * - `limited`: single-target hit from a special state bounded by a
 *   duration, an activation count, charges, a cooldown or heat.
 * - `unclassified`: none of the above can be read from the data.
 */
export type ActivationKind = "base" | "sustained" | "area" | "limited" | "unclassified";

const AREA_AOE = new Set<ActionAoe["kind"]>(["explosion", "chain", "shout"]);

/**
 * `weapon_special` metadata fields (from `weapon_special_tweak_data` and
 * `weapon_template.special_charge_template`) that bound the special state:
 * - `active_duration`: deactivates when the duration ends
 *   (utilities/weapon_special.lua:9-17).
 * - `num_activations`: deactivates after that many activations
 *   (utilities/weapon_special.lua:21-25).
 * - `max_charges`, `max_num_charges`, `num_charges_to_activate`,
 *   `num_charges_to_consume_on_activation`: activation spends charges that
 *   refill over time or on hits (weapon_special_hit_charges.lua:32-38,
 *   weapon_special_block_charges.lua:33-39,
 *   weapon_special_kill_count_charges.lua:136,
 *   weapon_special_explode_on_impact_cooldown.lua:55-59, 116-118).
 * - `cooldown`: charges come back only after it
 *   (weapon_special_explode_on_impact_cooldown.lua:60, 119).
 * - `special_charge_template`: the active state builds heat and drops at
 *   lockout (weapon_special_charging.lua:33-62).
 */
const LIMIT_FIELDS = [
  "active_duration",
  "num_activations",
  "max_charges",
  "max_num_charges",
  "num_charges_to_activate",
  "num_charges_to_consume_on_activation",
  "cooldown",
  "special_charge_template",
] as const;

/**
 * Classify one hit from the variant's own data:
 * - `aoe.kind` explosion, chain or shout on a mode variant, or on a
 *   `weapon_special` key: `area`. Area kinds on other base keys (an arc
 *   rifle's primary fire) stay `base`.
 * - mode `base` or `sticky` (always_sticky, no special needed): `base`.
 * - mode `toggle` (attunement held until toggled back): `sustained`.
 * - modes starting with `special_active`: `limited` when the
 *   `weapon_special` metadata carries any LIMIT_FIELDS entry, `sustained`
 *   when it names a special class without one, `unclassified` without
 *   metadata.
 * - anything else: `unclassified`.
 */
export function activationKind(
  key: string,
  mode: string,
  aoe: ActionAoe | undefined,
  weaponSpecial: Record<string, unknown> | null | undefined,
): ActivationKind {
  if (aoe && AREA_AOE.has(aoe.kind) && (mode !== "base" || actionCategory(key) === "special")) return "area";
  if (mode === "base" || mode === "sticky") return "base";
  if (mode === "toggle") return "sustained";
  if (mode.startsWith("special_active")) {
    if (!weaponSpecial) return "unclassified";
    return LIMIT_FIELDS.some((f) => weaponSpecial[f] != null) ? "limited" : "sustained";
  }
  return "unclassified";
}

/** Kind of the hit `profile` under action-map key `key`. */
export function hitActivation(
  actionMap: { variants?: ActionVariant[]; weapon_special?: Record<string, unknown> | null },
  key: string,
  profile: string,
): ActivationKind {
  const variant = actionMap.variants?.find((v) => v.key === key && v.profile === profile);
  return activationKind(key, variant?.mode ?? "base", variant?.aoe, actionMap.weapon_special);
}

/** What a checklist entry asks of a hit. */
export interface ChecklistTarget {
  /** Damage, stagger or cleave entry. */
  check: "damage" | "stagger" | "cleave";
  /** Whether the target breed is horde (`horde` or `roamer` tag). */
  horde: boolean;
  /** Hit zone of a damage entry. */
  hitZone?: string;
}

/**
 * Whether a hit of this kind may answer a checklist entry:
 * - `base`, `sustained`: every entry.
 * - `area`: every entry except head checks.
 * - `limited`: single elite or special targets only (damage or stagger),
 *   never horde, cleave or stagger-of-horde entries.
 * - `unclassified`: none.
 * Hits without a kind (older matrices) count as `base`.
 */
export function activationCounts(kind: ActivationKind | undefined, target: ChecklistTarget): boolean {
  switch (kind ?? "base") {
    case "base":
    case "sustained":
      return true;
    case "area":
      return target.hitZone !== "head";
    case "limited":
      return target.check !== "cleave" && !target.horde;
    default:
      return false;
  }
}
