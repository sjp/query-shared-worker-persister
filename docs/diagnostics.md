# Diagnostics

Warnings and errors go to the console by default. Pass `onError` to take them instead — to a structured logger, an error reporter, or a `() => {}` if you want them gone. Nothing is written to the console once you do.

```typescript
const persister = createSharedWorkerPersister({
  onError: (error) => {
    if (error.code === "unsupported") analytics.track("cache_not_shared");
    else logger.warn(error.message, { code: error.code, cause: error.cause });
  },
});
```

Every failure this package raises is a `SharedWorkerStorageError` with a `code`, so you can branch on the cause rather than match on the message:

| `code`        | What happened                                                                                                                                                                                      | Reported                                                       |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `unsupported` | No `SharedWorker`, or the constructor refused — a `workerUrl` it won't take included, and in Chromium a worker the build put on another origin; the storage is the no-op one and persists nothing. | In a browser                                                   |
| `transport`   | The worker failed after construction, its script not loading included, or its connection closed because the worker went away — both terminal — or it sent a message that couldn't be deserialized. | Yes                                                            |
| `timeout`     | The worker didn't answer within `timeoutMs`.                                                                                                                                                       | If it stopped a read, or a persister's write                   |
| `protocol`    | The worker answered with an error, or with a result that doesn't fit the request — or in a wire-protocol version this build doesn't speak, which is terminal.                                      | If it stopped a read, or a persister's write; once if terminal |
| `disposed`    | The call came after `dispose()`, or after the signal aborted.                                                                                                                                      | Once                                                           |

A worker script that can't be loaded is the likeliest setup mistake. [When the worker doesn't load](bundlers.md#when-the-worker-doesnt-load) lists the causes, how they are reported in each browser, and how to find the URL that was tried.

The same errors reach you as the rejection of a storage's failed write. Reads never reject ([why](how-sharing-works.md#when-a-read-fails)), which is exactly why a failed read is reported: the error that stopped it is the report's `cause`, and the report carries that error's `code`. A write you make on a storage is not reported, since its rejection already carries the error. The writes a persister makes for you are, in the same form as a read's report: nothing else would tell you that `createSharedWorkerPersister` failed to save or remove the cache, since its `persistClient` and [`removeClient`](how-sharing-works.md#when-a-removal-fails) resolve either way, and the per-query persister's own writes [resolve even when they fail](per-query-persistence.md#when-a-write-fails).

A terminal failure (the worker failing or going away, or answering in a protocol version this build doesn't speak) is reported once, no matter how many calls follow it. Use after disposal is reported once too, across reads and a persister's writes together: the first report says that a released storage is still in use, and later ones add nothing to it. A message that couldn't be deserialized is reported and nothing more: the port stays open, every request in flight settles on its own response, and only the request whose answer was lost falls to its timeout.

With `createSharedWorkerPersister`, a `retry` hook is called as well as `onError`, not instead of it. `retry` receives the original error, so it can read `code` too, while the report carries that error as its `cause`. Every attempt is a write of its own, so a save that fails three times before `retry` gives up is three reports, unless the failure is terminal or the storage was disposed, which are still reported once. In those two cases every further attempt fails at once, so have `retry` stop after a set `errorCount` rather than always returning a client.

The one report that is conditional on the environment is `unsupported`: it is raised in a browser, and skipped where there is no `document` at all, so a server render neither logs nor calls your handler ([server-side rendering](browser-support.md#server-side-rendering)).

`onError` is diagnostic only: it never changes how a call settles, and that holds even when your handler throws. A throw from it is caught and written to the console together with the error it was given, and the read, write or worker failure that reported carries on exactly as it would have — a reporter that is itself broken can't turn a read into a rejection or leave a failed worker half-shut-down.

To check synchronously whether persistence is live at all, read `mode`. Both persisters carry it:

```typescript
const persister = createSharedWorkerPersister();
if (persister.mode === "noop") {
  // SharedWorker is missing or refused: nothing will be persisted or shared.
}
```

`createSharedWorkerStorage` returns a storage with the same `mode`. It is fixed when the persister or storage is built, so it is safe to read once; a worker that fails later stays `"shared-worker"` and reports through `onError` instead.
