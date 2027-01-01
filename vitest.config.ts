import { playwright } from "@vitest/browser-playwright";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/** The file at `path`, relative to this one, as an alias's replacement. */
function file(path: string) {
  return fileURLToPath(new URL(path, import.meta.url));
}

export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          include: ["{src,docs}/**/*.test.ts", "scripts/*.test.mjs"],
          exclude: ["**/node_modules/**", "**/*.browser.test.ts"],
        },
      },
      {
        extends: true,
        // The logout recipe imports this package and TanStack's by the names an
        // application does. The package is the built one, as in the rest of the
        // browser tests; TanStack's React package re-exports `QueryClient`.
        resolve: {
          alias: [
            {
              find: /^@sjpnz\/query-shared-worker-persister$/,
              replacement: file("dist/index.js"),
            },
            {
              find: /^@sjpnz\/query-shared-worker-persister\/query-persister$/,
              replacement: file("dist/query-persister.js"),
            },
            { find: /^@tanstack\/react-query$/, replacement: "@tanstack/query-core" },
          ],
        },
        plugins: [
          {
            name: "logout-recipe-pages",
            configureServer(server) {
              // An empty page for each tab the logout tests open.
              server.middlewares.use("/tab", (_request, response) => {
                response.setHeader("Content-Type", "text/html");
                response.end("<!doctype html><title>Tab</title>");
              });
              // Where the recipe sends a tab that has logged out. Answering with
              // no content leaves the page it came from running, as a slow server
              // would for a while, so a test can see what that page still does.
              server.middlewares.use("/login", (_request, response) => {
                response.statusCode = 204;
                response.end();
              });
            },
          },
        ],
        optimizeDeps: {
          include: [
            "@tanstack/query-async-storage-persister",
            "@tanstack/query-broadcast-client-experimental",
            "@tanstack/query-core",
            "@tanstack/query-persist-client-core",
          ],
        },
        test: {
          name: "browser",
          include: ["{src,docs}/**/*.browser.test.ts"],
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
