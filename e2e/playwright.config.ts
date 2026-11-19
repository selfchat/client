import { defineConfig } from "@playwright/test";

/**
 * Two- and three-device UI tests: each device is a debug build of the app
 * with its own profile, data folder and web view folder, driven over the
 * web view's debugging port. See README.md.
 */
export default defineConfig({
  testDir: "tests",
  // Devices talk to each other; one test at a time keeps ports and the
  // network quiet.
  workers: 1,
  fullyParallel: false,
  timeout: 5 * 60 * 1000,
  expect: { timeout: 60 * 1000 },
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  outputDir: "test-results",
});
