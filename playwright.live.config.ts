import { defineConfig } from "@playwright/test";

// Browser-only navigation. The tests intercept the API and use synthetic data.
const deployed = process.env.VECTOR_NAVIGATION_URL;
const baseURL = deployed || "http://127.0.0.1:3001";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "navigation.spec.ts",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  workers: 1,
  retries: 0,
  reporter: "list",
  outputDir: "e2e/logs/live-navigation",
  use: {
    baseURL,
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH },
    serviceWorkers: "block",
    trace: "off",
    video: "off",
    screenshot: "off",
  },
  webServer: deployed ? undefined : {
    command: "npm start",
    url: baseURL,
    timeout: 90_000,
    reuseExistingServer: false,
  },
});
