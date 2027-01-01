import { QueryClient } from "@tanstack/query-core";
import { describe, expect, it, vi } from "vitest";
import { experimental_createSharedWorkerQueryPersister } from "./create-shared-worker-query-persister";
import type { SharedWorkerQueryPersister } from "./create-shared-worker-query-persister";
import type { PortAdapter } from "./shared-worker-storage";
import {
  createErrorPort,
  createFakePort,
  createRecordingPort,
  fakeSharedWorker,
  recorder,
  rejectionFrom,
  storageCauseOf,
  withSharedWorker,
} from "./test-utils";
import { CacheStore } from "./worker/store";

// The sources are type checked without Node's types, and these tests only run
// in Node; this is the part of its `process` they use.
declare const process: Record<
  "on" | "off",
  (event: "unhandledRejection", listener: (reason: unknown) => void) => void
>;

/**
 * The one-call wrapper around TanStack's per-query persister: what it derives
 * from `prefix`, and that the storage it built stays reachable through it.
 */

/** The prefixes the `entries` requests on a port carried, in order. */
function entriesPrefixes(sent: Array<{ op: string; prefix?: string | undefined }>) {
  return sent.filter((request) => request.op === "entries").map((request) => request.prefix);
}

describe("experimental_createSharedWorkerQueryPersister", () => {
  it("persists a query in one tab and restores it in another", async () => {
    // Two storages over one CacheStore stand in for two tabs sharing a worker.
    const store = new CacheStore();
    const writer = experimental_createSharedWorkerQueryPersister({
      port: createFakePort(store),
      prefix: "MY_APP",
    });

    const source = new QueryClient();
    source.setQueryData(["user", 1], { name: "Ada" });
    const query = source.getQueryCache().find({ queryKey: ["user", 1] });
    if (!query) {
      throw new Error("the query was not created");
    }
    await writer.persistQuery(query);

    const reader = experimental_createSharedWorkerQueryPersister({
      port: createFakePort(store),
      prefix: "MY_APP",
    });
    const target = new QueryClient();
    await reader.restoreQueries(target);
    expect(target.getQueryData(["user", 1])).toEqual({ name: "Ada" });

    writer.dispose();
    reader.dispose();
  });

  it("narrows the worker's listing to the persister's own keys", async () => {
    const store = new CacheStore();
    store.setItem("OTHER-y", "someone else's");
    const { port, sent } = createRecordingPort(store);
    const persister = experimental_createSharedWorkerQueryPersister({ port, prefix: "MY_APP" });

    const source = new QueryClient();
    source.setQueryData(["user", 1], { name: "Ada" });
    for (const query of source.getQueryCache().getAll()) {
      await persister.persistQuery(query);
    }
    await persister.restoreQueries(new QueryClient());

    // The `-` TanStack joins `prefix` to a query hash with is part of the
    // filter, and the caller never had to know that.
    expect(entriesPrefixes(sent)).toEqual(["MY_APP-"]);
    // Typed as `unknown` because the entry holds asymmetric matchers, which do
    // not fit the `[string, string]` the resolved value is declared to be.
    const expected: unknown = [[expect.stringMatching(/^MY_APP-/), expect.any(String)]];
    await expect(persister.storage.entries()).resolves.toEqual(expected);

    persister.dispose();
  });

  it("derives the filter from TanStack's default prefix when none is given", async () => {
    const store = new CacheStore();
    store.setItem("tanstack-query-x", "ours");
    store.setItem("OTHER-y", "someone else's");
    const { port, sent } = createRecordingPort(store);
    const persister = experimental_createSharedWorkerQueryPersister({ port });

    await expect(persister.storage.entries()).resolves.toEqual([["tanstack-query-x", "ours"]]);
    expect(entriesPrefixes(sent)).toEqual(["tanstack-query-"]);

    persister.dispose();
  });

  it("keeps one app's per-query entries out of another's restore", async () => {
    const store = new CacheStore();
    const ours = experimental_createSharedWorkerQueryPersister({
      port: createFakePort(store),
      prefix: "MY_APP",
    });
    const theirs = experimental_createSharedWorkerQueryPersister({
      port: createFakePort(store),
      prefix: "OTHER_APP",
    });

    const source = new QueryClient();
    source.setQueryData(["user", 1], { name: "Ada" });
    for (const query of source.getQueryCache().getAll()) {
      await theirs.persistQuery(query);
    }

    const target = new QueryClient();
    await ours.restoreQueries(target);
    expect(target.getQueryData(["user", 1])).toBeUndefined();

    ours.dispose();
    theirs.dispose();
  });

  it("disposes the storage it created", async () => {
    const worker = fakeSharedWorker();
    await withSharedWorker(worker.FakeSharedWorker, async () => {
      const persister = experimental_createSharedWorkerQueryPersister();
      expect(persister.mode).toBe("shared-worker");

      persister.dispose();
      expect(worker.latest.close).toHaveBeenCalledTimes(1);
      await expect(persister.storage.setItem("k", "v")).rejects.toThrow(/disposed/);
      // Idempotent, like the storage's own disposal.
      expect(() => {
        persister.dispose();
      }).not.toThrow();
      expect(worker.latest.close).toHaveBeenCalledTimes(1);
    });
  });

  it("disposes the storage at the end of a `using` block", async () => {
    const worker = fakeSharedWorker();
    await withSharedWorker(worker.FakeSharedWorker, () => {
      {
        using persister = experimental_createSharedWorkerQueryPersister();
        expect(persister.mode).toBe("shared-worker");
      }
      expect(worker.latest.close).toHaveBeenCalledTimes(1);
    });
  });

  it("reports mode `noop`, and persists nothing, where there is no SharedWorker", async () => {
    await withSharedWorker(undefined, async () => {
      const persister = experimental_createSharedWorkerQueryPersister({ onError: () => {} });
      expect(persister.mode).toBe("noop");

      const source = new QueryClient();
      source.setQueryData(["user", 1], { name: "Ada" });
      for (const query of source.getQueryCache().getAll()) {
        await persister.persistQuery(query);
      }

      const target = new QueryClient();
      await persister.restoreQueries(target);
      expect(target.getQueryData(["user", 1])).toBeUndefined();
    });
  });
});

