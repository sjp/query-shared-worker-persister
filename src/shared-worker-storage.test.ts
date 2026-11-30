import { describe, expect, it, vi } from "vitest";
import { createSharedWorkerStorage } from "./shared-worker-storage";
import type { PortAdapter } from "./shared-worker-storage";
import {
  createDeadPort,
  createErrorPort,
  createFakePort,
  createRecordingPort,
  createResultPort,
  fakeSharedWorker,
  messageErrorEvent,
  messageEvent,
  recorder,
  rejectionFrom,
  withConsoleSpies,
  withDocument,
  withSharedWorker,
} from "./test-utils";
import { respond } from "./worker/connection";
import { PROTOCOL_VERSION } from "./worker/protocol";
import type { StorageRequest, StorageResponse } from "./worker/protocol";
import { CacheStore } from "./worker/store";

/**
 * The client half's own behaviour over a port: round trips, correlating
 * responses to the requests that asked for them, disposal, and the version
 * every message is stamped with.
 *
 * The rest of the client's tests are in the sibling
 * `shared-worker-storage.*.test.ts` files, one concern to a file.
 */

/**
 * A port answering as a worker on some other build would: the reply is the
 * real one this package produces, restamped with `version` — or with the
 * field removed entirely, which is what a worker predating it sends.
 */
function createPortSpeaking(version: number | undefined): PortAdapter {
  const store = new CacheStore();
  const port: PortAdapter = {
    onmessage: null,
    postMessage(request: StorageRequest) {
      const response: Record<string, unknown> = { ...respond(store, request) };
      if (version === undefined) {
        delete response.version;
      } else {
        response.version = version;
      }
      queueMicrotask(() => {
        port.onmessage?.(messageEvent(response));
      });
    },
  };
  return port;
}

