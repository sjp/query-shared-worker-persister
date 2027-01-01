import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { SharedWorkerStorage } from "./shared-worker-storage";
import { recorder, rejectionFrom } from "./test-utils";
import type * as BundleModule from "./index";

/**
 * The one suite that runs against a genuine `SharedWorker` in a real browser.
 *
 * Everything else in this package is tested in Node against fake ports, which
 * cannot show the two properties the package exists for: that a single worker
 * process backs every connection to it, and that the worker is identified by
 * `(scriptURL, name)` so a different name means a different store. Both are
 * browser behaviour, not ours, so they are only ever exercised here.
 *
 * It also runs against the *built* bundle rather than the sources, which makes
 * it the only check on the packaging contract: `dist/index.js` reaches its
 * worker through `new URL("./cache.worker.js", import.meta.url)`, so the pack
 * step has to keep emitting that sibling file and leave the reference alone. A
 * change to the entry list, the module format, or the worker's name would pass
 * every Node test and fail here.
 *
 * The same goes for the two failure-shaped things a fake port has no way to
 * reproduce: what a browser does with a worker script it cannot load, and
 * whether a copy of that script served from somewhere else is a working worker.
 * Both are covered below against the real thing.
 */

/** Where the built bundle lives, relative to this file. */
const BUNDLE_PATH = "../dist/index.js";

/**
 * Where the built worker asset lives, relative to this file. The bundle reaches
 * it on its own; naming it again here is what the `workerUrl` tests need, since
 * their whole point is to load it from a URL the bundle did not choose.
 */
const WORKER_PATH = "../dist/cache.worker.js";

/**
 * The built asset under a URL of the caller's choosing. The bundle's own
 * reference already resolves to this file, so the query string is what makes
 * these a different worker from the default one: a connection that quietly
 * ignored `workerUrl` would land on the default worker and be caught by the
 * separation the last test asserts, rather than pass unnoticed.
 */
function hostedAt(copy: string) {
  return new URL(`${WORKER_PATH}?${copy}`, import.meta.url).href;
}

/**
 * Run `fn` with a `<base href>` in the page, then take it out again. `fn` is
 * synchronous so that nothing else the page loads is resolved against it.
 */
function withBase<T>(href: string, fn: () => T): T {
  const base = document.createElement("base");
  base.href = href;
  document.head.prepend(base);
  try {
    return fn();
  } finally {
    base.remove();
  }
}

/**
 * The built bundle's exports. Imported by URL at runtime, not by specifier,
 * because `dist/` is a build product: a static import would make type checking
 * and the Node suite depend on a build having happened first. The types still
 * come from the sources, which is what the declarations are generated from.
 */
type Bundle = typeof BundleModule;
let bundle: Bundle;

/** Storages opened by the current test, closed again when it ends. */
const opened: SharedWorkerStorage[] = [];

/** Open a storage against the built worker and dispose it after the test. */
function open(options: Parameters<Bundle["createSharedWorkerStorage"]>[0] = {}) {
  // `timeoutMs` is well under the 5s test timeout, so a worker that never
  // answers fails with this package's own timeout message instead of an
  // anonymous hung test. `onError` swallows reports, so the tests that provoke
  // a diagnostic on purpose leave a passing run clean: a warning printed by
  // every green run is a warning nobody reads. Both are defaults, spread over
  // by a caller that wants its own.
  const storage = bundle.createSharedWorkerStorage({
    timeoutMs: 2_000,
    onError: () => {},
    ...options,
  });
  opened.push(storage);
  return storage;
}

/**
 * A key nothing else uses. The worker outlives each test — that is the point of
 * it — so every test has to name its own keys rather than start from an empty
 * store.
 */
let keySeq = 0;
function uniqueKey(name: string) {
  keySeq += 1;
  return `${name}-${String(keySeq)}`;
}

beforeAll(async () => {
  const url = new URL(BUNDLE_PATH, import.meta.url).href;
  try {
    // The URL is computed, so TypeScript types this import as `any` and there is
    // nothing to narrow from - the whole point of the suite is that the module
    // on disk is the published one, which only running it can establish.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    bundle = (await import(/* @vite-ignore */ url)) as Bundle;
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new Error(
      `Could not load the built bundle from ${BUNDLE_PATH} (${reason}). This suite runs ` +
        "against the package as it is published, so build it first (npm run build).",
      { cause: cause },
    );
  }
});

