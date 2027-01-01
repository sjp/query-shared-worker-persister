# Per-query persistence

By default the persister serialises the whole dehydrated cache under a single key, so the last tab to write wins and everything another tab had cached is replaced (see [How sharing works](how-sharing-works.md)). TanStack's experimental per-query persister avoids that by storing one key per query hash, which suits a shared store much better: two tabs caching different queries add to the same store instead of overwriting each other.

Set it up with `experimental_createSharedWorkerQueryPersister`, in place of `createSharedWorkerPersister`. Importing it from the `/query-persister` subpath, as below, means `@tanstack/query-async-storage-persister` doesn't have to be installed at all; the root import works too, but needs that package to resolve.

```typescript
// query-client.ts
import { QueryClient } from "@tanstack/react-query";
import { experimental_createSharedWorkerQueryPersister } from "@sjpnz/query-shared-worker-persister/query-persister";

export const queryPersister = experimental_createSharedWorkerQueryPersister({
  // Every key this persister writes starts with `prefix` and a `-`. Apps sharing
  // a worker need prefixes that don't overlap; see "Choosing a prefix" below.
  prefix: "MY_AWESOME_APP",
  maxAge: 1000 * 60 * 60, // discard anything older on restore
});

export const queryClient = new QueryClient({
  defaultOptions: { queries: { persister: queryPersister.persisterFn } },
});
```

`persisterFn` only restores a query when that query is actually used, so it fills the cache lazily. To have the shared cache present from the first render — the point of sharing it across tabs — restore everything up front and await it before rendering:

```typescript
await queryPersister.restoreQueries(queryClient);
```

`gcTime` can stay at its default here. A tab that garbage collects a query leaves the stored entry in place, where the whole-cache persister would [drop it for every tab](how-sharing-works.md#when-a-query-is-garbage-collected).

Use this _instead of_ `PersistQueryClientProvider` and `createSharedWorkerPersister`, not alongside them; running both persists the same data twice under different keys. Note that the API it wraps is marked experimental by TanStack and its shape may change in a minor release, which is why this one carries the same prefix on its name.

## Choosing a `prefix`

Apps that [share a worker](how-sharing-works.md#which-tabs-share-a-worker) share its store, and a persister takes every key starting with its `prefix` and a `-` to be its own. So each app needs a different `prefix`, and none may start with another's followed by a `-`. `app` and `app-admin` break that rule: `app` looks for keys starting with `app-`, which `app-admin-…` does too. The `app` persister would then restore `app-admin`'s queries, delete them when its `maxAge` or `buster` rules them out, and delete them all on `removeQueries()`. `app-store` and `app-admin` don't overlap, and nor do `app` and `app_admin`.

The package can't warn about an overlap, because it can't see the prefixes other apps chose. Where you don't control them all, give each app its own `namespace` instead: it gets a worker and a store to itself, so its `prefix` can't overlap with another app's.

## Removing stale entries

Nothing in the worker limits how much it holds, so with a key per query hash the store grows with every distinct query an app persists: each search term, page number or id is a key of its own. `maxAge` doesn't remove those keys by itself. An expired entry is deleted only when something reads it — `persisterFn` when that query is next used, or `restoreQueries`, which drops the expired entries it passes over. `restoreQueries` runs once, at startup, and the worker outlives any one tab: as long as one tab on the origin stays open, the keys written after it started stay in memory, used or not.

`persisterGc` reads every entry under the persister's `prefix` and deletes the ones that are older than `maxAge`, carry a different `buster`, or no longer deserialise. Call it on an interval for as long as the app runs:

```typescript
const PERSISTER_GC_INTERVAL = 1000 * 60 * 10; // 10 minutes

setInterval(() => {
  void queryPersister.persisterGc();
}, PERSISTER_GC_INTERVAL);
```

It only removes keys under this persister's `prefix`, so every app sharing a worker needs to collect its own. Each pass transfers this app's entries across the port and deserialises them, so pick an interval comparable to `maxAge` rather than seconds; running it in every open tab is harmless, since deleting a key that another tab already removed does nothing.

To remove a user's entries when they log out, see [Logging out](logout.md): `queryClient.clear()` leaves them in place.

## When a write fails

A query never fails because its cache entry couldn't be written. When the worker can't store or remove an entry — a timeout, a worker that went away, a persister that was disposed — the persister reports the failure and carries on: a query whose stored entry is expired or unreadable still runs its `queryFn` when that entry can't be removed, and a fetch whose result can't be saved raises no unhandled rejection.

So `persistQuery`, `persisterGc`, `removeQueries` and the persister's other functions resolve whether or not the worker took the write, and [`onError`](diagnostics.md) is the signal that it didn't. Where you need the answer from the call itself, write through the persister's `storage`, whose `setItem` and `removeItem` still reject:

```typescript
await queryPersister.storage.removeItem(key); // rejects if the worker didn't confirm it
```

## What the wrapper does with `prefix`

The per-query persister reads the entire store — on `restoreQueries`, on every garbage-collection pass and on `removeQueries` — and then keeps only the keys under its own `prefix`, which it joins to each query hash with a `-`. One worker's store holds every tab's entries, and every entry of any other app sharing that worker, so reading all of it copies the lot across the port to throw most of it away. So the wrapper builds its storage with `entriesPrefix` set to `prefix` followed by that `-` — `"MY_AWESOME_APP-"` above, `"tanstack-query-"` when you leave `prefix` alone — and the worker sends back only the matching pairs. This narrows what is transferred, not what is reachable: `getItem` and `setItem` on the storage still address the whole store, and any same-origin script can read all of it regardless (see [Security considerations](../README.md#security-considerations)).

The two halves can still be assembled by hand, with `createSharedWorkerStorage` and TanStack's `experimental_createQueryPersister`, when you want a filter that isn't the persister's prefix — or none at all. Then the derivation above is yours to keep in step: `entriesPrefix` has to be the persister's `prefix` plus a `-`, and a mismatch is silent, because a listing that matches nothing is a valid answer and leaves `restoreQueries` restoring nothing. Failed writes are yours to handle as well: the storage's `setItem` and `removeItem` reject, and TanStack's persister lets that rejection fail a query or go unhandled.

```typescript
import { experimental_createQueryPersister } from "@tanstack/query-persist-client-core";
import { createSharedWorkerStorage } from "@sjpnz/query-shared-worker-persister/storage";

const storage = createSharedWorkerStorage({ entriesPrefix: "MY_AWESOME_APP-" });
const queryPersister = experimental_createQueryPersister({ storage, prefix: "MY_AWESOME_APP" });
```
