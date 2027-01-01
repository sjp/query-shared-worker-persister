# Disposal

Most apps keep a single persister for the page's lifetime and never need to dispose it. If you do recreate the persister (for example in tests, micro-frontends, or hot-module reloads), release the underlying SharedWorker connection when you're done:

```typescript
const persister = createSharedWorkerPersister();

// later, to tear it down:
persister.dispose();
```

`createSharedWorkerStorage` has the same `dispose()`. Either way it settles whatever is in flight and closes the port, it is idempotent, and afterwards the storage's writes reject at once and reads resolve empty. The persisters' own writes resolve instead, [whole-cache](how-sharing-works.md#when-a-removal-fails) and [per-query](per-query-persistence.md#when-a-write-fails) alike, so queries still mounted carry on without them.

For a connection whose life is one block — a test, a script — declare it with `using` and it is disposed on the way out:

```typescript
{
  using persister = createSharedWorkerPersister();
  await persister.persistClient(client);
} // disposed here
```

`using` needs TypeScript 5.2 or later to compile, and `Symbol.dispose` to exist at runtime. On a browser too old to have it, either apply the polyfill TypeScript documents (`Symbol.dispose ??= Symbol("Symbol.dispose")`, before the storage is created) or just call `dispose()` — it is the same teardown.

Your `tsconfig` needs no extra `lib` entry for any of this. The package's declarations pull in `esnext.disposable` themselves, so they type check against a plain `lib: ["ES2022", "DOM"]` even with `skipLibCheck` off.

When the lifetime is already governed by an `AbortSignal`, pass it instead and disposal follows the abort. A signal that has already aborted is honoured before anything is built: no worker is constructed, and what comes back is a storage that is already disposed.

```typescript
const controller = new AbortController();
const persister = createSharedWorkerPersister({ signal: controller.signal });

// later, to tear it down:
controller.abort();
```
