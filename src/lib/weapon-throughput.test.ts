import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import {
  computeWeaponKillThroughput,
  listPlayerWeapons,
  loadWeaponThroughputData,
  weaponKillThroughputFor,
  type WeaponKillThroughput,
  type WeaponThroughputData,
} from "./weapon-throughput.js";

// A ranged pair whose community roles nobody disputes. Purgatus also guards
// the gas cone: its gas reaches the whole horde, so DoT runs on every target.
// Purgatus staff: "the best for clearing hordes" (Prima Games).
const HORDE_WEAPON = "forcestaff_p2_m1";
// Bolt pistol: "best special sniping tool... superb breakpoints" (nrgaa).
const ELITE_WEAPON = "boltpistol_p1_m1";

function assertSpecialistsHold(horde: WeaponKillThroughput, elite: WeaponKillThroughput): void {
  assert.ok(horde.horde_s_per_kill < elite.horde_s_per_kill, "horde weapon clears the horde faster");
  assert.ok(elite.elite_s_per_kill < horde.elite_s_per_kill, "elite weapon kills elites faster");
}

describe("weapon kill throughput", () => {
  it("ranks an uncontested horde weapon and elite weapon on their own strengths", () => {
    assertSpecialistsHold(weaponKillThroughputFor(HORDE_WEAPON)!, weaponKillThroughputFor(ELITE_WEAPON)!);
  });

  it("gives every player mark finite positive throughput and bot weapons none", () => {
    for (const name of listPlayerWeapons()) {
      const t = weaponKillThroughputFor(name);
      assert.ok(t, name);
      assert.ok(Number.isFinite(t.horde_s_per_kill) && t.horde_s_per_kill > 0, `${name} horde`);
      assert.ok(Number.isFinite(t.elite_s_per_kill) && t.elite_s_per_kill > 0, `${name} elite`);
    }
    assert.equal(weaponKillThroughputFor("bot_lasgun_killshot"), null);
    assert.equal(weaponKillThroughputFor("high_bot_autogun_killshot"), null);
  });

  it("slows both numbers and keeps the specialists apart when every breed's HP is scaled by one factor", () => {
    const data = loadWeaponThroughputData();
    const scaled: WeaponThroughputData = {
      ...data,
      calcData: {
        ...data.calcData,
        breeds: data.calcData.breeds.map((breed) => ({
          ...breed,
          difficulty_health: Object.fromEntries(
            Object.entries(breed.difficulty_health ?? {}).map(([d, hp]) => [d, hp * 1.5]),
          ),
        })),
      },
    };
    const base = computeWeaponKillThroughput([HORDE_WEAPON, ELITE_WEAPON], data);
    const tougher = computeWeaponKillThroughput([HORDE_WEAPON, ELITE_WEAPON], scaled);
    for (const name of [HORDE_WEAPON, ELITE_WEAPON]) {
      assert.ok(tougher.get(name)!.horde_s_per_kill > base.get(name)!.horde_s_per_kill, `${name} horde`);
      assert.ok(tougher.get(name)!.elite_s_per_kill > base.get(name)!.elite_s_per_kill, `${name} elite`);
    }
    assertSpecialistsHold(tougher.get(HORDE_WEAPON)!, tougher.get(ELITE_WEAPON)!);
  });
});
