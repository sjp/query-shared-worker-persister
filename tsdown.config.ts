import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    storage: "src/storage.ts",
    persister: "src/persister.ts",
    "query-persister": "src/query-persister.ts",
    "cache.worker": "src/worker/cache.worker.ts",
  },
  platform: "browser",
  format: ["esm"],
  dts: true,
  banner: { dts: '/// <reference lib="esnext.disposable" />' },
  outputOptions: { comments: { legal: true, annotation: true, jsdoc: false } },
  sourcemap: true,
});
