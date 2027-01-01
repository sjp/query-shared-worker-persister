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

| `code`        | What happened                                                                                                                                                     | Reported                                                                 |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `unsupported` | No `SharedWorker`, or the constructor refused — a `workerUrl` it won't take included; the storage is the no-op one and persists nothing.                          | In a browser                                                             |
| `transport`   | The worker failed after construction, or its connection closed because the worker went away — both terminal — or it sent a message that couldn't be deserialized. | Yes                                                                      |
| `timeout`     | The worker didn't answer within `timeoutMs`.                                                                                                                      | If it stopped a read, or a per-query persister's write                   |
| `protocol`    | The worker answered with an error, or with a result that doesn't fit the request — or in a wire-protocol version this build doesn't speak, which is terminal.     | If it stopped a read, or a per-query persister's write; once if terminal |
| `disposed`    | The call came after `dispose()`, or after the signal aborted.                                                                                                     | Once                                                                     |

The same errors reach you as the rejection of a storage's failed write, so a `retry` hook can read `code` too. Reads never reject ([why](how-sharing-works.md#when-a-read-fails)), which is exactly why a failed read is reported: the error that stopped it is the report's `cause`, and the report carries that error's `code`. A write that rejects is not reported separately, since its rejection already carries the error. The per-query persister's own writes resolve even when they fail ([why](per-query-persistence.md#when-a-write-fails)), so those are reported the way a read is, with the error as the report's `cause`. A terminal failure (the worker failing or going away, or answering in a protocol version this build doesn't speak) is reported once, no matter how many calls follow it. Use after disposal is reported once too, across reads and those writes together: the first report says that a released storage is still in use, and later ones add nothing to it. A message that couldn't be deserialized is reported and nothing more: the port stays open, every request in flight settles on its own response, and only the request whose answer was lost falls to its timeout.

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