/** A port that answers reads from `store` and leaves every write unanswered. */
function createUnwritablePort(store: CacheStore): PortAdapter {
  const port = createFakePort(store);
  const answer = port.postMessage;
  port.postMessage = (request) => {
    if (request.op === "getItem" || request.op === "entries") {
      answer(request);
    }
  };
  return port;
}

/** Fetch `["user", id]` through the persister with a client of its own. */
async function fetchUser(persister: SharedWorkerQueryPersister, id = 1) {
  const queryFn = vi.fn<() => Promise<string>>().mockResolvedValue("fresh");
  const client = new QueryClient({
    defaultOptions: { queries: { persister: persister.persisterFn } },
  });
  // Its replacement, `query`, is missing from the oldest releases supported.
  // oxlint-disable-next-line typescript/no-deprecated
  const data = await client.fetchQuery({ queryKey: ["user", id], queryFn });
  return { data, queryFn };
}

/**
 * Run `fn`, give the saves TanStack schedules behind a fetch time to settle, and
 * hand back every rejection nothing handled meanwhile.
 */
async function unhandledRejectionsDuring(fn: () => Promise<void>): Promise<unknown[]> {
  const unhandled: unknown[] = [];
  const listener = (reason: unknown) => void unhandled.push(reason);
  process.on("unhandledRejection", listener);
  try {
    await fn();
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
  } finally {
    process.off("unhandledRejection", listener);
  }
  return unhandled;
}

/** What the persister would have stored for `["user", 1]`. */
function entry(dataUpdatedAt: number, buster = "") {
  return JSON.stringify({
    buster,
    queryHash: '["user",1]',
    queryKey: ["user", 1],
    state: { data: "stored", dataUpdatedAt },
  });
}

