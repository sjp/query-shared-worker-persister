// query-client.ts
import { QueryClient } from "@tanstack/react-query";
import { experimental_createSharedWorkerQueryPersister } from "@sjpnz/query-shared-worker-persister/query-persister";
import { cacheName, onLogout, signal } from "./session";

export const queryPersister = experimental_createSharedWorkerQueryPersister({
  prefix: cacheName,
  signal,
});

export const queryClient = new QueryClient({
  defaultOptions: { queries: { persister: queryPersister.persisterFn } },
});

// Needs a connection of its own, because the persister's is closed by now.
onLogout(() =>
  experimental_createSharedWorkerQueryPersister({ prefix: cacheName }).removeQueries(),
);
