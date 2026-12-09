import { asset } from "$app/paths";
import type { PageLoad } from "./$types";
import type { BuildSummary } from "#lib/types.ts";

export const load: PageLoad = async ({ fetch }) => {
  const res = await fetch(asset("data/build-summaries.json"));
  const builds: BuildSummary[] = await res.json();
  return { builds };
};
