import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";

const host = process.env.TAURI_DEV_HOST;

/**
 * Serves the emoji list for the picker from the app itself, at
 * /emojibase/en/*.json, so it works offline and needs no CDN.
 */
function emojiData(): Plugin {
  const require = createRequire(import.meta.url);
  const files = ["en/data.json", "en/shortcodes/github.json"];
  const read = (f: string) => readFileSync(require.resolve(`emojibase-data/${f}`));
  return {
    name: "selfchat-emoji-data",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const f = files.find((f) => req.url === `/emojibase/${f}`);
        if (!f) return next();
        res.setHeader("Content-Type", "application/json");
        res.end(read(f));
      });
    },
    generateBundle() {
      for (const f of files) this.emitFile({ type: "asset", fileName: `emojibase/${f}`, source: read(f) });
    },
  };
}

/**
 * App builds (Tauri sets TAURI_ENV_PLATFORM) leave out the browser
 * preview's stand-in core, mock.ts and its sample data: the app always
 * talks to the real core, so they'd only take time to load and memory to
 * keep. `pnpm dev:browser` and demo builds keep them.
 */
function withoutPreviewCore(): Plugin | null {
  if (!process.env.TAURI_ENV_PLATFORM || process.env.VITE_SELFCHAT_DEMO === "1") return null;
  const stub = new URL("./app/core/no-mock.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
  return {
    name: "without-preview-core",
    enforce: "pre",
    resolveId(source, importer) {
      if (importer && /[\\/]app[\\/]core[\\/]/.test(importer) && /^\.\/mock(-communities)?$/.test(source)) return stub;
      return null;
    },
  };
}

// https://v2.tauri.app/start/frontend/vite/
export default defineConfig({
  plugins: [
    tanstackRouter({
      target: "react",
      autoCodeSplitting: true,
      routesDirectory: "./app/routes",
      generatedRouteTree: "./app/routeTree.gen.ts",
    }),
    react(),
    tailwindcss(),
    emojiData(),
    withoutPreviewCore(),
  ],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    target: process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "safari15",
    minify: !process.env.TAURI_ENV_DEBUG,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
    outDir: "dist",
    // The app, and the in-game overlay's small page of its own.
    rollupOptions: { input: ["index.html", "overlay.html"].map((f) => fileURLToPath(new URL(f, import.meta.url))) },
  },
});