describe("a write the worker cannot answer", () => {
  const storageKey = 'tanstack-query-["user",1]';

  it.each([
    ["unreadable", "{not json"],
    ["expired", entry(1)],
    ["busted", entry(Date.now(), "old")],
  ])("still fetches a query whose %s entry cannot be removed", async (_, stored) => {
    const store = new CacheStore();
    store.setItem(storageKey, stored);
    const { reported, onError } = recorder();
    const persister = experimental_createSharedWorkerQueryPersister({
      port: createUnwritablePort(store),
      timeoutMs: 20,
      onError,
    });

    const unhandled = await unhandledRejectionsDuring(async () => {
      const { data, queryFn } = await fetchUser(persister);
      expect(data).toBe("fresh");
      expect(queryFn).toHaveBeenCalledTimes(1);
    });

    expect(unhandled).toEqual([]);
    // The removal, then the save of the fetched data.
    expect(reported.map((error) => error.code)).toEqual(["timeout", "timeout"]);

    persister.dispose();
  });

  it("reports a closed connection once, however many queries are fetched after it", async () => {
    const port = createFakePort();
    const { reported, onError } = recorder();
    const persister = experimental_createSharedWorkerQueryPersister({ port, onError });
    port.onclose?.(new Event("close"));

    const unhandled = await unhandledRejectionsDuring(async () => {
      for (const id of [1, 2, 3]) {
        expect((await fetchUser(persister, id)).data).toBe("fresh");
      }
    });

    expect(unhandled).toEqual([]);
    expect(reported.map((error) => error.code)).toEqual(["transport"]);

    persister.dispose();
  });

  it("reports disposal once across the reads and writes that follow it", async () => {
    const { reported, onError } = recorder();
    const persister = experimental_createSharedWorkerQueryPersister({
      port: createFakePort(),
      onError,
    });
    persister.dispose();

    const unhandled = await unhandledRejectionsDuring(async () => {
      const client = new QueryClient();
      client.setQueryData(["user", 1], "fresh");
      // A write comes first here, so it is what says so; the fetches are quiet.
      await persister.persistQueryByKey(["user", 1], client);
      expect(reported.map((error) => error.code)).toEqual(["disposed"]);
      for (const id of [1, 2]) {
        expect((await fetchUser(persister, id)).data).toBe("fresh");
      }
    });

    expect(unhandled).toEqual([]);
    expect(reported).toHaveLength(1);
  });

  it("reports each failed save with its cause, and resolves", async () => {
    const { reported, onError } = recorder();
    const persister = experimental_createSharedWorkerQueryPersister({
      port: createErrorPort("store is full"),
      onError,
    });
    const client = new QueryClient();
    client.setQueryData(["user", 1], "fresh");

    await persister.persistQueryByKey(["user", 1], client);
    await persister.persistQueryByKey(["user", 1], client);

    // The oldest supported releases resolve without waiting for the save.
    await vi.waitFor(() => {
      expect(reported.map((error) => error.code)).toEqual(["protocol", "protocol"]);
    });
    expect(reported[0]?.message).toMatch(/could not write.*store is full/i);
    expect(storageCauseOf(reported[0]).message).toBe("store is full");

    persister.dispose();
  });

  it("completes garbage collection and removal when entries cannot be removed", async () => {
    const store = new CacheStore();
    store.setItem(storageKey, entry(1));
    const { reported, onError } = recorder();
    const persister = experimental_createSharedWorkerQueryPersister({
      port: createUnwritablePort(store),
      timeoutMs: 20,
      onError,
    });

    await expect(persister.persisterGc()).resolves.toBeUndefined();
    await expect(persister.removeQueries()).resolves.toBeUndefined();
    expect(reported.map((error) => error.code)).toEqual(["timeout", "timeout"]);

    persister.dispose();
  });

  it("leaves writes made directly on `storage` rejecting, and unreported", async () => {
    const { reported, onError } = recorder();
    const persister = experimental_createSharedWorkerQueryPersister({
      port: createErrorPort(),
      onError,
    });

    expect((await rejectionFrom(() => persister.storage.setItem("k", "v"))).code).toBe("protocol");
    expect((await rejectionFrom(() => persister.storage.removeItem("k"))).code).toBe("protocol");
    expect(reported).toEqual([]);

    persister.dispose();
  });
});