describe("createSharedWorkerStorage", () => {
  it("returns null for a missing key", async () => {
    const storage = createSharedWorkerStorage({ port: createFakePort() });
    await expect(storage.getItem("missing")).resolves.toBeNull();
    storage.dispose();
  });

  it("round-trips setItem -> getItem through the worker protocol", async () => {
    const storage = createSharedWorkerStorage({ port: createFakePort() });
    await storage.setItem("k", "v");
    await expect(storage.getItem("k")).resolves.toBe("v");
    storage.dispose();
  });

  it("removeItem clears a stored value", async () => {
    const storage = createSharedWorkerStorage({ port: createFakePort() });
    await storage.setItem("k", "v");
    await storage.removeItem("k");
    await expect(storage.getItem("k")).resolves.toBeNull();
    storage.dispose();
  });

  it("entries returns every pair held by the worker", async () => {
    const storage = createSharedWorkerStorage({ port: createFakePort() });
    await expect(storage.entries()).resolves.toEqual([]);
    await storage.setItem("a", "1");
    await storage.setItem("b", "2");
    await expect(storage.entries()).resolves.toEqual([
      ["a", "1"],
      ["b", "2"],
    ]);
    await storage.removeItem("a");
    await expect(storage.entries()).resolves.toEqual([["b", "2"]]);
    storage.dispose();
  });

  it("rejects a write whose response carries the wrong result shape", async () => {
    // A same-origin sender - or a mismatched build sharing the worker - can
    // answer with a well-formed envelope carrying the other operation's result.
    // Only `entries` is answered with pairs, so a write answered with them is
    // answering some other request.
    using storage = createSharedWorkerStorage({
      port: createResultPort([["a", "1"]]),
      timeoutMs: 60_000,
    });
    await expect(storage.setItem("k", "v")).rejects.toThrow(/unexpected setItem result/);
    // The mismatch runs the other way too - a read answered with a value only a
    // write or a `getItem` could have produced - where it surfaces as an empty
    // read and a report rather than a rejection; see the diagnostics suite.
  });

  it("settles a request from a port that answers inside postMessage", async () => {
    // The port in this package's own documentation replies synchronously, and a
    // response can only be correlated to a request already in the pending map.
    // Post before registering the entry and that reply arrives with nothing to
    // settle, leaving the documented port's every request to its timeout.
    vi.useFakeTimers();
    try {
      const store = new CacheStore();
      const port: PortAdapter = {
        onmessage: null,
        postMessage(request: StorageRequest) {
          port.onmessage?.(messageEvent(respond(store, request)));
        },
      };
      using storage = createSharedWorkerStorage({ port, timeoutMs: 60_000 });
      await storage.setItem("k", "v");
      await expect(storage.getItem("k")).resolves.toBe("v");
      // Each request was answered before its own `setTimeout` returned, so a
      // timer cleared on the wrong side of that would still be scheduled here.
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("correlates concurrent requests to the correct responses", async () => {
    const storage = createSharedWorkerStorage({ port: createFakePort() });
    await Promise.all([storage.setItem("a", "1"), storage.setItem("b", "2")]);
    const [a, b] = await Promise.all([storage.getItem("a"), storage.getItem("b")]);
    expect(a).toBe("1");
    expect(b).toBe("2");
    storage.dispose();
  });

  it("clears the timer of a request the worker answered, leaving nothing scheduled", async () => {
    vi.useFakeTimers();
    try {
      // Far longer than the test runs, so a timer that outlived its request
      // would still be scheduled at the end of it. A request settles on the
      // worker's reply, which arrives on a microtask and so is unaffected by
      // the clock being faked.
      const storage = createSharedWorkerStorage({ port: createFakePort(), timeoutMs: 60_000 });
      await storage.setItem("k", "v");
      await expect(storage.getItem("k")).resolves.toBe("v");
      // Hundreds of requests over a page's life would otherwise each leave a
      // timer to fire long after the request it was meant to bound.
      expect(vi.getTimerCount()).toBe(0);
      storage.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects a write when the worker reports an error", async () => {
    const storage = createSharedWorkerStorage({ port: createErrorPort() });
    await expect(storage.setItem("k", "v")).rejects.toThrow("boom");
    storage.dispose();
  });

  it("rejects a write that times out", async () => {
    const storage = createSharedWorkerStorage({ port: createDeadPort(), timeoutMs: 20 });
    await expect(storage.setItem("k", "v")).rejects.toThrow(/timed out/);
    storage.dispose();
  });

  it("rejects in-flight writes when disposed", async () => {
    const storage = createSharedWorkerStorage({ port: createDeadPort() });
    const inflight = storage.setItem("k", "v");
    storage.dispose();
    await expect(inflight).rejects.toThrow(/disposed/);
  });

  it("closes the port and detaches handlers when disposed", () => {
    const close = vi.fn<() => void>();
    const port: PortAdapter = { onmessage: null, postMessage() {}, close };
    const storage = createSharedWorkerStorage({ port });
    storage.dispose();
    expect(close).toHaveBeenCalledTimes(1);
    expect(port.onmessage).toBeNull();
    expect(port.onmessageerror).toBeNull();
  });

  it("rejects writes issued after disposal without waiting out the timeout", async () => {
    const postMessage = vi.fn<(message: StorageRequest) => void>();
    // The timeout is far longer than the test could tolerate, so a rejection
    // arriving at all proves it came from the fast path rather than the timer.
    const port: PortAdapter = { onmessage: null, postMessage };
    const storage = createSharedWorkerStorage({ port, timeoutMs: 60_000 });
    storage.dispose();
    await expect(storage.setItem("k", "v")).rejects.toThrow(/disposed/);
    await expect(storage.removeItem("k")).rejects.toThrow(/disposed/);
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("is idempotent: disposing twice does not close the port twice or throw", () => {
    const close = vi.fn<() => void>();
    const port: PortAdapter = { onmessage: null, postMessage() {}, close };
    const storage = createSharedWorkerStorage({ port });
    storage.dispose();
    expect(() => {
      storage.dispose();
    }).not.toThrow();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("disposes through Symbol.dispose exactly as dispose does", async () => {
    const close = vi.fn<() => void>();
    const port: PortAdapter = { onmessage: null, postMessage() {}, close };
    const storage = createSharedWorkerStorage({ port, timeoutMs: 60_000 });
    const inflight = storage.setItem("k", "v");
    storage[Symbol.dispose]();
    await expect(inflight).rejects.toThrow(/disposed/);
    expect(close).toHaveBeenCalledTimes(1);
    expect(port.onmessage).toBeNull();
    // The two names are one teardown, so the other is a no-op afterwards.
    storage.dispose();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("releases the storage when a `using` declaration goes out of scope", async () => {
    const close = vi.fn<() => void>();
    const port: PortAdapter = { onmessage: null, postMessage() {}, close };
    let inflight: Promise<unknown>;
    {
      using storage = createSharedWorkerStorage({ port, timeoutMs: 60_000 });
      inflight = Promise.resolve(storage.setItem("k", "v"));
      expect(close).not.toHaveBeenCalled();
    }
    expect(close).toHaveBeenCalledTimes(1);
    await expect(inflight).rejects.toThrow(/disposed/);
  });

  it("logs a message error and leaves the requests in flight to their own fate", async () => {
    await withConsoleSpies(async ({ error }) => {
      const deadPort = createDeadPort();
      const storage = createSharedWorkerStorage({ port: deadPort, timeoutMs: 20 });
      const inflight = storage.setItem("k", "v");
      deadPort.onmessageerror?.(messageErrorEvent());
      // The event names no request, so this one is not settled by it: it fails
      // on its own deadline, and says so rather than blaming the bad message.
      await expect(inflight).rejects.toThrow(/timed out/);
      expect(error).toHaveBeenCalledTimes(1);
      storage.dispose();
    });
  });

  it("keeps the port usable after a single undeserializable message", async () => {
    await withConsoleSpies(async ({ error }) => {
      const port = createFakePort();
      const storage = createSharedWorkerStorage({ port });
      port.onmessageerror?.(messageErrorEvent());
      // The worker is still there, so the next round trip must go through.
      await storage.setItem("k", "v");
      await expect(storage.getItem("k")).resolves.toBe("v");
      expect(error).toHaveBeenCalledTimes(1);
      storage.dispose();
    });
  });

  it.each([
    ["a message that is not a response", { kind: "broadcast", id: 1, payload: "hi" }],
    ["a response with no ok flag", { kind: "response", id: 1, result: "v" }],
    ["an ok response with no result", { kind: "response", id: 1, ok: true }],
    ["an error response with no message", { kind: "response", id: 1, ok: false }],
    [
      "a response whose version is not a number",
      { kind: "response", id: 1, version: "1", ok: true, result: "v" },
    ],
    ["a non-object payload", "hello"],
  ])("ignores %s and leaves the request pending", async (_label, data) => {
    const port = createDeadPort();
    const storage = createSharedWorkerStorage({ port, timeoutMs: 20 });
    const inflight = storage.setItem("k", "v");
    port.onmessage?.(messageEvent(data));
    // Only the timeout settles it, proving the stray message never matched the
    // pending id - it would otherwise have settled the request early.
    await expect(inflight).rejects.toThrow(/timed out/);
    storage.dispose();
  });

  it("still settles a real response delivered after a stray message", async () => {
    const store = new CacheStore();
    store.setItem("k", "v");
    const port = createFakePort(store);
    const storage = createSharedWorkerStorage({ port });
    const inflight = storage.getItem("k");
    port.onmessage?.(messageEvent({ kind: "broadcast", id: 1 }));
    await expect(inflight).resolves.toBe("v");
    storage.dispose();
  });

  it("disposes when the provided signal aborts", async () => {
    const controller = new AbortController();
    const storage = createSharedWorkerStorage({
      port: createDeadPort(),
      signal: controller.signal,
    });
    const inflight = storage.setItem("k", "v");
    controller.abort();
    await expect(inflight).rejects.toThrow(/disposed/);
  });

  it("never takes up its port when given an already-aborted signal", async () => {
    const { reported, onError } = recorder();
    const port = createFakePort();
    const storage = createSharedWorkerStorage({ port, signal: AbortSignal.abort(), onError });

    // The port was never taken up: no handler was installed on it, so nothing
    // it says is ever processed and it is still the caller's to use. Nothing is
    // reported either, for a storage nobody asked to keep.
    expect(port.onmessage).toBeNull();
    expect(reported).toEqual([]);
    // In every other way it is the storage a `dispose()` on the next line would
    // have left: writes reject, reads resolve empty, disposal has nothing to do.
    expect(storage.mode).toBe("shared-worker");
    expect((await rejectionFrom(() => storage.setItem("k", "v"))).code).toBe("disposed");
    await expect(storage.getItem("k")).resolves.toBeNull();
    await expect(storage.entries()).resolves.toEqual([]);
    expect(() => {
      storage.dispose();
    }).not.toThrow();
  });

  it("constructs no SharedWorker when the signal has already aborted", async () => {
    const { reported, onError } = recorder();
    const worker = fakeSharedWorker();
    await withSharedWorker(worker.FakeSharedWorker, async () => {
      const storage = createSharedWorkerStorage({ signal: AbortSignal.abort(), onError });
      // No worker process is spawned, and no connection opened, for a storage
      // that is over before it begins.
      expect(worker.constructions).toEqual([]);
      expect(reported).toEqual([]);
      expect((await rejectionFrom(() => storage.setItem("k", "v"))).code).toBe("disposed");
    });
  });

  it("says nothing about an environment it was aborted out of", async () => {
    const { reported, onError } = recorder();
    // In a browser, so the silence can only come from the abort.
    await withDocument({}, () =>
      withSharedWorker(undefined, () => {
        const storage = createSharedWorkerStorage({ signal: AbortSignal.abort(), onError });
        // The no-op fallback is still all there was to give, and `mode` still says
        // so; there is just nobody left to warn about it.
        expect(storage.mode).toBe("noop");
        expect(reported).toEqual([]);
      }),
    );
  });

  it("detaches its abort listener when disposed by hand", () => {
    // One controller can outlive many storages, and every listener left on it
    // holds its storage - pending map and port included - alive with it.
    const controller = new AbortController();
    const { signal } = controller;
    const add = vi.spyOn(signal, "addEventListener");
    const remove = vi.spyOn(signal, "removeEventListener");
    const storage = createSharedWorkerStorage({ port: createFakePort(), signal });

    storage.dispose();

    // Every listener the storage attached was handed back, so nothing of it is
    // still reachable from a signal that may never abort.
    const attached = add.mock.calls.map(([, listener]) => listener);
    const detached = remove.mock.calls.map(([, listener]) => listener);
    expect(attached).toHaveLength(1);
    expect(detached).toEqual(attached);
    // Aborting a signal the storage has let go of is still a no-op for it.
    expect(() => {
      controller.abort();
    }).not.toThrow();
  });
});

describe("the protocol version", () => {
  it("travels out on every request", async () => {
    const { port, sent } = createRecordingPort();
    const storage = createSharedWorkerStorage({ port });
    await storage.setItem("k", "v");
    await storage.getItem("k");
    await storage.entries();
    await storage.removeItem("k");
    storage.dispose();
    expect(sent).toHaveLength(4);
    for (const request of sent) {
      expect(request.version).toBe(PROTOCOL_VERSION);
    }
  });

  it("comes back on every response the worker sends", async () => {
    const sent: StorageResponse[] = [];
    const port: PortAdapter = {
      onmessage: null,
      postMessage(request: StorageRequest) {
        const response = respond(new CacheStore(), request);
        sent.push(response);
        queueMicrotask(() => port.onmessage?.(messageEvent(response)));
      },
    };
    const storage = createSharedWorkerStorage({ port });
    await storage.getItem("k");
    storage.dispose();
    expect(sent).toEqual([
      { kind: "response", version: PROTOCOL_VERSION, id: 1, ok: true, result: null },
    ]);
  });

  it("is assumed to be 1 when a response carries none, so an older worker still answers", async () => {
    const storage = createSharedWorkerStorage({ port: createPortSpeaking(undefined) });
    await expect(storage.setItem("k", "v")).resolves.toBeUndefined();
    await expect(storage.getItem("k")).resolves.toBe("v");
    await expect(storage.entries()).resolves.toEqual([["k", "v"]]);
    storage.dispose();
  });

  it("fails a write answered in another version, naming both", async () => {
    const storage = createSharedWorkerStorage({ port: createPortSpeaking(PROTOCOL_VERSION + 1) });
    const failure = await rejectionFrom(() => storage.setItem("k", "v"));
    expect(failure.code).toBe("protocol");
    expect(failure.message).toContain(`version ${PROTOCOL_VERSION + 1}`);
    expect(failure.message).toContain(`this build speaks ${PROTOCOL_VERSION}`);
    storage.dispose();
  });

  it("resolves a read answered in another version empty, and reports why", async () => {
    const { reported, onError } = recorder();
    const storage = createSharedWorkerStorage({
      port: createPortSpeaking(PROTOCOL_VERSION + 1),
      onError,
    });
    await expect(storage.getItem("k")).resolves.toBeNull();
    storage.dispose();
    expect(reported).toHaveLength(1);
    expect(reported[0]?.code).toBe("protocol");
    expect(reported[0]?.message).toContain(`version ${PROTOCOL_VERSION + 1}`);
  });

  it("is reported once however many reads meet a worker in another version", async () => {
    const { reported, onError } = recorder();
    const storage = createSharedWorkerStorage({
      port: createPortSpeaking(PROTOCOL_VERSION + 1),
      onError,
    });
    for (let read = 0; read < 5; read++) {
      await expect(storage.getItem(`k${read}`)).resolves.toBeNull();
      await expect(storage.entries()).resolves.toEqual([]);
    }
    storage.dispose();
    expect(reported).toHaveLength(1);
    expect(reported[0]?.code).toBe("protocol");
  });

  it("stops posting once a worker has answered in another version, failing writes with the same error", async () => {
    const port = createPortSpeaking(PROTOCOL_VERSION + 1);
    const posted = vi.spyOn(port, "postMessage");
    const { onError } = recorder();
    const storage = createSharedWorkerStorage({ port, onError });
    const first = await rejectionFrom(() => storage.setItem("k", "v"));
    expect(posted).toHaveBeenCalledTimes(1);
    const later = await rejectionFrom(() => storage.setItem("k", "v"));
    await expect(storage.removeItem("k")).rejects.toBe(first);
    await expect(storage.getItem("k")).resolves.toBeNull();
    await expect(storage.entries()).resolves.toEqual([]);
    expect(later).toBe(first);
    expect(posted).toHaveBeenCalledTimes(1);
    storage.dispose();
  });

  it("settles what is in flight when a worker answers in another version, without waiting for the timeout", async () => {
    // Holds every request and answers only the first, in a foreign version, so
    // the rest are still in flight when the mismatch is found.
    const held: StorageRequest[] = [];
    const port: PortAdapter = {
      onmessage: null,
      postMessage(request: StorageRequest) {
        held.push(request);
      },
    };
    const { reported, onError } = recorder();
    const storage = createSharedWorkerStorage({ port, onError, timeoutMs: Infinity });
    const first = storage.getItem("a");
    const read = storage.entries();
    const write = rejectionFrom(() => storage.setItem("b", "v"));
    expect(held).toHaveLength(3);
    const [answered] = held;
    port.onmessage?.(
      messageEvent({
        kind: "response",
        id: answered?.id,
        version: PROTOCOL_VERSION + 1,
        ok: true,
        result: null,
      }),
    );
    await expect(first).resolves.toBeNull();
    await expect(read).resolves.toEqual([]);
    expect((await write).code).toBe("protocol");
    expect(reported).toHaveLength(1);
    // The port is let go of, as for any other terminal failure.
    expect(port.onmessage).toBeNull();
    storage.dispose();
  });
});
