# How sharing works

The worker holds one in-memory store, shared by every tab connected to it. What that store does and does not synchronise is worth knowing before you rely on it:

- **One value per key, written by whichever tab saved last.** `createSharedWorkerPersister` serialises the entire dehydrated `QueryClient` into a single string under its `key`, and each save replaces the previous value outright. A tab holding only queries A and B overwrites an entry that also held C.
- **An idle tab can shrink the entry too.** A query that a tab garbage collects is missing from its next save, and so from the shared entry — see [When a query is garbage collected](#when-a-query-is-garbage-collected).
- **Restoring is a one-shot read at startup.** A tab reads the shared value once, while persistence is being set up, and never again. Anything another tab writes afterwards does not reach it, so the benefit is that a new tab starts warm rather than that open tabs stay in sync. Live sync is what `broadcastQueryClient` adds: with the in-memory caches kept in step, tabs write near-identical values instead of clobbering each other.
- **A restore that doesn't produce a usable cache clears the entry for everyone.** `persistQueryClient` calls `removeClient()` when the `buster` doesn't match or when `maxAge` has elapsed. Because the store is shared, one tab making that call empties the entry every other tab is using. A read that merely _fails_ is deliberately kept out of that group — see [When a read fails](#when-a-read-fails).
- **Access tokens are no exception.** Sharing a token across tabs is the headline use case, and it is subject to the same overwrites and clears as any other query: a tab whose own cache no longer holds the token will persist a value without it.

Whether a deployment carries the cache across depends on the worker asset's URL, because that URL is part of the worker's identity (see [Which tabs share a worker](#which-tabs-share-a-worker)). If a deployment changes it — a content hash, typically — tabs opened afterwards connect to a fresh worker and start with an empty store, while already-open tabs keep talking to the old one; the two versions then don't share anything. If the URL is unchanged, old and new tabs are on the same worker during a rolling deployment: keep `buster` stable across versions whose cached shapes are compatible, so an older tab doesn't wipe an entry the newer ones just filled — or accept the wipe and let the next writer refill it.

[Per-query persistence](per-query-persistence.md) avoids the whole-cache overwrite entirely: each query gets its own key, so tabs caching different queries add to the shared store instead of replacing each other's work, and an expired or unreadable entry drops only that query.

## Which tabs share a worker

A `SharedWorker` is identified by its script URL _and_ its name, and the script URL here is the worker asset your bundler copies into your output. Two applications built separately on one origin normally serve that asset from different (usually content-hashed) URLs, so they already get separate workers and separate stores without doing anything. Sharing happens when applications serve the _same_ worker file — a shell and micro-frontends built together, for instance — and that is what [`namespace`](../README.md#createsharedworkerstorageoptions) exists for: it changes the worker's name so those applications get a worker each. It has to be a non-empty string: `""` is the default worker's own name, so it would quietly share the store the option was passed to stay out of, and it throws a `TypeError` instead.

Which code that worker runs follows from the same rule. A `SharedWorker` is created once per `(script URL, name)` and lives until the last tab connected to it closes, so the script it runs is the one fetched when the _first_ tab connected. A tab opened later — on a newer deployment, carrying a newer version of this package — attaches to the worker that is already running and talks to the code it started with. It gets the newer code only once every tab holding the old worker has closed, or once the worker's URL changes: a content-hashed asset URL changes on every build, which is why this rarely shows up, while a `workerUrl` held stable across deployments — what you do to keep the cache alive across one — is exactly the case where it does.

Builds that speak different wire protocols don't meet in the first place: the protocol version is part of the worker's name, so a tab whose build speaks a newer protocol starts a worker of its own rather than joining one it couldn't talk to, even at the same `workerUrl`. Each version's worker has a store of its own, so the first tab on the newer build starts with an empty cache, and tabs on either side of the change don't see each other's entries. Protocol version 1 uses the bare name — `TANSTACK_QUERY_SHARED_CACHE_WORKER`, or that followed by `:` and the `namespace` — and so does every release made before the version was part of the name, so those releases and this one go on sharing a worker.

The two sides also say which wire protocol they speak in every message, so a worker started some other way (a `port` you supply, or another script answering under the same name) can't be mistaken for something else either. If a tab's build speaks a version the running worker doesn't, the first answer it gets fails with a `protocol` error naming both versions instead of being misread. That can't change while the worker runs, so it is terminal for the storage, like a worker that went away: the port is closed, requests still in flight settle at once — the storage's writes rejecting, reads resolving empty — and every later request fails straight away with the same error, without being sent. It is reported once, and that tab runs on the network. The version changes only for a change that would make one side misread the other, so a worker and a tab from different releases normally talk to each other quite happily.

## When a query is garbage collected

TanStack Query removes a query from a tab's cache once nothing has used it for `gcTime`, 5 minutes by default. That includes queries the tab restored and never used. Each removal triggers a save, and the save replaces the shared entry with what the tab has left: a tab sitting on a page that uses few queries strips the rest, an access token included, and one using none empties it. `broadcastQueryClient` doesn't prevent this, because it doesn't keep an unused query alive in the tab receiving updates. Tabs already open keep their own copies, but a new tab starts without those queries until another tab saves them again.

So set `gcTime` to at least the `maxAge` you persist with (24 hours by default), and raise the two together; past about 24 days, the longest a browser timer can run, use `Infinity`. Put it in the client's `defaultOptions`, as [Getting started](../README.md#2-create-the-query-client-and-the-persister) does: a `gcTime` passed to `useQuery` doesn't reach a restored query until something uses it. The cost is that each tab holds unused queries in memory for that long.

[Per-query persistence](per-query-persistence.md) isn't affected: collecting a query leaves its stored entry alone, and the query is restored from there when it is next used.

## When a read fails

Reads never reject. A `getItem` or `entries` the worker can't answer — a timeout, a worker that never started, a worker that went away, an unreadable reply — resolves as though the store were empty, and reports a warning saying why.

That is deliberate, and it is about the store being shared. `persistQueryClient` treats a restore that throws as a corrupt cache, and responds by calling `removeClient()`; here that deletes the entry inside the worker, which is the entry every other tab is living off. So a tab that was only slow to read — a heavy page, a tab throttled in the background, a worker starting while the machine is busy — would not just fail to warm itself, it would erase everyone else's cache. Resolving empty keeps the damage local: that tab fetches from the network, and the shared store is left alone.

The storage's writes still reject, so a save that didn't reach the worker reaches your own error handling when you call the storage directly. `createSharedWorkerPersister` [reports a failed save](diagnostics.md) and passes its error to your `retry` hook if you set one; a failed removal is reported too, and [doesn't reject](#when-a-removal-fails). The per-query persister reports a failed write and carries on instead ([why](per-query-persistence.md#when-a-write-fails)). And a genuine invalidation still clears the entry for everyone: a `buster` mismatch or an elapsed `maxAge` never goes through a failed read.

If your application wants to know that the cache was unreachable, take the report through [`onError`](diagnostics.md); the value itself is indistinguishable from a cold cache by design.

## When a removal fails

`persister.removeClient()` on a persister from `createSharedWorkerPersister` resolves even when the worker couldn't remove the entry, and the failure is [reported](diagnostics.md) instead. `persistQueryClient` awaits that call while restoring a cache that has expired or carries another `buster`, and starts saving only once the restore has succeeded, so a rejection there would stop the tab persisting for as long as it stays open. Leaving the stale entry behind is safe: every restore checks `maxAge` and `buster` again, and the tab's next save replaces it.

The same goes for a `removeClient()` you call yourself: the promise resolving doesn't mean the entry is gone, and `onError` is the signal that it may not be. A worker that has already failed, or a persister already disposed, is reported only [once](diagnostics.md), so a removal that fails after that adds no report of its own. Where you need the answer from the call itself, remove the entry through a storage connected to the same worker, whose writes reject:

```typescript
import { createSharedWorkerStorage } from "@sjpnz/query-shared-worker-persister";

// the same `namespace` and `workerUrl` as the persister, if you set them
const storage = createSharedWorkerStorage();
try {
  // the persister's `key`; this is the default
  await storage.removeItem("REACT_QUERY_OFFLINE_CACHE"); // rejects if the worker didn't confirm it
} finally {
  storage.dispose();
}
```

Either way, only the entry as it stands is removed: a tab that is still persisting writes it again with its next save. [Logging out](logout.md) shows how to stop them all first.
