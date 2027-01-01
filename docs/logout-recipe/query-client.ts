// query-client.ts
import { QueryClient } from "@tanstack/react-query";
import { broadcastQueryClient } from "@tanstack/query-broadcast-client-experimental";
import { createSharedWorkerPersister } from "@sjpnz/query-shared-worker-persister";
import { cacheName, onLogout, signal } from "./session";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5, // 5 minutes
      gcTime: 1000 * 60 * 60 * 24, // 24 hours, the default `maxAge`
    },
  },
});

export const persister = createSharedWorkerPersister({ key: cacheName, signal });

broadcastQueryClient({ queryClient, broadcastChannel: cacheName });

// Needs a connection of its own, because the persister's is closed by now.
onLogout(() => createSharedWorkerPersister({ key: cacheName }).removeClient());
