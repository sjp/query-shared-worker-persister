import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import type { Persister } from "@tanstack/query-persist-client-core";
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
  const persister = createAsyncStoragePersister({
    ...persisterOptions,
    storage: {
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
      removeItem: storage.removeItem,
    },
  });
  const dispose = () => {
    storage.dispose();
  };
  return { ...persister, mode: storage.mode, dispose, [Symbol.dispose]: dispose };
}
