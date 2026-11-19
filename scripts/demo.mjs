/**
 * The desktop app with sample data instead of a real account, for trying
 * the UI: `pnpm demo`. It runs the dev build under its own "demo" profile,
 * so it never touches a real account, and the UI talks to the same sample
 * data as the browser preview. What you do there stays until you sign out.
 */
import { spawn } from "node:child_process";

// pnpm is a .cmd script on Windows, which Node only starts through a shell.
// The command is fixed text, nothing from outside.
// nosemgrep: javascript.lang.security.detect-child-process.detect-child-process, spawn-shell-true
const child = spawn("pnpm", ["tauri", "dev"], {
  stdio: "inherit",
  shell: process.platform === "win32",
  env: { ...process.env, VITE_SELFCHAT_DEMO: "1", SELFCHAT_PROFILE: "demo" },
});
child.on("exit", (code) => process.exit(code ?? 0));
