// A consumer app at its smallest: it imports the package as a dependency and
// stores a value through the SharedWorker the bundler emitted. Opened with
// `?write=<value>` it writes the value; opened with `?read` it reads it back.
// It reports what happened as attributes on <body> for the harness to check.
// It imports from the `/storage` and `/query-persister` entry points only, the
// way an app on per-query persistence does, so the fixture is installed without
// the optional `@tanstack/query-async-storage-persister` peer: a build that
// still needs it fails to resolve it. Each entry point under test is imported
// here, so the harness checks that every one of them survives the bundler.
import { experimental_createSharedWorkerQueryPersister } from "@sjpnz/query-shared-worker-persister/query-persister";
import { createSharedWorkerStorage } from "@sjpnz/query-shared-worker-persister/storage";

const KEY = "round-trip";
const errors = [];

const storage = createSharedWorkerStorage({
  timeoutMs: 5000,
  onError: (error) => {
    errors.push(`${error.code}: ${error.message}`);
  },
});

async function run() {
  const value = new URLSearchParams(location.search).get("write");
  if (value !== null) {
    await storage.setItem(KEY, value);
    return "ok";
  }
  return String(await storage.getItem(KEY));
}

void run()
  .catch((error) => `failed: ${String(error)}`)
  .then((result) => {
    document.body.dataset.mode = storage.mode;
    // Read so that the bundler keeps the per-query persister's entry point.
    document.body.dataset.queryPersister = typeof experimental_createSharedWorkerQueryPersister;
    document.body.dataset.errors = errors.join("\n");
    document.body.dataset.result = result;
  });
