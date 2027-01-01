import { QueryClient } from "@tanstack/query-core";
import { persistQueryClient, persistQueryClientRestore } from "@tanstack/query-persist-client-core";
import type { PersistedClient } from "@tanstack/query-persist-client-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSharedWorkerPersister } from "./create-shared-worker-persister";
import type { CreateSharedWorkerPersisterOptions } from "./create-shared-worker-persister";
import { createSharedWorkerStorage, SharedWorkerStorageError } from "./shared-worker-storage";
import {
  createDeadPort,
  createErrorPort,
  createFakePort,
  createRecordingPort,
  fakeSharedWorker,
  recorder,
  storageCauseOf,
  storageErrorFrom,
  withConsoleSpies,
  withDocument,
  withLocation,
  withSharedWorker,
} from "./test-utils";
import { CacheStore } from "./worker/store";

/** A minimal client to persist; the persister only ever serializes it. */
function persistedClient(): PersistedClient {
  return { timestamp: 0, buster: "", clientState: { mutations: [], queries: [] } };
}

/** Persist twice under one key, and report what the store held in between. */
function persistTwice(options: CreateSharedWorkerPersisterOptions, waitMs: number) {
  const { FakeSharedWorker, store } = fakeSharedWorker();
  return withSharedWorker(FakeSharedWorker, async () => {
    const persister = createSharedWorkerPersister({
      ...options,
      key: "K",
      serialize: (client) => client.buster,
    });
    await persister.persistClient({ ...persistedClient(), buster: "first" });
    const second = persister.persistClient({ ...persistedClient(), buster: "second" });
    await vi.advanceTimersByTimeAsync(waitMs);
    const afterWaiting = store.getItem("K");
    // Let the throttled write land however long it was held back, so no
    // pending timer outlives the test.
    await vi.advanceTimersByTimeAsync(60_000);
    await second;
    return { afterWaiting, afterSettling: store.getItem("K") };
  });
}

