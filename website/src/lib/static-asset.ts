import { asset } from "$app/paths";

// Generated build data and artwork maps provide asset paths at runtime.
// Keep the type assertion here; callers still handle assets that return 404.
export function staticAsset(path: string): string {
  return asset(path.replace(/^\/+/, "") as Parameters<typeof asset>[0]);
}
