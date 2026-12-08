import { defineConfig } from "@playwright/test";

// Browser-only navigation of the real published frontend. All API traffic is
// intercepted by navigation.spec.ts, never using production data or writes.
export default defineConfig({
  testDir:"./e2e",
  testMatch:"navigation.spec.ts",
  timeout:120_000,
  expect:{timeout:15_000},
  workers:1,
  retries:0,
  reporter:"list",
  outputDir:"e2e/logs/live-navigation",
  use:{baseURL:"https://vectorprof-production.up.railway.app",serviceWorkers:"block",trace:"off",video:"off",screenshot:"off"},
});
