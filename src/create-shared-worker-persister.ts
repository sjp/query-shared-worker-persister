import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import type { Persister } from "@tanstack/query-persist-client-core";
import { createSharedWorkerStorage, splitConnectionOptions } from "./shared-worker-storage";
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
 * The storage stays reachable through the returned `dispose()`, for the
 * short-lived persisters — tests, hot reloads, a micro-frontend being unmounted
 * — that have to give the connection back, and through `mode`, for code that
 * wants to know whether anything is being persisted at all.
 */
export function createSharedWorkerPersister(
  options: CreateSharedWorkerPersisterOptions = {},
): SharedWorkerPersister {
  const { connection, rest: persisterOptions } = splitConnectionOptions(options);
  const storage = createSharedWorkerStorage(connection);
  const persister = createAsyncStoragePersister({ ...persisterOptions, storage });
  const dispose = () => {
    storage.dispose();
  };
  return { ...persister, mode: storage.mode, dispose, [Symbol.dispose]: dispose };
}
