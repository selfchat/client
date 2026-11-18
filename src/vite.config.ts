import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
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
  const files = ["en/data.json", "en/messages.json"];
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
  },
});
