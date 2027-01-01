# @sjpnz/query-shared-worker-persister

Quickly improve performance in your web application by sharing a query cache across multiple tabs and windows.

## Introduction

This package allows [Tanstack Query](https://tanstack.com/query/latest) state to be persisted using a [`SharedWorker`](https://developer.mozilla.org/en-US/docs/Web/API/SharedWorker). When a new tab or window is opened, its query cache can be populated with queries from another window.

### Features

- Share a query cache between tabs and windows
- Reduce redundant network calls
- Simple configuration and setup
- Easy performance wins

A common use case is for access tokens. There is rarely a need for fetching a separate token for each new window. A shared query cache via `SharedWorker` will greatly improve application startup as a result.

### Demo

A simple demo app has been published that demonstrates desired caching behaviour here: <https://sjp.github.io/query-shared-worker-demo>

The source for the react application is available on [GitHub](https://github.com/sjp/query-shared-worker-demo)

## Contents

- [Getting started](#getting-started) — install, wire it up, and watch two tabs share a cache
  - [1. Install the packages](#1-install-the-packages)
  - [2. Create the query client and the persister](#2-create-the-query-client-and-the-persister)
  - [3. Keep open tabs in step](#3-keep-open-tabs-in-step)
  - [4. Render the app behind the provider](#4-render-the-app-behind-the-provider)
  - [5. See it working](#5-see-it-working)
  - [Where to go from here](#where-to-go-from-here)
- [Security considerations](#security-considerations)
- [Guides](#guides)
- [API](#api)
  - [Entry points](#entry-points)
  - [`createSharedWorkerPersister(options?)`](#createsharedworkerpersisteroptions)
  - [`experimental_createSharedWorkerQueryPersister(options?)`](#experimental_createsharedworkerquerypersisteroptions)
  - [`createSharedWorkerStorage(options?)`](#createsharedworkerstorageoptions)
  - [`isSharedWorkerSupported()`](#issharedworkersupported)
  - [Types](#types)

## Getting started

This walkthrough goes from a React application already using TanStack Query to two tabs sharing one query cache. Each step builds on the one before it, and the code is React; only [step 4](#4-render-the-app-behind-the-provider) differs elsewhere, and [Other frameworks](docs/other-frameworks.md) covers what to do instead.

### 1. Install the packages

`react` and `@tanstack/react-query` are assumed to be installed already. Install this package alongside TanStack Query's persistence packages for React:

```shell
npm install @sjpnz/query-shared-worker-persister @tanstack/react-query-persist-client @tanstack/query-async-storage-persister
```

`@tanstack/query-persist-client-core` 5.92.0 or newer and `@tanstack/query-async-storage-persister` 5.90.23 or newer are required (`@tanstack/react-query-persist-client` 5.90.23 is the first to bring in that `query-persist-client-core`). 5.92.0 is the first release whose per-query persister has everything this package's documentation relies on, `restoreQueries` and `removeQueries` included.

`@tanstack/query-async-storage-persister` and `@tanstack/query-persist-client-core` are peer dependencies: this package's public types are expressed in terms of them, so your project supplies the single copy that has to match your TanStack Query version. `@tanstack/react-query-persist-client` already brings in `@tanstack/query-persist-client-core`, and npm installs missing required peers automatically, so the command above is usually all that is needed. On pnpm or Yarn Classic, which leave peers to you, add `@tanstack/query-persist-client-core` to it.

`@tanstack/query-async-storage-persister` is an optional peer, because only `createSharedWorkerPersister` uses it, and npm doesn't install optional peers for you: keep it in the install command above whenever you import from the package root or from `/persister`. An app that uses only [per-query persistence](docs/per-query-persistence.md) or the storage on its own can leave it out by importing from the `/query-persister` or `/storage` subpath instead (see [Entry points](#entry-points)).

### 2. Create the query client and the persister

Both belong in a module the rest of the app imports, so there is one of each:

```typescript
// query-client.ts
import { QueryClient } from "@tanstack/react-query";
import { createSharedWorkerPersister } from "@sjpnz/query-shared-worker-persister";

// A name of your own, so this app's cache doesn't collide with another on the same origin.
const APP_NAME = "MY_AWESOME_APP";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5, // 5 minutes
      gcTime: 1000 * 60 * 60 * 24, // 24 hours, the default `maxAge`
    },
  },
});

export const persister = createSharedWorkerPersister({ key: APP_NAME });
```

Three things there are worth pausing on.

`staleTime` decides whether any of this pays off. It defaults to `0`, which makes every query stale the moment it mounts: the restored cache is replaced by a network response before anyone sees it, and nothing is served from the shared cache at all. Set it to however long your data can be allowed to go without a refetch — five minutes is a reasonable place to start. TanStack's [important defaults](https://tanstack.com/query/latest/docs/framework/react/guides/important-defaults) and [React Query as a state manager](https://tkdodo.eu/blog/react-query-as-a-state-manager) both go further into this.

`gcTime` is how long a query nothing is using stays in a tab's cache. At its default of 5 minutes, a tab left idle drops queries from the shared entry as well as from its own memory, so keep it at least as long as the `maxAge` you persist with, which is 24 hours unless you change it; see [When a query is garbage collected](docs/how-sharing-works.md#when-a-query-is-garbage-collected).

`key` names the entry the whole dehydrated cache is written to. Applications that serve the same worker asset share one store, so a `key` of your own keeps this app out of another's data. To have a store of your own rather than an entry in a shared one, pass `namespace: APP_NAME` as well — it gives this application a worker to itself; see [Which tabs share a worker](docs/how-sharing-works.md#which-tabs-share-a-worker).

### 3. Keep open tabs in step

The persister writes one serialised cache under its `key` and reads it back only once, at startup. That is enough for a new tab to start warm, but not enough to stop two open tabs from overwriting each other's saves. [`broadcastQueryClient`](https://tanstack.com/query/latest/docs/framework/react/plugins/broadcastQueryClient) mirrors cache updates between tabs over a `BroadcastChannel`, so their in-memory caches stay in step and they write near-identical values instead of clobbering each other. Treat it as part of the setup rather than optional polish, and read [How sharing works](docs/how-sharing-works.md) before deciding to go without it.

It is a separate, optional install:

```shell
npm install @tanstack/query-broadcast-client-experimental
```

The plugin is framework-agnostic and, in TanStack's own terms, experimental — its API may change in a minor release. Point it at the same name and `query-client.ts` is finished:

```typescript
// query-client.ts
import { QueryClient } from "@tanstack/react-query";
import { broadcastQueryClient } from "@tanstack/query-broadcast-client-experimental";
import { createSharedWorkerPersister } from "@sjpnz/query-shared-worker-persister";

const APP_NAME = "MY_AWESOME_APP";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5, // 5 minutes
      gcTime: 1000 * 60 * 60 * 24, // 24 hours, the default `maxAge`
    },
  },
});

export const persister = createSharedWorkerPersister({ key: APP_NAME });

broadcastQueryClient({ queryClient, broadcastChannel: APP_NAME });
```

### 4. Render the app behind the provider

[`PersistQueryClientProvider`](https://tanstack.com/query/latest/docs/framework/react/plugins/persistQueryClient#persistqueryclientprovider) takes the persister through `persistOptions` and holds off rendering its children until the cache has been restored, so the first render already sees what another tab left behind:

```tsx
// App.tsx
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { persister, queryClient } from "./query-client";

const APP_VERSION = "MY_AWESOME_APP_v1.2.3";

const persistOptions = { persister, buster: APP_VERSION };

export default function App() {
  return (
    <PersistQueryClientProvider client={queryClient} persistOptions={persistOptions}>
      <h1>Hello, world!</h1>
      {/* Your app components */}
    </PersistQueryClientProvider>
  );
}
```

`buster` is your application's version, and a cache stamped with a different one is thrown away rather than restored into a build that may no longer understand its shape — which is what you want when a tab on an older version is still open beside a newly deployed one. Change it with the deployments that change what you cache, and leave it alone for the ones that don't: a mismatch clears the shared entry for every connected tab, not only the one that noticed it. [How sharing works](docs/how-sharing-works.md) has the details.

### 5. See it working

Start the app, open it in one tab, then open a second. The second tab should render its data without going to the network for it, because the first tab's cache reached it through the worker before its first render. TanStack's devtools, or the network panel filtered to a request you expect not to see, both show this happening.

If the second tab fetches anyway, these are the usual reasons, in the order worth checking:

- **`persister.mode` is `"noop"`.** No worker was built, and nothing is being persisted or shared. Usually the browser has no `SharedWorker` — see [Browser support](docs/browser-support.md).
- **The console reports that the worker failed to load.** The worker asset didn't reach your build's output, so its URL 404s. [Bundler requirements](docs/bundlers.md) covers which bundlers emit it and what to do when yours doesn't.
- **The same report, but the worker is in the build output.** A `Content-Security-Policy` may be blocking it, and the console says so if it is. The policy needs `worker-src 'self'`, or a directive it falls back to that allows the script; see [Content Security Policy](docs/bundlers.md#content-security-policy).
- **Nothing is reported and `mode` is `"shared-worker"`.** The cache is being shared and the queries are refetching on top of it, which is what a `staleTime` of `0` does. Check that the client from step 2 is the one the app is rendering with.
- **It only happens once a tab has been idle for a few minutes.** A `gcTime` shorter than `maxAge` lets that tab [drop queries from the shared entry](docs/how-sharing-works.md#when-a-query-is-garbage-collected). Check the client for this too.

Try a production build as well as the dev server. Dependencies are resolved differently in each, so the worker asset can be emitted correctly by one and not the other. On Vite 7 or older the dev server needs one setting to find it; see [Vite's dev server](docs/bundlers.md#vites-dev-server).

### Where to go from here

- [Per-query persistence](docs/per-query-persistence.md) stores an entry per query rather than one for the whole cache, which suits a shared store better than the default does.
- [Security considerations](#security-considerations) is worth reading before the cache holds an access token.
- [How sharing works](docs/how-sharing-works.md) sets out what the shared store does and doesn't synchronise.
- [Diagnostics](docs/diagnostics.md) sends this package's warnings somewhere other than the console.

## Security considerations

The shared store is readable by any script on the origin. Nothing about the worker restricts an entry to the application that wrote it: same-origin code can open the same worker with `new SharedWorker(sameUrl, { name: "TANSTACK_QUERY_SHARED_CACHE_WORKER:MY_APP" })` (the name a later wire protocol version uses carries it too, as in `TANSTACK_QUERY_SHARED_CACHE_WORKER@v2:MY_APP`) and read every key in it, `namespace` or not. `namespace` is a collision guard, not an access boundary — the protection you get is `localStorage`'s, a store scoped to an origin rather than a private one.

Treat it accordingly: don't persist anything you would not put in `localStorage`. Access tokens are the headline use case for this package and are a reasonable fit wherever you would already accept them in `localStorage`, but that is a decision worth making deliberately rather than inheriting from the example. To keep particular queries out of the shared store, exclude them with TanStack's `shouldDehydrateQuery`, or strip them in the persister's `serialize` hook.

The store also outlives the tab that logs out, and other open tabs can write to it afterwards. [Logging out](docs/logout.md) has the code that clears it, for both persisters, and keeps one user's queries from reaching the next.

## Guides

Nothing here is needed to get started. Each guide in [`docs/`](docs) stands on its own; read the one that matches what you are doing.

- [Other frameworks](docs/other-frameworks.md): wiring the persister up without React's provider.
- [Per-query persistence](docs/per-query-persistence.md): an entry per query rather than one for the whole cache, [removing stale entries](docs/per-query-persistence.md#removing-stale-entries), and [what the wrapper does with `prefix`](docs/per-query-persistence.md#what-the-wrapper-does-with-prefix).
- [Logging out](docs/logout.md): removing a user's queries from the worker and from every open tab.
- [Bundler requirements](docs/bundlers.md): which bundlers emit the worker, [Vite's dev server](docs/bundlers.md#vites-dev-server), [Parcel's setting](docs/bundlers.md#parcel), [what a Content Security Policy has to allow](docs/bundlers.md#content-security-policy), and [hosting the worker yourself](docs/bundlers.md#hosting-the-worker-yourself).
- [Browser support](docs/browser-support.md): the no-op fallback, a worker that fails or goes away, and [server-side rendering](docs/browser-support.md#server-side-rendering).
- [Disposal](docs/disposal.md): releasing a persister's connection with `dispose()`, `using` or an `AbortSignal`.
- [Request timeout](docs/request-timeout.md): how long a read or write waits for the worker.
- [Diagnostics](docs/diagnostics.md): where warnings go, the error codes, and `mode`.
- [Supplying your own port](docs/custom-port.md): driving the storage over a port you supply, and the wire protocol it speaks.
- [How sharing works](docs/how-sharing-works.md): what the shared store does and doesn't synchronise, [which tabs share a worker](docs/how-sharing-works.md#which-tabs-share-a-worker), and [what happens when a read fails](docs/how-sharing-works.md#when-a-read-fails).

## API

Three factories: `createSharedWorkerPersister` for the usual whole-cache setup, `experimental_createSharedWorkerQueryPersister` for [per-query persistence](docs/per-query-persistence.md), and `createSharedWorkerStorage` for the storage on its own — the building block underneath both.

This section is a summary. Every option and member is documented in the package's type declarations, so your editor shows the full description, default and constraints as you type; the TanStack options the persisters pass through are documented by TanStack.

### Entry points

Everything is exported from the package root. Each factory also has a subpath of its own, which resolves only the TanStack packages that factory uses:

| Import path                                            | Exports                                                                                                                                                | Peers it needs                                                                                         |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `@sjpnz/query-shared-worker-persister`                 | everything below                                                                                                                                       | `@tanstack/query-persist-client-core` and `@tanstack/query-async-storage-persister`                    |
| `@sjpnz/query-shared-worker-persister/persister`       | `createSharedWorkerPersister` and its types                                                                                                            | `@tanstack/query-persist-client-core` and `@tanstack/query-async-storage-persister`                    |
| `@sjpnz/query-shared-worker-persister/query-persister` | `experimental_createSharedWorkerQueryPersister` and its types                                                                                          | `@tanstack/query-persist-client-core`                                                                  |
| `@sjpnz/query-shared-worker-persister/storage`         | `createSharedWorkerStorage`, `isSharedWorkerSupported`, `SharedWorkerStorageError`, `PROTOCOL_VERSION` and the [types](#types) not tied to a persister | `@tanstack/query-persist-client-core`, for its types only: nothing from TanStack is loaded at run time |

The subpaths export the same functions, classes and types as the root, so the two can be mixed in one app. The worker the storage starts is the same whichever path it is imported from.

### `createSharedWorkerPersister(options?)`

Builds a SharedWorker-backed storage and wraps it in TanStack's [`createAsyncStoragePersister`](https://tanstack.com/query/latest/docs/framework/react/plugins/createAsyncStoragePersister). Returns a `SharedWorkerPersister`: a TanStack `Persister` to pass as `persistOptions.persister`, with `dispose()`, `[Symbol.dispose]()` and `mode` added ([Disposal](docs/disposal.md), [Diagnostics](docs/diagnostics.md)). A save that fails is reported, whether or not `retry` is set, and so is a removal: `removeClient()` resolves either way (see [When a removal fails](docs/how-sharing-works.md#when-a-removal-fails)).

It takes every `createAsyncStoragePersister` option except `storage` (`key`, `throttleTime`, `serialize`, `deserialize`, `retry`), and the connection options it passes to the storage it builds: `namespace`, `timeoutMs`, `workerUrl`, `signal`, `port` and `onError`, which mean what they do on [`createSharedWorkerStorage`](#createsharedworkerstorageoptions).

### `experimental_createSharedWorkerQueryPersister(options?)`

Builds a SharedWorker-backed storage and wraps it in TanStack's [`experimental_createQueryPersister`](https://tanstack.com/query/latest/docs/framework/react/plugins/createPersister), which stores one key per query hash rather than the whole cache under one; see [Per-query persistence](docs/per-query-persistence.md). Returns a `SharedWorkerQueryPersister`: everything that function returns — `persisterFn`, `persistQuery`, `restoreQueries`, `persisterGc`, `removeQueries` and the rest — with `storage`, `dispose()`, `[Symbol.dispose]()` and `mode` added. A write that fails is reported rather than rejecting; see [When a write fails](docs/per-query-persistence.md#when-a-write-fails).

It takes every `experimental_createQueryPersister` option except `storage` (`prefix`, `maxAge`, `buster`, `serialize`, `deserialize`, `filters`, `refetchOnRestore`), and the same connection options as `createSharedWorkerPersister`. Apps sharing a worker need prefixes that don't overlap, which `app` and `app-admin` do; see [Choosing a `prefix`](docs/per-query-persistence.md#choosing-a-prefix). The storage's `entriesPrefix` is derived from `prefix` and can't be passed; see [What the wrapper does with `prefix`](docs/per-query-persistence.md#what-the-wrapper-does-with-prefix).

### `createSharedWorkerStorage(options?)`

Returns a `SharedWorkerStorage`: an `AsyncStorage` the shared worker backs, usable anywhere TanStack takes a storage. Beyond `getItem`, `setItem` and `removeItem`, it has `entries()`, which `experimental_createQueryPersister` needs, and the same `dispose()`, `[Symbol.dispose]()` and `mode` as the persisters. Reads never reject: one that fails resolves empty ([why](docs/how-sharing-works.md#when-a-read-fails)), while writes reject with a `SharedWorkerStorageError`.

| Option          | In short                                                                                                                                  |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `namespace`     | Give this app a worker, and so a store, of its own; see [Which tabs share a worker](docs/how-sharing-works.md#which-tabs-share-a-worker). |
| `timeoutMs`     | How long a request waits for the worker; see [Request timeout](docs/request-timeout.md).                                                  |
| `workerUrl`     | Load the worker from a same-origin copy you host; see [Hosting the worker yourself](docs/bundlers.md#hosting-the-worker-yourself).        |
| `entriesPrefix` | Have `entries()` return only the keys starting with this; see [Per-query persistence](docs/per-query-persistence.md).                     |
| `signal`        | Dispose the storage when the signal aborts; see [Disposal](docs/disposal.md).                                                             |
| `port`          | Talk to a port you supply instead of a worker; see [Supplying your own port](docs/custom-port.md).                                        |
| `onError`       | Take the warnings and errors instead of the console; see [Diagnostics](docs/diagnostics.md).                                              |

### `isSharedWorkerSupported()`

`true` when the `SharedWorker` constructor exists. A presence check only: it can't tell you the constructor will succeed, which is why construction failures fall back to no-op storage rather than throwing. See [Browser support](docs/browser-support.md).

### Types

| Type                                      | What it is                                                                                                                                                                    |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CreateSharedWorkerPersisterOptions`      | `createSharedWorkerPersister`'s options.                                                                                                                                      |
| `CreateSharedWorkerQueryPersisterOptions` | `experimental_createSharedWorkerQueryPersister`'s options.                                                                                                                    |
| `CreateSharedWorkerStorageOptions`        | `createSharedWorkerStorage`'s options.                                                                                                                                        |
| `SharedWorkerConnectionOptions`           | The storage options both persister factories accept and pass through.                                                                                                         |
| `SharedWorkerPersister`                   | The persister returned by [`createSharedWorkerPersister`](#createsharedworkerpersisteroptions); a TanStack `Persister` carrying `dispose()`, `[Symbol.dispose]()` and `mode`. |
| `SharedWorkerQueryPersister`              | What `experimental_createSharedWorkerQueryPersister` returns.                                                                                                                 |
| `SharedWorkerStorage`                     | The storage returned by `createSharedWorkerStorage`.                                                                                                                          |
| `SharedWorkerStorageError`                | The error every failure is raised and reported as; a class, so `instanceof` works.                                                                                            |
| `SharedWorkerStorageErrorCode`            | The `code` it carries; see [Diagnostics](docs/diagnostics.md).                                                                                                                |
| `PortAdapter`                             | The port shape `port` accepts: the slice of `MessagePort` this package uses.                                                                                                  |
| `StorageRequest`, `StorageResponse`       | The messages exchanged over the port, for anyone implementing a `port` or inspecting worker traffic.                                                                          |
| `StorageResult`, `StorageEntries`         | The payload shapes those messages carry.                                                                                                                                      |
| `PROTOCOL_VERSION`                        | A number, not a type: the wire protocol version a port answering on its own stamps its replies with.                                                                          |
