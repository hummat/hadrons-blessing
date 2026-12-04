/**
 * Breakpoint categories for action-map keys.
 *
 * Action maps key plain hits by action category (`light_attack`,
 * `heavy_attack`, `push`, ...) and hits that need a weapon state or trigger
 * by `<category>:<mode>` (`light_attack:special_active`,
 * `heavy_attack:special_active_explosion`, `weapon_special:toggle`, ...).
 * Mode variants count as "special": they are not part of the sustained
 * light/heavy moveset.
 */

const BASE_CATEGORY: Readonly<Record<string, string>> = {
  light_attack: "light",
  action_swing: "light",
  action_swing_right: "light",
  action_swing_up: "light",
  push_followup: "light",
  heavy_attack: "heavy",
  shoot_hip: "light",
  shoot_zoomed: "light",
  shoot_charged: "heavy",
  weapon_special: "special",
  push: "push",
  action_overheat_explode: "special",
};

const NON_MELEE_BASES: Readonly<Record<string, true>> = {
  shoot_hip: true,
  shoot_zoomed: true,
  shoot_charged: true,
  action_overheat_explode: true,
};

/** Breakpoint category of an action-map key, or null for unscored keys. */
export function actionCategory(key: string): string | null {
  const sep = key.indexOf(":");
  const category = BASE_CATEGORY[sep === -1 ? key : key.slice(0, sep)];
  if (!category) return null;
  return sep === -1 ? category : "special";
}

/**
 * Category of the action a key's hit comes from, mode ignored:
 * `heavy_attack:special_active_explosion` is a heavy attack. Null for
 * unscored keys.
 */
export function baseActionCategory(key: string): string | null {
  const sep = key.indexOf(":");
  return BASE_CATEGORY[sep === -1 ? key : key.slice(0, sep)] ?? null;
}

/**
 * Whether the key belongs to the melee moveset (shots and overheat
 * explosions excluded). Area hits inside melee keys (explosions, chain
 * lightning, shouts) are told apart by their variant `aoe`.
 */
export function isMeleeSweepKey(key: string): boolean {
  const sep = key.indexOf(":");
  const base = sep === -1 ? key : key.slice(0, sep);
  return base in BASE_CATEGORY && !NON_MELEE_BASES[base];
}
