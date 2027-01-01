import {
  experimental_createQueryPersister,
  PERSISTER_KEY_PREFIX,
} from "@tanstack/query-persist-client-core";
import type { StoragePersisterOptions } from "@tanstack/query-persist-client-core";
import { createReportingStorage, splitConnectionOptions } from "./shared-worker-storage";
import type {
  DisposablePersisterHandle,
  SharedWorkerConnectionOptions,
  SharedWorkerStorage,
} from "./shared-worker-storage";

/**
 * Options for {@link experimental_createQueryPersister}, minus the `storage` we
 * supply. Its values are strings, because that is what the shared worker's
 * store holds.
 */
// `string` is also the upstream default, but it is pinned here on purpose: the
// comment above is only true while it holds, and the peer range allows a version
// that changes it.
// oxlint-disable-next-line typescript/no-unnecessary-type-arguments
type QueryPersisterOptions = Omit<StoragePersisterOptions<string>, "storage">;

/** What {@link experimental_createQueryPersister} hands back over a string store. */
type QueryPersister = ReturnType<typeof experimental_createQueryPersister<string>>;

export type CreateSharedWorkerQueryPersisterOptions = QueryPersisterOptions &
  SharedWorkerConnectionOptions;

/**
 * TanStack's per-query persister with the storage behind it attached, so the
 * SharedWorker connection it opened can be released — and asked whether it
 * persists anything at all — without holding the storage separately.
 */
export interface SharedWorkerQueryPersister extends QueryPersister, DisposablePersisterHandle {
  /**
   * The storage this persister was built on, for the calls TanStack's persister
   * doesn't make on your behalf — reading a key another app wrote, say.
   * `entries()` on it is already narrowed to the keys under this persister's
   * `prefix`. Its `setItem` and `removeItem` reject when they fail, unlike the
   * persister's own writes, which are reported and resolve.
   */
  readonly storage: SharedWorkerStorage;
}

/**
 * One-call convenience for per-query persistence: build a SharedWorker-backed
 * `AsyncStorage` and wrap it in TanStack's per-query persister, which stores one
 * key per query hash instead of the whole cache under one. Pass
 * `persisterFn` as a query's `persister`, and call `restoreQueries` to fill the
 * cache up front.
 *
 * The keys this persister writes all start with `prefix` (default
 * `"tanstack-query"`) followed by a `-`, and the storage is narrowed to exactly
 * that, so the reads behind `restoreQueries`, `persisterGc` and `removeQueries`
 * bring back this app's entries rather than everything else on the worker as
 * well. That is the reason to reach for this over assembling the two halves
 * yourself: they cannot drift apart.
 *
 * Apps sharing a worker need prefixes that don't overlap: `"app"` also matches
 * the keys of `"app-admin"`, and would restore and delete that app's entries. A
 * `namespace` avoids the question by giving an app a store of its own.
 *
 * A write the worker can't answer never fails a query: `persistQuery`,
 * `persisterGc`, `removeQueries` and the rest resolve all the same, and the
 * failure goes to `onError`, or to the console without one. To learn from the
 * call itself whether a write succeeded, make it on the returned `storage`.
 *
 * The storage stays reachable through the returned `storage` and `dispose()`,
 * for the short-lived persisters — tests, hot reloads, a micro-frontend being
 * unmounted — that have to give the connection back, and through `mode`, for
 * code that wants to know whether anything is being persisted at all.
 *
 * Named after the TanStack function it wraps, and experimental for the same
 * reason: that API's shape may change in a minor release, and this one follows
 * it.
 */
export function experimental_createSharedWorkerQueryPersister(
  options: CreateSharedWorkerQueryPersisterOptions = {},
): SharedWorkerQueryPersister {
  const { connection, rest: persisterOptions } = splitConnectionOptions(options);
  const { storage, reportWriteFailure } = createReportingStorage({
    ...connection,
    // TanStack joins `prefix` to each query hash with a `-`, and defaults the
    // prefix itself, so the filter is derived from the same two facts rather
    // than restated by the caller.
    entriesPrefix: `${persisterOptions.prefix ?? PERSISTER_KEY_PREFIX}-`,
  });
  // TanStack saves without awaiting the result, and awaits a removal before it
  // runs a query's `queryFn`, so a rejection from either would go unhandled or
  // fail the query. Both report and resolve here instead.
  const persister = experimental_createQueryPersister({
    ...persisterOptions,
    storage: {
      getItem: storage.getItem,
      entries: storage.entries,
      setItem: async (key, value) => {
        try {
          await storage.setItem(key, value);
        } catch (error) {
          reportWriteFailure(error);
        }
      },
      removeItem: async (key) => {
        try {
          await storage.removeItem(key);
        } catch (error) {
          reportWriteFailure(error);
        }
      },
    },
  });
  const dispose = () => {
    storage.dispose();
  };
  return { ...persister, storage, mode: storage.mode, dispose, [Symbol.dispose]: dispose };
}
