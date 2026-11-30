// The subpath entry points, imported by the package's own name so the
// `exports` map is what resolves them, as it is in an application. Each export
// has to be reachable from the entry point that the README names for it, and
// has to be the same declaration the root exports, so that code moving from one
// import to the other keeps type checking.
import * as root from "@sjpnz/query-shared-worker-persister";
import {
  type CreateSharedWorkerPersisterOptions,
  createSharedWorkerPersister,
  type SharedWorkerPersister,
} from "@sjpnz/query-shared-worker-persister/persister";
import {
  type CreateSharedWorkerQueryPersisterOptions,
  experimental_createSharedWorkerQueryPersister,
  type SharedWorkerQueryPersister,
} from "@sjpnz/query-shared-worker-persister/query-persister";
import {
  type CreateSharedWorkerStorageOptions,
  createSharedWorkerStorage,
  isSharedWorkerSupported,
  type PortAdapter,
  PROTOCOL_VERSION,
  type SharedWorkerConnectionOptions,
  type SharedWorkerStorage,
  SharedWorkerStorageError,
  type SharedWorkerStorageErrorCode,
  type StorageEntries,
  type StorageRequest,
  type StorageResponse,
  type StorageResult,
} from "@sjpnz/query-shared-worker-persister/storage";

// Assigning each subpath's export to the root's (and the other way, for the
// types) fails if the two ever stop being the same declaration.
const sameValues: [
  typeof root.createSharedWorkerPersister,
  typeof root.experimental_createSharedWorkerQueryPersister,
  typeof root.createSharedWorkerStorage,
  typeof root.isSharedWorkerSupported,
  typeof root.PROTOCOL_VERSION,
  typeof root.SharedWorkerStorageError,
] = [
  createSharedWorkerPersister,
  experimental_createSharedWorkerQueryPersister,
  createSharedWorkerStorage,
  isSharedWorkerSupported,
  PROTOCOL_VERSION,
  SharedWorkerStorageError,
];

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameTypes: [
  Same<CreateSharedWorkerPersisterOptions, root.CreateSharedWorkerPersisterOptions>,
  Same<SharedWorkerPersister, root.SharedWorkerPersister>,
  Same<CreateSharedWorkerQueryPersisterOptions, root.CreateSharedWorkerQueryPersisterOptions>,
  Same<SharedWorkerQueryPersister, root.SharedWorkerQueryPersister>,
  Same<CreateSharedWorkerStorageOptions, root.CreateSharedWorkerStorageOptions>,
  Same<PortAdapter, root.PortAdapter>,
  Same<SharedWorkerConnectionOptions, root.SharedWorkerConnectionOptions>,
  Same<SharedWorkerStorage, root.SharedWorkerStorage>,
  Same<SharedWorkerStorageErrorCode, root.SharedWorkerStorageErrorCode>,
  Same<StorageEntries, root.StorageEntries>,
  Same<StorageRequest, root.StorageRequest>,
  Same<StorageResponse, root.StorageResponse>,
  Same<StorageResult, root.StorageResult>,
] = [true, true, true, true, true, true, true, true, true, true, true, true, true];

console.debug(sameValues, sameTypes);
