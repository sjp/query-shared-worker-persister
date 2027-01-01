#!/usr/bin/env node
// @ts-check
// The package only works if a consumer's bundler finds the
// `new URL("./cache.worker.js", import.meta.url)` reference inside
// `node_modules`, emits the worker and rewrites the URL to point at it. Nothing
// in this repository's own build exercises that, so this script does it the way
// a consumer would: it packs the built package, installs the tarball into a
// copy of `scripts/consumer-fixture` outside the repository, and then, for a
// Vite production build, a webpack production build and the Vite dev server,
// checks in a real browser that two pages share one worker and a value written
// by one is read by the other.
//
// The Vite production build raises `assetsInlineLimit` far above the worker's
// size, so it emits a worker file only while Vite recognises the reference as a
// worker; a plain asset would be inlined as a `data:` URL.
//
// For each production build it also deletes the emitted worker and checks that
// the same round trip then fails, so a harness that passes no matter what the
// bundler did would be caught.
//
// Needs `npm run build` first and Playwright's Chromium installed.

import { spawn } from "node:child_process";
import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("..", import.meta.url));
const fixture = join(root, "scripts", "consumer-fixture");

// A property only the worker sets, which survives minification, so the emitted
// worker can be told apart from the app's own chunks whatever the bundler
// names it.
const WORKER_MARKER = "onconnect";

// The dev server as a consumer runs it with no configuration at all, and with
// the `optimizeDeps.exclude` the documentation gives for older Vite releases.
/** @type {[string, string[]][]} */
const DEV_SERVER_CONFIGS = [
  ["with no configuration", []],
  ["with optimizeDeps.exclude", ["--config", "vite.optimize-deps-exclude.config.js"]],
];

/**
 * @typedef {object} Server
 * @property {string} url - Where the app is served.
 * @property {() => Promise<void>} close - Stop serving it.
 */

/**
 * Run a command to completion, failing with its output if it exits non-zero.
 *
 * @param {string} command - The executable to run.
 * @param {string[]} args - Its arguments.
 * @param {string} cwd - The directory to run it in.
 * @returns {Promise<string>} The command's standard output.
 */
function run(command, args, cwd) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let output = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
      output += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      output += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolvePromise(stdout);
      } else {
        reject(new Error(`${command} ${args.join(" ")} exited with ${code}:\n${output}`));
      }
    });
  });
}

/**
 * @param {import("node:net").Server} server - A server that is listening.
 * @returns {number} The port it is listening on.
 */
function portOf(server) {
  const address = server.address();
  if (address === null || typeof address !== "object") {
    throw new Error("the server is not listening on a TCP port");
  }
  return address.port;
}

/** @returns {Promise<number>} A TCP port nothing is listening on. */
function freePort() {
  return new Promise((resolvePromise, reject) => {
    const server = createNetServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = portOf(server);
      server.close(() => {
        resolvePromise(port);
      });
    });
  });
}

/**
 * Find the worker a production build emitted, failing unless there is exactly one.
 *
 * @param {string} outDir - The build's output directory.
 * @returns {Promise<string>} The worker's absolute path.
 */
async function findEmittedWorker(outDir) {
  const entries = await readdir(outDir, { recursive: true, withFileTypes: true });
  const workers = [];
  for (const entry of entries) {
    const file = join(entry.parentPath, entry.name);
    if (
      entry.isFile() &&
      file.endsWith(".js") &&
      (await readFile(file, "utf8")).includes(WORKER_MARKER)
    ) {
      workers.push(file);
    }
  }
  const [worker] = workers;
  if (worker === undefined || workers.length > 1) {
    throw new Error(
      `expected exactly one emitted worker in ${outDir}, found ${workers.length}: ${workers.join(", ")}`,
    );
  }
  return worker;
}

const MIME_TYPES = new Map([
  [".html", "text/html"],
  [".js", "text/javascript"],
  [".map", "application/json"],
]);

/**
 * Answer one request for a file under `directory`.
 *
 * @param {string} directory - The directory being served.
 * @param {import("node:http").IncomingMessage} request - The request.
 * @param {import("node:http").ServerResponse} response - Its response.
 */
async function serveFile(directory, request, response) {
  const { pathname } = new URL(request.url ?? "/", "http://localhost");
  const file = resolve(
    directory,
    `.${pathname.endsWith("/") ? `${pathname}index.html` : pathname}`,
  );
  if (!file.startsWith(directory + sep)) {
    response.writeHead(403).end();
    return;
  }
  let body;
  try {
    body = await readFile(file);
  } catch {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    "Content-Type": MIME_TYPES.get(extname(file)) ?? "application/octet-stream",
  });
  response.end(body);
}

/**
 * Serve a build's output directory over HTTP, as any static host would.
 *
 * @param {string} directory - The build's output directory.
 * @returns {Promise<Server>} The running server.
 */
function serveStatic(directory) {
  const server = createServer((request, response) => {
    void serveFile(directory, request, response);
  });
  return new Promise((resolvePromise, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolvePromise({
        url: `http://127.0.0.1:${portOf(server)}/`,
        close: () =>
          new Promise((resolveClose) => {
            server.close(() => {
              resolveClose();
            });
          }),
      });
    });
  });
}

/**
 * Start the fixture's Vite dev server and wait until it answers. Dependencies
 * are pre-bundled afresh each time, so a run never reuses what an earlier one,
 * under another configuration, left in `node_modules/.vite`.
 *
 * @param {string} app - The installed fixture.
 * @param {string[]} args - Further arguments for `vite`.
 * @returns {Promise<Server>} The running server.
 */
