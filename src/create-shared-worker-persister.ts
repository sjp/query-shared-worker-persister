import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import type { AsyncStorage, Persister } from "@tanstack/query-persist-client-core";
import { createReportingStorage, splitConnectionOptions } from "./shared-worker-storage";
import type {
  DisposablePersisterHandle,
  SharedWorkerConnectionOptions,
} from "./shared-worker-storage";

/** Options for {@link createAsyncStoragePersister}, minus the `storage` we supply. */
type AsyncStoragePersisterOptions = Parameters<typeof createAsyncStoragePersister>[0];
export type CreateSharedWorkerPersisterOptions = Omit<AsyncStoragePersisterOptions, "storage"> &
  SharedWorkerConnectionOptions;

/**
 * A TanStack `Persister` that also owns the storage behind it, so the
 * SharedWorker connection it opened can be released — and asked whether it
 * persists anything at all — without reaching for the storage itself.
 */
export interface SharedWorkerPersister extends Persister, DisposablePersisterHandle {}

/**
 * One-call convenience: build a SharedWorker-backed `AsyncStorage` and wrap it
 * in TanStack's async-storage persister. Drop the result straight into
 * `PersistQueryClientProvider`'s `persistOptions.persister`.
 *
 * A save the worker can't answer is reported to `onError`, or to the console
 * without one, because `persistClient` resolves however the save went. `retry`,
 * if given, is called with the original error as well, and each attempt it makes
 * that fails is reported in turn.
 *
 * A removal is reported in the same way, and `removeClient` resolves however it
 * went, so that a restore that has to discard an expired or busted cache still
 * completes and the tab goes on to save. Calling `removeClient` yourself
 * therefore doesn't tell you whether the entry is gone; to find out from the
 * call, remove the persister's `key` through a `createSharedWorkerStorage`
 * built with the same `namespace` and `workerUrl`, whose `removeItem` rejects.
 *
 * The storage stays reachable through the returned `dispose()`, for the
 * short-lived persisters — tests, hot reloads, a micro-frontend being unmounted
 * — that have to give the connection back, and through `mode`, for code that
 * wants to know whether anything is being persisted at all.
 */
export function createSharedWorkerPersister(
  options: CreateSharedWorkerPersisterOptions = {},
): SharedWorkerPersister {
  const { connection, rest: persisterOptions } = splitConnectionOptions(options);
  const { storage, reportWriteFailure } = createReportingStorage(connection);
  const reportingStorage: AsyncStorage = {
    getItem: storage.getItem,
    // TanStack catches a failed save and, without a `retry`, drops the error,
    // so it is reported on the way past. It still rejects, which is what
    // `retry` runs on.
    setItem: async (key, value) => {
      try {
        await storage.setItem(key, value);
      } catch (error) {
        reportWriteFailure(error);
        throw error;
      }
    },
    // `persistQueryClient` awaits this when the stored cache is expired or
    // busted, and saves nothing for the life of the tab if it rejects. So it
    // reports and resolves: an entry left behind is checked again by the next
    // restore, and replaced by the next save.
    removeItem: async (key) => {
      try {
        await storage.removeItem(key);
      } catch (error) {
        reportWriteFailure(error);
      }
    },
  };
  const persister = createAsyncStoragePersister({
    ...persisterOptions,
    // Given no storage, TanStack's persister does nothing at all. Given one that
    // drops its writes, it would still run `serialize` over the whole cache on
    // every save, for a result nobody keeps.
    storage: storage.mode === "noop" ? undefined : reportingStorage,
  });
  const dispose = () => {
    storage.dispose();
  };
  return { ...persister, mode: storage.mode, dispose, [Symbol.dispose]: dispose };
}
