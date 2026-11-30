// The `/storage` entry point: the SharedWorker-backed `AsyncStorage` and what it
// is built from, with no TanStack code at run time. Its types name
// `@tanstack/query-persist-client-core`, so that peer is still needed to type
// check, but `@tanstack/query-async-storage-persister` is not needed at all.
export {
  type CreateSharedWorkerStorageOptions,
  createSharedWorkerStorage,
  isSharedWorkerSupported,
  type PortAdapter,
  type SharedWorkerConnectionOptions,
  type SharedWorkerStorage,
  SharedWorkerStorageError,
  type SharedWorkerStorageErrorCode,
} from "./shared-worker-storage";
export {
  PROTOCOL_VERSION,
  type StorageEntries,
  type StorageRequest,
  type StorageResponse,
  type StorageResult,
} from "./worker/protocol";