afterEach(() => {
  for (const storage of opened.splice(0)) {
    storage.dispose();
  }
});

/**
 * A module SharedWorker that terminates itself the moment a tab connects,
 * standing in for every way a running worker can go away — the browser
 * reclaiming it, a crash, or a developer killing it from devtools. Built as a
 * blob rather than a file in the source tree because it is a worker only this
 * one test wants; the blob URL carries the page's own origin, so it is a
 * worker script this page is allowed to load.
 */
function closingWorkerUrl() {
  const script = "self.onconnect = () => { self.close(); };";
  return URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
}

describe("a real SharedWorker", () => {
  it("is available in this browser", () => {
    expect(bundle.isSharedWorkerSupported()).toBe(true);
  });

  it("gives two connections the same store", async () => {
    const key = uniqueKey("shared");
    const writer = open();
    const reader = open();

    await writer.setItem(key, "written by the first tab");

    await expect(reader.getItem(key)).resolves.toBe("written by the first tab");
  });

  it("shows a removal made through one connection to the other", async () => {
    const key = uniqueKey("removed");
    const writer = open();
    const reader = open();
    await writer.setItem(key, "v");
    await expect(reader.getItem(key)).resolves.toBe("v");

    await writer.removeItem(key);

    await expect(reader.getItem(key)).resolves.toBeNull();
  });

  it("lists another connection's writes in entries", async () => {
    const key = uniqueKey("listed");
    const writer = open();
    const reader = open();

    await writer.setItem(key, "v");

    await expect(reader.entries()).resolves.toContainEqual([key, "v"]);
  });

  it("keeps a namespaced worker's store separate from the default one", async () => {
    const key = uniqueKey("namespaced");
    const shared = open();
    const isolated = open({ namespace: "separate-app" });
    await shared.setItem(key, "only in the default worker");

    await expect(isolated.getItem(key)).resolves.toBeNull();

    // ...and the isolated store is a working store, not simply an unreachable
    // worker whose reads all resolve empty.
    await isolated.setItem(key, "only in the namespaced worker");
    await expect(isolated.getItem(key)).resolves.toBe("only in the namespaced worker");
    await expect(shared.getItem(key)).resolves.toBe("only in the default worker");
  });

  it("stops answering once disposed, without waiting out the timeout", async () => {
    const key = uniqueKey("disposed");
    const storage = open();
    await storage.setItem(key, "v");

    storage.dispose();

    await expect(storage.setItem(key, "later")).rejects.toThrow(/disposed/);
    await expect(storage.getItem(key)).resolves.toBeNull();
    // The value is still in the worker; only this connection went away.
    await expect(open().getItem(key)).resolves.toBe("v");
  });

  it("survives a disposed connection while another is still open", async () => {
    const key = uniqueKey("survivor");
    const first = open();
    const second = open();
    await first.setItem(key, "v");

    first.dispose();

    await expect(second.getItem(key)).resolves.toBe("v");
    await second.setItem(key, "still writable");
    await expect(second.getItem(key)).resolves.toBe("still writable");
  });
});

/**
 * A worker script URL that 404s, different on every call. Each test needs a
 * load failure of its own: Firefox attaches a new connection to a worker whose
 * script already failed to load, if another connection to it is still open or
 * has only just closed, without ever firing `error` at it — so a test reusing
 * the previous test's URL would wait out its timeout instead of seeing the
 * failure it is about.
 */
let missingSeq = 0;
function missingWorkerUrl() {
  missingSeq += 1;
  return `/definitely-missing/cache.worker.js?${String(missingSeq)}`;
}

