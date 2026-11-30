// The configuration the documentation gives for Vite 7 and older, whose dev server
// pre-bundles dependencies without carrying the worker reference along. Vite 8
// needs none, and the harness runs the dev server with and without this file
// so the documented snippet keeps working on the Vite the fixture installs.
import { defineConfig } from "vite";

export default defineConfig({
  optimizeDeps: { exclude: ["@sjpnz/query-shared-worker-persister"] },
});
