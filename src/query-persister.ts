// The `/query-persister` entry point: the per-query persister, which needs only
// `@tanstack/query-persist-client-core`, so an app that imports nothing else
// from this package can leave `@tanstack/query-async-storage-persister` out.
export {
  type CreateSharedWorkerQueryPersisterOptions,
  experimental_createSharedWorkerQueryPersister,
  type SharedWorkerQueryPersister,
} from "./create-shared-worker-query-persister";
