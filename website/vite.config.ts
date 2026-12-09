import adapter from "@sveltejs/adapter-static";
import tailwindcss from "@tailwindcss/vite";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

function pagesBasePath(path: string): "" | `/${string}` {
  if (!path) return "";
  if (!path.startsWith("/") || path.startsWith("//") || path.endsWith("/")) {
    throw new Error("BASE_PATH must be a site path such as /hadrons-blessing.");
  }
  return `/${path.slice(1)}`;
}

export default defineConfig(({ command, isPreview }) => ({
  plugins: [
    tailwindcss(),
    sveltekit({
      adapter: adapter({
        pages: "build",
        assets: "build",
        fallback: "404.html",
        precompress: false,
        strict: true,
      }),
      paths: {
        base: command === "serve" && !isPreview ? "" : pagesBasePath(process.env.BASE_PATH ?? ""),
      },
    }),
  ],
}));