describe("a worker whose script cannot be loaded", () => {
  it("fails every request straight away and reports the failure once", async () => {
    const { reported, onError } = recorder();
    const workerUrl = missingWorkerUrl();
    const storage = open({
      workerUrl,
      // Far above the test timeout, so nothing below can settle by timing out:
      // every assertion here is about the load failure itself. Chromium builds
      // the SharedWorker without complaint and only fires `error` once it has
      // failed to fetch the script, a few milliseconds later and after the
      // first request has already been posted — so the write is one of the
      // in-flight requests that failure rejects, not one refused up front.
      timeoutMs: 30_000,
      onError,
    });

    const error = await rejectionFrom(
      () => storage.setItem(uniqueKey("missing"), "v"),
      bundle.SharedWorkerStorageError,
    );

    expect(error.code).toBe("transport");
    // Which of two messages this is depends on whether the port's `close` event,
    // where the browser has one, arrives before `error`. Both name the URL.
    expect(error.message).toContain(`from workerUrl ${new URL(workerUrl, location.href).href}`);
    expect(error.message).toMatch(/Usual causes/);
    // The worker is gone for good, so a later read doesn't wait for a worker
    // that will never answer — and resolving it empty isn't reported a second
    // time, since the failure behind it was already reported.
    await expect(storage.getItem(uniqueKey("missing"))).resolves.toBeNull();
    expect(reported).toHaveLength(1);
    expect(reported[0]?.code).toBe("transport");
  });

  it("reports nothing when the storage was disposed before the load failed", async () => {
    const workerUrl = missingWorkerUrl();
    const { reported, onError } = recorder();
    const storage = open({ workerUrl, timeoutMs: 30_000, onError });

    // Disposed in the same tick the worker was constructed, as a component
    // that mounts and unmounts immediately does, and well before Chromium has
    // finished failing to fetch the script.
    storage.dispose();

    // What has to happen before the assertions below is Chromium finishing
    // with that script, and a second connection to it is a way to be told
    // rather than to guess: it fails once the browser has given up on the same
    // worker, a few milliseconds in, where a fixed sleep would have to allow
    // half a second for a loaded machine and pass vacuously whenever it
    // guessed short.
    const stillListening = open({ workerUrl, timeoutMs: 30_000 });
    const failure = await rejectionFrom(
      () => stillListening.setItem(uniqueKey("missing"), "v"),
      bundle.SharedWorkerStorageError,
    );
    expect(failure.code).toBe("transport");

    // Whether a browser still dispatches a load failure to a connection whose
    // port is already closed is its own business, and Chromium varies between
    // runs, so this is not the place that proves a failure arriving after
    // disposal is dropped rather than reported — that one is driven directly
    // and asserted against a fake port, where it is deterministic. What this
    // covers is the real thing end to end: nothing reached the reporter, and
    // the disposed storage refuses a later write as disposed rather than as
    // the transport failure going on behind it.
    expect(reported).toEqual([]);
    const error = await rejectionFrom(
      () => storage.setItem(uniqueKey("missing"), "v"),
      bundle.SharedWorkerStorageError,
    );
    expect(error.code).toBe("disposed");
  });
});

