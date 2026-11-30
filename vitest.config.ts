import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          include: ["src/**/*.test.ts"],
          exclude: ["**/node_modules/**", "src/**/*.browser.test.ts"],
        },
      },
      {
        extends: true,
        optimizeDeps: {
          include: [
            "@tanstack/query-async-storage-persister",
            "@tanstack/query-persist-client-core",
          ],
        },
        test: {
          name: "browser",
          include: ["src/**/*.browser.test.ts"],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            screenshotFailures: false,
            // Every engine with a SharedWorker, and Chromium twice: once as it
            // ships, without a `close` event on MessagePort, and once with the
            // Blink flag that adds it, so the suite covers both how a terminated
            // worker is noticed where the event exists and how requests time
            // out where it doesn't.
            instances: [
              {
                browser: "chromium",
                name: "browser (chromium, close event)",
                provider: playwright({
                  launchOptions: { args: ["--enable-blink-features=MessagePortCloseEvent"] },
                }),
              },
              { browser: "chromium" },
              { browser: "firefox" },
              { browser: "webkit" },
            ],
          },
        },
      },
    ],
  },
});
