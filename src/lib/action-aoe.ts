/**
 * Area-of-effect metadata attached to action-map variants
 * (`action_maps[].variants[].aoe`, written by extract-damage-profiles).
 *
 * Calculators use it to evaluate explosion and shout hits the way the
 * source applies them, and to report the area a hit covers.
 */

type Lerpable = number | number[];

export type ActionAoe =
  | { kind: "explosion"; template: string; radius: Lerpable | null; close_radius: Lerpable | null; damage_falloff: boolean; zone: "close" | "outer" }
  | { kind: "push"; radius: number | null; inner_angle: number | null; outer_angle: number | null; zone: "inner" | "outer" }
  | { kind: "shout"; template: string; shape: string | null; range: Lerpable | null; dot: Lerpable | null; close_radius: number | null }
  | { kind: "chain"; template: string | null; radius: Lerpable | null; max_jumps: number | null; max_targets: number | null };

export interface ActionVariant {
  key: string;
  action: string;
  mode: string;
  profile: string;
  aoe?: ActionAoe;
}

export function variantAoe(variants: ActionVariant[] | undefined, key: string, profile: string): ActionAoe | undefined {
  return variants?.find((v) => v.key === key && v.profile === profile && v.aoe)?.aoe;
}

function atQuality(value: Lerpable | null, quality: number): number | null {
  if (value === null) return null;
  return Array.isArray(value) ? value[0] + (value[1] - value[0]) * quality : value;
}

/**
 * How an explosion or shout hit lands, at its most favourable spot.
 * - Explosion close zone: no dropoff scalar, so power_distribution applies
 *   (weapon_system.lua:290-303, damage_profile.lua:420-436).
 * - Explosion outer zone and shouts: dropoff scalar 0 at the inner edge,
 *   so power_distribution_ranged near applies when present
 *   (weapon_system.lua:299-303, action_weapon_shout.lua:184-187,
 *   damage_profile.lua:401-419).
 * - Ranged armor modifiers apply whenever the profile defines them
 *   (damage_profile.lua:144-190); the attack type is explosion or the
 *   shout's, never ranged, so ranged stagger reduction does not apply
 *   (stagger_calculation.lua:104).
 * Returns null for other hits, which keep the weapon's own handling.
 */
export function areaHit(aoe: ActionAoe | undefined): { dropoffScalar: number | undefined } | null {
  if (!aoe || (aoe.kind !== "explosion" && aoe.kind !== "shout")) return null;
  return { dropoffScalar: aoe.kind === "explosion" && aoe.zone === "close" ? undefined : 0 };
}

/**
 * Hit zone an area hit lands on, whatever the player aims at: explosions
 * and chain lightning hit the center_mass actor (explosion.lua:146-151,
 * 220-225; chain_lightning.lua:501), shouts pass "torso"
 * (action_weapon_shout.lua:187). Null for hits that keep the aimed zone.
 */
export function areaHitZone(aoe: ActionAoe | undefined): string | null {
  if (!aoe) return null;
  if (aoe.kind === "explosion" || aoe.kind === "chain") return "center_mass";
  if (aoe.kind === "shout") return "torso";
  return null;
}

/**
 * Effective geometry at a weapon quality. Explosions from melee hits use
 * charge level 1, so the radius is the quality-lerped template radius
 * (explosion.lua:429-482; weapon_special_explode_on_impact.lua:84,
 * action_melee_explosive.lua:73).
 */
export function resolveAoe(aoe: ActionAoe, quality: number): Record<string, unknown> {
  switch (aoe.kind) {
    case "explosion":
      return { kind: aoe.kind, template: aoe.template, zone: aoe.zone, radius: atQuality(aoe.radius, quality), close_radius: atQuality(aoe.close_radius, quality), damage_falloff: aoe.damage_falloff };
    case "push":
      return { kind: aoe.kind, zone: aoe.zone, radius: aoe.radius, inner_angle: aoe.inner_angle, outer_angle: aoe.outer_angle };
    case "shout":
      return { kind: aoe.kind, template: aoe.template, shape: aoe.shape, range: atQuality(aoe.range, quality), dot: atQuality(aoe.dot, quality), close_radius: aoe.close_radius };
    case "chain":
      return { kind: aoe.kind, template: aoe.template, radius: atQuality(aoe.radius, quality), max_jumps: aoe.max_jumps, max_targets: aoe.max_targets };
  }
}