describe("a worker hosted at an explicit workerUrl", () => {
  it("round-trips through a copy served from another URL", async () => {
    const key = uniqueKey("hosted");
    const { reported, onError } = recorder();
    const storage = open({ workerUrl: hostedAt("hosted-copy"), onError });

    await storage.setItem(key, "v");

    await expect(storage.getItem(key)).resolves.toBe("v");
    expect(reported).toEqual([]);
  });

  it("gives two connections to the same workerUrl one store", async () => {
    const key = uniqueKey("hosted-shared");
    const writer = open({ workerUrl: hostedAt("hosted-copy") });
    const reader = open({ workerUrl: hostedAt("hosted-copy") });

    await writer.setItem(key, "written through the hosted copy");

    await expect(reader.getItem(key)).resolves.toBe("written through the hosted copy");
  });

  it("keeps two URLs for the same worker file on separate stores", async () => {
    const key = uniqueKey("by-url");
    const first = open({ workerUrl: hostedAt("one-copy") });
    const second = open({ workerUrl: hostedAt("another-copy") });
    await first.setItem(key, "only behind the first URL");

    await expect(second.getItem(key)).resolves.toBeNull();

    // ...and the second URL is a worker of its own, not one whose reads merely
    // resolve empty. This is what a deployment that changes the asset's URL
    // does to tabs that are already open: nothing is shared across the change.
    await second.setItem(key, "only behind the second URL");
    await expect(second.getItem(key)).resolves.toBe("only behind the second URL");
    await expect(first.getItem(key)).resolves.toBe("only behind the first URL");
  });

  it("refuses a URL on another origin", () => {
    // Against the page's real origin, which is the comparison the browser
    // itself would make: it answers a cross-origin worker script with a
    // SecurityError, so there is nothing here to degrade into.
    expect(() => open({ workerUrl: "https://cdn.example.test/cache.worker.js" })).toThrow(
      TypeError,
    );
  });

  it("refuses a relative URL that <base href> puts on another origin", () => {
    withBase("https://cdn.example.test/", () => {
      expect(() => open({ workerUrl: "/cache.worker.js" })).toThrow(TypeError);
    });
  });

  it("loads a relative URL from where a same-origin <base href> puts it", async () => {
    const key = uniqueKey("based");
    const workerUrl = "cache.worker.js?based-copy";
    const based = withBase(new URL("../dist/", import.meta.url).href, () => open({ workerUrl }));
    const absolute = open({ workerUrl: hostedAt("based-copy") });

    await based.setItem(key, "v");

    await expect(absolute.getItem(key)).resolves.toBe("v");
  });
});

/**
 * Whether this browser tells a port that its worker has gone. Chromium does
 * only behind the `MessagePortCloseEvent` Blink flag, which one of the browser
 * instances launches it with; the others run without the event, so between
 * them both branches below run on every pass of the suite.
 */
const closeEventSupported = "onclose" in MessagePort.prototype;

describe("a worker that stops after it started", () => {
  it.runIf(closeEventSupported)(
    "fails requests straight away and reports the closed connection once",
    async () => {
      const workerUrl = closingWorkerUrl();
      const { reported, onError } = recorder();
      try {
        const storage = open({
          workerUrl,
          // Far above the test timeout, so nothing here can settle by timing
          // out: a request that fails did so because the port reported the
          // worker gone.
          timeoutMs: 30_000,
          onError,
        });

        const error = await rejectionFrom(
          () => storage.setItem(uniqueKey("closed"), "v"),
          bundle.SharedWorkerStorageError,
        );

        expect(error.code).toBe("transport");
        // Terminal, like a worker that never started: a later read doesn't
        // wait for an answer that can't come, and resolving it empty is not
        // reported a second time.
        await expect(storage.getItem(uniqueKey("closed"))).resolves.toBeNull();
        expect(reported).toHaveLength(1);
        expect(reported[0]?.code).toBe("transport");
      } finally {
        URL.revokeObjectURL(workerUrl);
      }
    },
  );

  it.skipIf(closeEventSupported)(
    "leaves each request to time out where the browser has no close event",
    async () => {
      const workerUrl = closingWorkerUrl();
      const { reported, onError } = recorder();
      try {
        // Short enough that three requests waiting it out one after another
        // fit well inside the test timeout, which is the point: without the
        // event nothing tells the storage the worker is gone, so each request
        // has to end at its own deadline rather than hang.
        const storage = open({ workerUrl, timeoutMs: 300, onError });

        const first = await rejectionFrom(
          () => storage.setItem(uniqueKey("unannounced"), "v"),
          bundle.SharedWorkerStorageError,
        );
        expect(first.code).toBe("timeout");

        // Not terminal: the storage cannot tell a worker that is gone from one
        // that is slow, so the next request is posted and waits out its own
        // timeout too, and a read still resolves empty rather than rejecting.
        await expect(storage.getItem(uniqueKey("unannounced"))).resolves.toBeNull();
        const second = await rejectionFrom(
          () => storage.setItem(uniqueKey("unannounced"), "v"),
          bundle.SharedWorkerStorageError,
        );
        expect(second.code).toBe("timeout");
        // Writes reach the caller as rejections; only the read is reported.
        expect(reported.map((error) => error.code)).toEqual(["timeout"]);
      } finally {
        URL.revokeObjectURL(workerUrl);
      }
    },
  );
});
