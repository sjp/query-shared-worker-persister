#!/usr/bin/env node
// @ts-check
// `dist/cache.worker.js` is the one file a consumer's bundler copies out of this
// package on its own, following the `new URL("./cache.worker.js",
// import.meta.url)` reference in the client half. Whatever it is emitted
// alongside — a chunk shared with `dist/index.js`, most of all — does not travel
// with it, so a worker that imports anything 404s in the consumer's build and is
// reported there as a worker that "could not be started".
//
// Whether a module both entries import becomes a shared chunk depends on what
// tree-shaking leaves of it, which is not something a rule of thumb can settle.
// This check settles it: it reads the emitted worker and fails on any reference
// to another module.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { findModuleReferences } from "./module-references.mjs";

const worker = new URL("../dist/cache.worker.js", import.meta.url);
const workerPath = fileURLToPath(worker);

let source;
try {
  source = readFileSync(worker, "utf8");
} catch (error) {
  if (error instanceof Error && "code" in error && error.code === "ENOENT") {
    console.error(`${workerPath} does not exist. Run \`npm run build\` first.`);
    process.exit(1);
  }
  throw error;
}

const references = findModuleReferences(source);
if (references.length > 0) {
  const lines = source.split("\n");
  console.error(
    `${workerPath} references other modules, but it has to be self-contained: it is the only\n` +
      `file a consumer's bundler copies out of this package, so anything it imports is left\n` +
      `behind and the worker fails to load. Give the worker half its own copy of what it shares\n` +
      `with the client half instead of importing it.\n`,
  );
  for (const { description, line } of references) {
    console.error(`  line ${line}: ${description}`);
    console.error(`    ${(lines[line - 1] ?? "").trim()}`);
  }
  process.exit(1);
}

console.log(`${workerPath} is self-contained (no imports).`);
