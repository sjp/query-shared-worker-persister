// The root entry point re-exports everything, so it needs both TanStack peers:
// importing it resolves `@tanstack/query-async-storage-persister` even when only
// the per-query persister or the storage is used. The `/storage`,
// `/persister` and `/query-persister` entry points each need only what they use.
export {
  type CreateSharedWorkerPersisterOptions,
  createSharedWorkerPersister,
  type SharedWorkerPersister,
} from "./create-shared-worker-persister";
export {
  type CreateSharedWorkerQueryPersisterOptions,
  experimental_createSharedWorkerQueryPersister,
  type SharedWorkerQueryPersister,
} from "./create-shared-worker-query-persister";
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