describe("createSharedWorkerPersister", () => {
  it("round-trips a client through the SharedWorker", async () => {
    const { FakeSharedWorker } = fakeSharedWorker();
    await withSharedWorker(FakeSharedWorker, async () => {
      const persister = createSharedWorkerPersister();
      const client = persistedClient();
      await persister.persistClient(client);
      await expect(persister.restoreClient()).resolves.toEqual(client);
    });
  });

  it("restores nothing when the worker holds no entry", async () => {
    const { FakeSharedWorker } = fakeSharedWorker();
    await withSharedWorker(FakeSharedWorker, async () => {
      await expect(createSharedWorkerPersister().restoreClient()).resolves.toBeUndefined();
    });
  });

  it("forwards timeoutMs to the storage", async () => {
    const { FakeSharedWorker } = fakeSharedWorker({ dead: true });
    await withSharedWorker(FakeSharedWorker, async () => {
      const { reported, onError } = recorder();
      const persister = createSharedWorkerPersister({ timeoutMs: 20, onError });
      await persister.removeClient();
      // The default is three orders of magnitude longer, so a report naming
      // 20ms can only have come from the option being passed through.
      expect(reported[0]?.message).toMatch(/timed out after 20ms/);
    });
  });

  it("rejects an out-of-range timeoutMs, so a bad option fails at construction", async () => {
    const { FakeSharedWorker } = fakeSharedWorker();
    await withSharedWorker(FakeSharedWorker, () => {
      // Without validation `setTimeout` would take these and fire at once, so
      // every request through the persister would fail on the next tick.
      expect(() => createSharedWorkerPersister({ timeoutMs: 0 })).toThrow(RangeError);
      expect(() => createSharedWorkerPersister({ timeoutMs: Number.NaN })).toThrow(
        /timeoutMs must be a number greater than 0/,
      );
    });
  });

  it("accepts Infinity as a timeoutMs, so a request waits as long as it takes", async () => {
    vi.useFakeTimers();
    try {
      const { FakeSharedWorker } = fakeSharedWorker({ dead: true });
      await withSharedWorker(FakeSharedWorker, async () => {
        const { reported, onError } = recorder();
        const persister = createSharedWorkerPersister({
          timeoutMs: Number.POSITIVE_INFINITY,
          onError,
        });
        const removing = Promise.resolve(persister.removeClient());
        const settled = vi.fn<(value: unknown) => void>();
        void removing.then(settled, settled);
        // Well past the default deadline, so a request still standing here can
        // only be one the option was carried through for.
        await vi.advanceTimersByTimeAsync(60_000);
        expect(settled).not.toHaveBeenCalled();
        persister.dispose();
        await removing;
        expect(reported.map((error) => error.code)).toEqual(["disposed"]);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects an empty namespace, so a bad option fails at construction", async () => {
    const { FakeSharedWorker } = fakeSharedWorker();
    await withSharedWorker(FakeSharedWorker, () => {
      // The empty string names the default worker, so it would hand back a
      // persister quietly sharing the store the caller asked to stay out of.
      expect(() => createSharedWorkerPersister({ namespace: "" })).toThrow(TypeError);
      expect(() => createSharedWorkerPersister({ namespace: "" })).toThrow(
        /namespace must not be empty/,
      );
    });
  });

  it("rejects a cross-origin workerUrl, so a bad option fails at construction", async () => {
    const { FakeSharedWorker } = fakeSharedWorker();
    await withLocation({ href: "https://app.test/index.html" }, () =>
      withSharedWorker(FakeSharedWorker, () => {
        // No browser will load that script, so the persister would be a no-op
        // wearing the mode of a working one.
        const cdn = "https://cdn.test/cache.worker.js";
        expect(() => createSharedWorkerPersister({ workerUrl: cdn })).toThrow(TypeError);
        expect(() => createSharedWorkerPersister({ workerUrl: cdn })).toThrow(
          /workerUrl must be on the page's own origin/,
        );
      }),
    );
  });

  it("forwards onError, so the storage's diagnostics reach the caller", async () => {
    const { reported, onError } = recorder();
    await withConsoleSpies(async ({ warn }) => {
      // A browser without the API, which is the environment the fallback is
      // worth reporting in.
      await withDocument({}, () =>
        withSharedWorker(undefined, () => {
          createSharedWorkerPersister({ onError });
        }),
      );
      expect(reported.map((error) => error.code)).toEqual(["unsupported"]);
      expect(warn).not.toHaveBeenCalled();
    });
  });

  it("builds a silent no-op persister where there is no document", async () => {
    const { reported, onError } = recorder();
    await withConsoleSpies(async ({ warn }) => {
      // Server-side rendering evaluates this module too, and a server never had
      // a SharedWorker to lose, so the fallback is taken without a word.
      await withSharedWorker(undefined, async () => {
        const persister = createSharedWorkerPersister({ onError });
        expect(persister.mode).toBe("noop");
        await persister.persistClient(persistedClient());
        await expect(persister.restoreClient()).resolves.toBeUndefined();
      });
      expect(warn).not.toHaveBeenCalled();
      expect(reported).toEqual([]);
    });
  });

  it("reports mode `shared-worker` when the worker was constructed", async () => {
    const { FakeSharedWorker } = fakeSharedWorker();
    await withSharedWorker(FakeSharedWorker, () => {
      expect(createSharedWorkerPersister().mode).toBe("shared-worker");
    });
  });

  it("reports mode `noop` when SharedWorker is missing, so nothing is persisted", async () => {
    await withDocument({}, () =>
      withSharedWorker(undefined, () => {
        const persister = createSharedWorkerPersister({ onError: () => {} });
        expect(persister.mode).toBe("noop");
      }),
    );
  });

  it("reports mode `noop` when the SharedWorker constructor refuses", async () => {
    // An opaque origin exposes the constructor and then rejects the call.
    class ThrowingSharedWorker {
      constructor() {
        throw new DOMException("access denied", "SecurityError");
      }
    }
    await withSharedWorker(ThrowingSharedWorker, () => {
      const persister = createSharedWorkerPersister({ onError: () => {} });
      expect(persister.mode).toBe("noop");
    });
  });

  it("doesn't serialise the cache when nothing is persisted", async () => {
    const serialize = vi.fn<() => string>(() => "serialised");
    await withSharedWorker(undefined, async () => {
      const persister = createSharedWorkerPersister({ serialize, throttleTime: 0 });
      await persister.persistClient(persistedClient());
      await persister.persistClient(persistedClient());
      await expect(persister.restoreClient()).resolves.toBeUndefined();
      await persister.removeClient();
      persister.dispose();
    });
    expect(serialize).not.toHaveBeenCalled();
  });

  it("forwards namespace as a dedicated worker name", async () => {
    const { FakeSharedWorker, constructions } = fakeSharedWorker();
    await withSharedWorker(FakeSharedWorker, () => {
      createSharedWorkerPersister();
      createSharedWorkerPersister({ namespace: "MY_APP" });
    });
    const [shared, namespaced] = constructions;
    expect(shared?.options?.name).toBeTruthy();
    expect(namespaced?.options?.name).toBe(`${shared?.options?.name}:MY_APP`);
  });

  it("forwards workerUrl as the worker's script URL", async () => {
    const { FakeSharedWorker, constructions } = fakeSharedWorker();
    await withSharedWorker(FakeSharedWorker, () => {
      createSharedWorkerPersister({ workerUrl: "/static/cache.worker.js" });
    });
    expect(constructions.map((construction) => construction.url)).toEqual([
      "/static/cache.worker.js",
    ]);
  });

  it("talks over an injected port instead of constructing a worker", async () => {
    const { FakeSharedWorker, constructions } = fakeSharedWorker();
    const store = new CacheStore();
    await withSharedWorker(FakeSharedWorker, async () => {
      const persister = createSharedWorkerPersister({ port: createFakePort(store), key: "MY_APP" });
      const client = persistedClient();
      await persister.persistClient(client);
      expect(store.getItem("MY_APP")).not.toBeNull();
      await expect(persister.restoreClient()).resolves.toEqual(client);
    });
    // A port takes over from worker construction entirely, so the fake the
    // global was pointed at must never have been called.
    expect(constructions).toEqual([]);
  });

  it("uses an injected port where SharedWorker does not exist at all", async () => {
    const store = new CacheStore();
    await withSharedWorker(undefined, async () => {
      // No support check happens on this path, so neither the no-op fallback
      // nor its warning is reached and persistence still works.
      const persister = createSharedWorkerPersister({ port: createFakePort(store), key: "MY_APP" });
      expect(persister.mode).toBe("shared-worker");
      const client = persistedClient();
      await persister.persistClient(client);
      await expect(persister.restoreClient()).resolves.toEqual(client);
    });
  });

  it("forwards signal so aborting tears the storage down", async () => {
    const { FakeSharedWorker } = fakeSharedWorker({ dead: true });
    await withSharedWorker(FakeSharedWorker, async () => {
      const controller = new AbortController();
      const { reported, onError } = recorder();
      const persister = createSharedWorkerPersister({ signal: controller.signal, onError });
      const removing = persister.removeClient();
      controller.abort();
      await removing;
      expect(reported.map((error) => error.code)).toEqual(["disposed"]);
    });
  });

  it("disposes the storage it created, with no signal involved", async () => {
    const worker = fakeSharedWorker({ dead: true });
    await withSharedWorker(worker.FakeSharedWorker, async () => {
      const { reported, onError } = recorder();
      const persister = createSharedWorkerPersister({ onError });
      const removing = persister.removeClient();
      persister.dispose();
      await removing;
      expect(reported.map((error) => error.code)).toEqual(["disposed"]);
      expect(worker.latest.close).toHaveBeenCalledTimes(1);
      // Idempotent, like the storage's own disposal.
      expect(() => {
        persister.dispose();
      }).not.toThrow();
      expect(worker.latest.close).toHaveBeenCalledTimes(1);
    });
  });

  it("disposes the storage at the end of a `using` block", async () => {
    const worker = fakeSharedWorker({ dead: true });
    await withSharedWorker(worker.FakeSharedWorker, async () => {
      const { reported, onError } = recorder();
      let removing: Promise<unknown>;
      {
        using persister = createSharedWorkerPersister({ onError });
        removing = Promise.resolve(persister.removeClient());
      }
      expect(worker.latest.close).toHaveBeenCalledTimes(1);
      await removing;
      expect(reported.map((error) => error.code)).toEqual(["disposed"]);
    });
  });

  it("removes the persisted client from the shared store", async () => {
    const { FakeSharedWorker, store } = fakeSharedWorker();
    await withSharedWorker(FakeSharedWorker, async () => {
      const persister = createSharedWorkerPersister({ key: "MY_APP" });
      await persister.persistClient(persistedClient());
      expect(store.getItem("MY_APP")).not.toBeNull();
      await persister.removeClient();
      expect(store.getItem("MY_APP")).toBeNull();
      await expect(persister.restoreClient()).resolves.toBeUndefined();
    });
  });

  it("restores nothing, instead of clearing the shared entry, when the read fails", async () => {
    await withConsoleSpies(async () => {
      const worker = fakeSharedWorker({ dead: true });
      await withSharedWorker(worker.FakeSharedWorker, async () => {
        const persister = createSharedWorkerPersister({ timeoutMs: 20, key: "MY_APP" });
        await persistQueryClientRestore({ queryClient: new QueryClient(), persister });
        // A restore that throws is answered with `removeClient()`, which would
        // empty the entry every other tab is reading. The read is all the
        // worker may hear about a tab that simply couldn't reach it.
        expect(worker.latest.postMessage.mock.calls.map(([request]) => request.op)).toEqual([
          "getItem",
        ]);
      });
    });
  });

  it("still clears the shared entry when the restored cache is busted", async () => {
    const { FakeSharedWorker, store } = fakeSharedWorker();
    await withSharedWorker(FakeSharedWorker, async () => {
      const persister = createSharedWorkerPersister({ key: "MY_APP" });
      await persister.persistClient({ ...persistedClient(), timestamp: Date.now(), buster: "v1" });
      expect(store.getItem("MY_APP")).not.toBeNull();
      // A buster mismatch is a real invalidation rather than a failed read, so
      // it must go on removing the entry for everyone.
      await persistQueryClientRestore({
        queryClient: new QueryClient(),
        persister,
        buster: "v2",
      });
      expect(store.getItem("MY_APP")).toBeNull();
    });
  });

  it("passes key through, so the entry is namespaced within the shared store", async () => {
    const { FakeSharedWorker, store } = fakeSharedWorker();
    await withSharedWorker(FakeSharedWorker, async () => {
      await createSharedWorkerPersister({ key: "MY_APP" }).persistClient(persistedClient());
      expect(store.getItem("MY_APP")).not.toBeNull();
    });
  });

  it("passes serialize and deserialize through", async () => {
    const { FakeSharedWorker, store } = fakeSharedWorker();
    const restored = persistedClient();
    await withSharedWorker(FakeSharedWorker, async () => {
      const persister = createSharedWorkerPersister({
        key: "MY_APP",
        serialize: () => "serialized-by-the-caller",
        deserialize: () => restored,
      });
      await persister.persistClient(persistedClient());
      expect(store.getItem("MY_APP")).toBe("serialized-by-the-caller");
      await expect(persister.restoreClient()).resolves.toBe(restored);
    });
  });

  it("passes retry through, so a failed write reaches the caller's recovery hook", async () => {
    const { FakeSharedWorker } = fakeSharedWorker({ dead: true });
    await withSharedWorker(FakeSharedWorker, async () => {
      const errors: unknown[] = [];
      const persister = createSharedWorkerPersister({
        timeoutMs: 20,
        onError: () => {},
        // Giving up (returning nothing) ends the retry loop after one attempt.
        retry: ({ error }) => {
          errors.push(error);
        },
      });
      await persister.persistClient(persistedClient());
      expect(errors).toHaveLength(1);
      // The hook is handed the storage's own error rather than a plain one, so
      // a caller can decide what to do from `code` instead of matching text.
      const [error] = errors;
      expect(error).toBeInstanceOf(SharedWorkerStorageError);
      expect(storageErrorFrom(error).code).toBe("timeout");
      expect(String(error)).toMatch(/timed out/);
    });
  });
});

/**
 * TanStack's persister catches a save that fails and, without a `retry`, drops
 * the error, so these resolve however the save went and the report is what says
 * that it didn't land.
 */
describe("a save the worker cannot answer", () => {
  it("reports a save that timed out, with the timeout as its cause", async () => {
    const { reported, onError } = recorder();
    const persister = createSharedWorkerPersister({
      port: createDeadPort(),
      timeoutMs: 20,
      onError,
    });

    await persister.persistClient(persistedClient());

    expect(reported.map((error) => error.code)).toEqual(["timeout"]);
    expect(reported[0]?.message).toMatch(/could not write.*timed out after 20ms/i);
    expect(storageCauseOf(reported[0]).code).toBe("timeout");

    persister.dispose();
  });

  it("warns on the console when there is no onError", async () => {
    await withConsoleSpies(async ({ warn }) => {
      const persister = createSharedWorkerPersister({ port: createDeadPort(), timeoutMs: 20 });
      await persister.persistClient(persistedClient());
      expect(warn).toHaveBeenCalledTimes(1);
      expect(storageErrorFrom(warn.mock.calls[0]?.[1]).code).toBe("timeout");
      persister.dispose();
    });
  });

  it("reports every attempt `retry` makes, and hands it the original error", async () => {
    const { reported, onError } = recorder();
    const attempts: { error: Error; errorCount: number }[] = [];
    const persister = createSharedWorkerPersister({
      port: createErrorPort("store is full"),
      onError,
      retry: ({ persistedClient: client, error, errorCount }) => {
        attempts.push({ error, errorCount });
        return errorCount < 3 ? client : undefined;
      },
    });

    await persister.persistClient(persistedClient());

    expect(attempts.map(({ errorCount }) => errorCount)).toEqual([1, 2, 3]);
    // One report per failed write, each caused by the very error `retry` got.
    expect(reported).toHaveLength(3);
    for (const [index, { error }] of attempts.entries()) {
      expect(error.message).toBe("store is full");
      expect(reported[index]?.cause).toBe(error);
    }

    persister.dispose();
  });

  it("reports a closed connection once, however many saves and retries follow it", async () => {
    const port = createFakePort();
    const { reported, onError } = recorder();
    const errors: Error[] = [];
    const persister = createSharedWorkerPersister({
      port,
      onError,
      throttleTime: 0,
      retry: ({ persistedClient: client, error, errorCount }) => {
        errors.push(error);
        return errorCount < 2 ? client : undefined;
      },
    });
    port.onclose?.(new Event("close"));

    await persister.persistClient(persistedClient());
    await persister.persistClient(persistedClient());

    expect(reported.map((error) => error.code)).toEqual(["transport"]);
    // `retry` still hears about every attempt, with the error that was reported.
    expect(errors).toHaveLength(4);
    expect(errors.every((error) => error === reported[0])).toBe(true);

    persister.dispose();
  });

  it("reports disposal once across the saves and reads that follow it", async () => {
    const { reported, onError } = recorder();
    const persister = createSharedWorkerPersister({
      port: createFakePort(),
      onError,
      throttleTime: 0,
    });
    persister.dispose();

    await persister.persistClient(persistedClient());
    expect(reported.map((error) => error.code)).toEqual(["disposed"]);
    await persister.persistClient(persistedClient());
    await expect(persister.restoreClient()).resolves.toBeUndefined();
    expect(reported).toHaveLength(1);
  });
});

/** A port that answers everything except `removeItem`, which it records and drops. */
function createPortIgnoringRemovals() {
  const recording = createRecordingPort();
  const answering = recording.port.postMessage.bind(recording.port);
  recording.port.postMessage = (request) => {
    if (request.op === "removeItem") {
      recording.sent.push(request);
    } else {
      answering(request);
    }
  };
  return recording;
}

/**
 * `persistQueryClient` starts saving only once its restore has resolved, and the
 * restore waits for the removal of a cache it can't use. So a removal that fails
 * has to resolve, or the tab would never save again.
 */
describe("a removal the worker cannot answer", () => {
  it.each([
    { entry: "busted", stored: { timestamp: Date.now(), buster: "v1" } },
    { entry: "expired", stored: { timestamp: 1, buster: "v2" } },
  ])("still restores and goes on to save when the stored entry is $entry", async ({ stored }) => {
    const { port, sent, store } = createPortIgnoringRemovals();
    const { reported, onError } = recorder();
    store.setItem("K", JSON.stringify({ ...persistedClient(), ...stored }));
    const persister = createSharedWorkerPersister({
      port,
      key: "K",
      timeoutMs: 20,
      throttleTime: 0,
      onError,
    });
    const queryClient = new QueryClient();
    const [unsubscribe, restored] = persistQueryClient({ queryClient, persister, buster: "v2" });

    await expect(restored).resolves.toBeUndefined();
    expect(sent.map(({ op }) => op)).toEqual(["getItem", "removeItem"]);
    expect(reported.map((error) => error.code)).toEqual(["timeout"]);
    expect(storageCauseOf(reported[0]).message).toMatch(/timed out after 20ms/);

    queryClient.setQueryData(["greeting"], "hello");
    await vi.waitFor(() => {
      expect(store.getItem("K")).toContain("hello");
    });
    // What was saved is a cache the next tab can use, so the stale one is gone.
    await expect(persister.restoreClient()).resolves.toMatchObject({ buster: "v2" });
    expect(reported).toHaveLength(1);

    unsubscribe();
    queryClient.clear();
    persister.dispose();
  });

  it("resolves a direct removeClient, and reports each failure with its cause", async () => {
    const { reported, onError } = recorder();
    const persister = createSharedWorkerPersister({ port: createErrorPort("no"), onError });

    await expect(persister.removeClient()).resolves.toBeUndefined();
    await expect(persister.removeClient()).resolves.toBeUndefined();

    expect(reported.map((error) => error.code)).toEqual(["protocol", "protocol"]);
    expect(reported[0]?.message).toMatch(/could not write/i);
    expect(storageCauseOf(reported[0]).message).toBe("no");

    persister.dispose();
  });

  it("leaves a storage on the same worker to say whether the entry was removed", async () => {
    const { FakeSharedWorker, constructions, store } = fakeSharedWorker();
    await withSharedWorker(FakeSharedWorker, async () => {
      const persister = createSharedWorkerPersister({ namespace: "app", key: "K" });
      await persister.persistClient(persistedClient());

      const storage = createSharedWorkerStorage({ namespace: "app" });
      // The same script URL and name, which is what makes it the same store.
      expect(constructions[1]).toEqual(constructions[0]);
      await storage.removeItem("K");
      expect(store.getItem("K")).toBeNull();

      storage.dispose();
      await expect(storage.removeItem("K")).rejects.toThrow(/disposed/);
      persister.dispose();
    });
  });

  it("reports a closed connection once, however many removals follow it", async () => {
    const port = createFakePort();
    const { reported, onError } = recorder();
    const persister = createSharedWorkerPersister({ port, onError });
    port.onclose?.(new Event("close"));

    await persister.removeClient();
    await persister.removeClient();

    expect(reported.map((error) => error.code)).toEqual(["transport"]);
  });
});

/**
 * Writes are throttled, so a burst of query-cache changes costs one round trip
 * to the worker rather than one per change. Timers are faked here because the
 * behaviour under test is entirely about when the second write is allowed
 * through; the port itself still answers on real microtasks.
 */
describe("throttling repeated writes", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("holds a second write back for a second by default", async () => {
    const { afterWaiting, afterSettling } = await persistTwice({}, 999);
    expect(afterWaiting).toBe("first");
    expect(afterSettling).toBe("second");
  });

  it("uses the caller's throttleTime instead when one is given", async () => {
    const { afterWaiting } = await persistTwice({ throttleTime: 50 }, 999);
    expect(afterWaiting).toBe("second");
  });
});