async function startViteDevServer(app, args) {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}/`;
  const child = spawn(
    join(app, "node_modules", ".bin", "vite"),
    ["--host", "127.0.0.1", "--port", String(port), "--strictPort", "--force", ...args],
    { cwd: app, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  const collect = (/** @type {unknown} */ chunk) => {
    output += String(chunk);
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  const exited = new Promise((resolveExit) => {
    child.on("close", resolveExit);
  });

  const deadline = Date.now() + 30_000;
  for (;;) {
    if (child.exitCode !== null) {
      throw new Error(`the Vite dev server exited with ${child.exitCode}:\n${output}`);
    }
    const response = await fetch(url).catch(() => undefined);
    if (response?.ok === true) {
      break;
    }
    if (Date.now() > deadline) {
      child.kill();
      throw new Error(`the Vite dev server did not start within 30s:\n${output}`);
    }
    await new Promise((resolveWait) => {
      setTimeout(resolveWait, 200);
    });
  }
  return {
    url,
    close: async () => {
      child.kill();
      await exited;
    },
  };
}

/**
 * Open the app at `url` in two pages of one browser context, write a value from
 * the first and read it from the second, and fail unless it came back through a
 * shared worker without a single reported error. The first page stays open
 * while the second reads, since the worker's store lives only as long as some
 * page is connected to it.
 *
 * @param {import("playwright").Browser} browser - The browser to open the pages in.
 * @param {string} url - Where the app is served.
 */
async function checkRoundTrip(browser, url) {
  const context = await browser.newContext();
  try {
    /** @type {string[]} */
    const errors = [];
    const open = async (/** @type {string} */ search) => {
      const page = await context.newPage();
      page.on("console", (message) => {
        if (message.type() === "error") {
          errors.push(message.text());
        }
      });
      page.on("pageerror", (error) => {
        errors.push(error.message);
      });
      await page.goto(new URL(search, url).href);
      const body = page.locator("body[data-result]");
      await body.waitFor({ state: "attached", timeout: 15_000 });
      const reported = (await body.getAttribute("data-errors")) ?? "";
      if (reported !== "") {
        errors.push(reported);
      }
      return {
        mode: await body.getAttribute("data-mode"),
        result: await body.getAttribute("data-result"),
      };
    };

    const value = `written at ${Date.now()}`;
    const writer = await open(`?write=${encodeURIComponent(value)}`);
    const reader = await open("?read");

    if (writer.mode !== "shared-worker" || reader.mode !== "shared-worker") {
      throw new Error(
        `expected mode "shared-worker", got ${String(writer.mode)} and ${String(reader.mode)}`,
      );
    }
    if (writer.result !== "ok") {
      throw new Error(`setItem: ${String(writer.result)}`);
    }
    if (reader.result !== value) {
      throw new Error(
        `the second page read ${String(reader.result)}, not the ${JSON.stringify(value)} ` +
          "the first wrote",
      );
    }
    if (errors.length > 0) {
      throw new Error(`errors were reported:\n${errors.join("\n")}`);
    }
  } finally {
    await context.close();
  }
}

/**
 * Check a production build: it must emit the worker, round-trip a value through
 * it, and stop doing so once the worker is gone.
 *
 * @param {import("playwright").Browser} browser - The browser to check it in.
 * @param {string} name - The build's name, for the report.
 * @param {string} outDir - The build's output directory.
 */
async function checkProductionBuild(browser, name, outDir) {
  const worker = await findEmittedWorker(outDir);
  const server = await serveStatic(outDir);
  try {
    await checkRoundTrip(browser, server.url);
    console.log(`ok - ${name} emits a working worker (${relative(outDir, worker)})`);

    await rm(worker);
    const stillPassed = await checkRoundTrip(browser, server.url).then(
      () => true,
      () => false,
    );
    if (stillPassed) {
      throw new Error(`${name}: the round trip still passed with the worker deleted`);
    }
    console.log(`ok - ${name} fails the check once its worker is deleted`);
  } finally {
    await server.close();
  }
}

const workDir = await mkdtemp(join(tmpdir(), "consumer-fixture-"));
let failed = false;
try {
  // `npm pack` prints the tarball's file name as the last line of its output.
  const packed = await run("npm", ["pack", "--pack-destination", workDir], root);
  const tarball = join(workDir, packed.trim().split("\n").at(-1) ?? "");

  const app = join(workDir, "app");
  await cp(fixture, app, {
    recursive: true,
    filter: (source) => !/[/\\](node_modules|dist)$/.test(source),
  });
  await run("npm", ["install", "--no-audit", "--no-fund", tarball], app);
  await run("npm", ["run", "build:vite"], app);
  await run("npm", ["run", "build:webpack"], app);

  const browser = await chromium.launch();
  try {
    await checkProductionBuild(browser, "Vite production build", join(app, "dist", "vite"));
    await checkProductionBuild(browser, "webpack production build", join(app, "dist", "webpack"));
    for (const [name, args] of DEV_SERVER_CONFIGS) {
      const dev = await startViteDevServer(app, args);
      try {
        await checkRoundTrip(browser, dev.url);
        console.log(`ok - Vite dev server ${name} serves a working worker`);
      } finally {
        await dev.close();
      }
    }
  } finally {
    await browser.close();
  }
} catch (error) {
  failed = true;
  console.error(error);
  console.error(`\nThe installed fixture is left in ${workDir} for inspection.`);
}
if (!failed) {
  await rm(workDir, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
