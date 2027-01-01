# Logging out

What the worker holds outlives the tab that logs out, so logging out has to remove it. Calling `removeClient()` and `queryClient.clear()` isn't enough:

- **This tab can save again.** Saves are throttled to one a second, so one may already be scheduled, and a query still in flight is saved when it finishes, even after `clear()`.
- **So can every other tab.** Each has the data in memory, and writes it back with its next save. With [`broadcastQueryClient`](../README.md#3-keep-open-tabs-in-step), it also sends what it fetches to tabs that were already cleared.

The code below stops each tab saving, then removes what was saved, then loads a new page, which drops everything in memory. It also puts the user's id in the name of everything that is shared, so that a tab which never hears about the logout can't pass its data to the next user.

## Ending the session

This module is the same for both persisters. `fetchUserId` and `endSession` are your own requests:

- `fetchUserId` has to ask the server, without an HTTP cache in between, and reject if nobody is logged in.
- `endSession` has to reject if the session may still be open, and succeed if it had already ended. `logout()` then rejects too, with everything left as it was.

```typescript
// session.ts
import { endSession, fetchUserId } from "./api"; // requests to your own server

const session = new AbortController();
const logoutChannel = new BroadcastChannel("MY_AWESOME_APP:logout");
let removeSavedQueries: () => void | PromiseLike<void> = () => {};

async function leave(): Promise<void> {
  // Closes the persister's connection, so nothing scheduled or in flight here can be saved.
  session.abort();
  await removeSavedQueries();
  location.replace("/login");
}

logoutChannel.addEventListener("message", () => void leave());

// A page restored by the Back button was frozen, and may have missed a message.
addEventListener("pageshow", (event) => {
  if (event.persisted) {
    session.abort();
    location.reload();
  }
});

// Asked only now that this tab is listening, so a tab opened during a logout can't miss it.
const userId = await fetchUserId();

export const cacheName = `MY_AWESOME_APP:${userId}`;
export const signal = session.signal;

export function onLogout(remove: () => void | PromiseLike<void>): void {
  removeSavedQueries = remove;
}

export async function logout(): Promise<void> {
  await endSession();
  logoutChannel.postMessage("logout");
  await leave();
}
```

Import it, and the module below, only once somebody is logged in, and not on the login page. The user is read once per page, so another user needs a new page; don't replace `location.replace` with your router's navigation.

## Whole-cache persistence

This replaces the `query-client.ts` from [Getting started](../README.md#2-create-the-query-client-and-the-persister). Pass `persister` to the provider as before.

```typescript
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
```

## Per-query persistence

This replaces the `query-client.ts` from [Per-query persistence](per-query-persistence.md):

```typescript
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
```

If you add `broadcastQueryClient`, pass `cacheName` as its `broadcastChannel`, as above. Use an id where no user's can be another's followed by a `-`, such as a number or a UUID; usernames like `sam` and `sam-smith` [overlap](per-query-persistence.md#choosing-a-prefix).

With either persister, pass the same `namespace` and `workerUrl`, if you set them, in both places it is created. A save attempted after the logout is [reported](diagnostics.md) once, as `disposed`.

## Why the user's id goes in the name

A tab can miss the message, so the next user is protected by not sharing a name with the last one. Put the id in `key`, or in `prefix` for per-query persistence, and in the `broadcastChannel`. A tab then never reads, replaces or receives another user's queries.

`buster` is a poor substitute. It does stop one user's cache being restored for another, but both still use the same entries: a tab that finds the other user's entry deletes it, and each tab's saves replace the other's. Keep it for your [application's version](../README.md#4-render-the-app-behind-the-provider).

## What this doesn't guarantee

- **Other tabs don't stop at once.** One that is frozen, or throttled in the background, keeps its data in memory until it runs again and handles the message. Until then the data may still be in the worker, or be written back to it, under the old user's name.
- **A removal can fail.** The tab then goes to the login page anyway, and the data stays until every tab connected to the worker has closed. The failure is reported to `onError`; see [When a removal fails](how-sharing-works.md#when-a-removal-fails) and, for per-query persistence, [When a write fails](per-query-persistence.md#when-a-write-fails).
- **The order of the last save and the removal isn't promised.** They use separate connections, and the HTML standard doesn't say which the worker handles first. Chromium, Firefox and WebKit handled the save first every time this was tested.
- **Only `logout()` tells the other tabs.** A session that expires, or is ended from another device, sends no message. Call `logout()` when your server says the session is over.
- **It isn't an access boundary.** Until it is removed, any script on the origin can read a user's data, whatever it is named; see [Security considerations](../README.md#security-considerations).

What was never saved needs no removing. To keep a token out of the worker, exclude its query with TanStack's `shouldDehydrateQuery`, or with the per-query persister's `filters`.
