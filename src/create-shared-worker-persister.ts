import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import type { Persister } from "@tanstack/query-persist-client-core";
import { createSharedWorkerStorage, splitConnectionOptions } from "./shared-worker-storage";
import type { SharedWorkerConnectionOptions, SharedWorkerStorage } from "./shared-worker-storage";

/** Options for {@link createAsyncStoragePersister}, minus the `storage` we supply. */
type AsyncStoragePersisterOptions = Parameters<typeof createAsyncStoragePersister>[0];
export type CreateSharedWorkerPersisterOptions = Omit<AsyncStoragePersisterOptions, "storage"> &
  SharedWorkerConnectionOptions;

/**
 * A TanStack `Persister` that also owns the storage behind it, so the
 * SharedWorker connection it opened can be released — and asked whether it
 * persists anything at all — without reaching for the storage itself.
 */
export interface SharedWorkerPersister extends Persister {
  /**
   * `"shared-worker"` when a transport was established, `"noop"` when one could
   * not be and nothing this persister saves is kept — the fallback taken when
   * `SharedWorker` is missing or refuses to be constructed. Fixed for the life
   * of the persister: a worker that fails *after* construction leaves this
   * `"shared-worker"`, and is reported through
   * {@link CreateSharedWorkerPersisterOptions.onError} instead.
   */
  readonly mode: SharedWorkerStorage["mode"];
  /**
   * Dispose the underlying storage: settle its in-flight requests and close the
   * port. Idempotent, and independent of any `signal` that was passed. The
   * persister object stays callable afterwards — with the storage gone a
   * restore resolves as though nothing were stored, and a save no longer
   * reaches the worker.
   */
  dispose: () => void;
  /**
   * The same teardown as {@link SharedWorkerPersister.dispose}, so a persister
   * scoped to a block can be declared with `using`. Needs TypeScript 5.2 or
   * newer to compile and `Symbol.dispose` at runtime.
   */
  [Symbol.dispose]: () => void;
}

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
