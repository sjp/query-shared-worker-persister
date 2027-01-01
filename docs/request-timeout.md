# Request timeout

Every read and write waits up to 10 seconds for the worker to answer, after which the write rejects and the read resolves empty ([why](how-sharing-works.md#when-a-read-fails)). A save or removal that `createSharedWorkerPersister` makes is [reported](diagnostics.md) when it times out, and the per-query persister [reports its writes](per-query-persistence.md#when-a-write-fails) rather than rejecting. Pass `timeoutMs` to change that — raise it if the worker starts slowly on your pages (a heavy first paint, or a throttled background tab), lower it if you would rather give up on the cache quickly and let the network serve the first render:

```typescript
const persister = createSharedWorkerPersister({ timeoutMs: 2_000 });
```

The same option is available on `createSharedWorkerStorage` if you are wiring the storage up yourself.

The value must be greater than `0` and at most `2147483647` — about 24.8 days, the longest delay a timer can hold — or `Infinity`, which means no timeout at all: the request waits for the worker's answer however long it takes, and is otherwise only settled by a transport failure or by disposal. Anything else, including `0`, a negative number, `NaN` and any finite value past that limit, throws a `RangeError` when the persister or storage is created. Each of those would otherwise be handed to a timer that fires immediately, so every request would fail on the next tick — writes rejecting and reads resolving empty — and the cache would look permanently cold rather than misconfigured.
