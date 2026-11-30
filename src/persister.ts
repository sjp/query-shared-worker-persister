// The `/persister` entry point: the whole-client persister, which needs both
// TanStack peers, `@tanstack/query-async-storage-persister` included.
export {
  type CreateSharedWorkerPersisterOptions,
  createSharedWorkerPersister,
  type SharedWorkerPersister,
} from "./create-shared-worker-persister";
