// Export a canonical build as a BetterBots custom bot profile.
// Usage: npm run betterbots:profile -- <build.json> [--id ID] [--name NAME] [--out FILE]
// Without --out the profile file is printed. With --out the profile is added to FILE (a
// profile with the same id is replaced), e.g.
// --out "$APPDATA/Fatshark/Darktide/betterbots_profiles.json".

import { existsSync, writeFileSync } from "node:fs";
import { isCliEntryPoint, runCliMain } from "../lib/cli.js";
import { loadJsonFile } from "../lib/load.js";
import {
  buildToUserProfile,
  loadProfileExportContext,
  mergeUserProfile,
  profileIdFromPath,
  type CanonicalBuild,
} from "../lib/betterbots-user-profile.js";

const USAGE = "Usage: export-betterbots-profile <build.json> [--id ID] [--name NAME] [--out FILE]";

export function main(argv: string[] = process.argv.slice(2)): void {
  let buildPath: string | undefined;
  const flags: Record<string, string> = {};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--id" || arg === "--name" || arg === "--out") {
      const value = argv[++index];
      if (value === undefined) throw new Error(`${arg} needs a value\n${USAGE}`);
      flags[arg.slice(2)] = value;
    } else if (buildPath === undefined && !arg.startsWith("--")) {
      buildPath = arg;
    } else {
      throw new Error(`unexpected argument "${arg}"\n${USAGE}`);
    }
  }
  if (!buildPath) throw new Error(USAGE);

  const build = loadJsonFile(buildPath) as CanonicalBuild;
  const { profile, warnings } = buildToUserProfile(
    build,
    { id: flags.id ?? profileIdFromPath(buildPath), name: flags.name, source: buildPath },
    loadProfileExportContext(),
  );
  for (const warning of warnings) {
    process.stderr.write(`warning: ${warning}\n`);
  }

  const out = flags.out;
  const existing = out && existsSync(out) ? loadJsonFile(out) : undefined;
  const text = `${JSON.stringify(mergeUserProfile(existing, profile), null, 2)}\n`;
  if (out) {
    writeFileSync(out, text);
    process.stderr.write(`Wrote BetterBots profile "${profile.id}" (user_${profile.id}) to ${out}\n`);
  } else {
    process.stdout.write(text);
  }
}

if (isCliEntryPoint(import.meta.url)) {
  await runCliMain("betterbots:profile", async () => {
    main();
  });
}
