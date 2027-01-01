# Browser support

This package relies on [`SharedWorker`](https://developer.mozilla.org/en-US/docs/Web/API/SharedWorker), which current desktop browsers, Firefox for Android and Safari on iOS 16 or later all provide. Chrome on Android gained it only in version 148, so older Android browsers built on Chromium and some in-app webviews still lack it; MDN's [compatibility table](https://developer.mozilla.org/en-US/docs/Web/API/SharedWorker#browser_compatibility) has the current picture.

The worker is a module worker (`{ type: "module" }`), which most browsers gained later than `SharedWorker` itself: Chrome and Edge in version 80 and Firefox in 114, while Safari 16 and Chrome on Android 148 shipped both at once. A browser with `SharedWorker` and no module-worker support — Firefox 113 or older, say — fails to start the worker rather than falling back, and is handled as a load failure below.

When `SharedWorker` is unavailable, the persister degrades gracefully to a no-op storage: TanStack Query keeps working with its normal in-memory cache, just without cross-tab persistence. In a browser a single warning is reported, so the fallback is visible during development; outside one, where the API was never going to be there, nothing is reported ([server-side rendering](#server-side-rendering)). Either way `createSharedWorkerStorage` marks the storage it hands back `mode: "noop"`.

The same fallback covers a `SharedWorker` that exists but refuses to be constructed — an opaque-origin document (a sandboxed iframe without `allow-same-origin`, or a `blob:`, `data:` or `file:` page), or a privacy mode or enterprise policy that disables workers. Chromium also refuses to construct a worker from a script on another origin, which Firefox and WebKit treat as one that failed to start ([When the worker doesn't load](bundlers.md#when-the-worker-doesnt-load)). `isSharedWorkerSupported()` only reports that the API is present, so it returns `true` in those environments; construction is attempted, the error is reported as a warning, and you get the no-op storage rather than a throw at startup.

A worker that is available but fails to _start_ is a different matter — the usual cause is the worker asset not being copied into your bundle output, so its URL 404s. That failure is treated as terminal: the error is reported once, and every request from then on is answered immediately rather than hanging until the request timeout. The storage's writes reject, so the failure reaches `createAsyncStoragePersister`'s `retry` hook and your own error handling, while the per-query persister [lets its queries carry on](per-query-persistence.md#when-a-write-fails); reads resolve empty ([why](how-sharing-works.md#when-a-read-fails)).

A worker can also stop _after_ it started: the browser reclaiming it under memory pressure, a crash, or a developer terminating it from devtools. Messages posted to a worker that is gone are dropped in silence, so the browser has to say the connection went — it does that with a `close` event on the port, which not every browser has yet (of the engines this package is tested in, only Chromium launched with `--enable-blink-features=MessagePortCloseEvent` fires it; Firefox, WebKit and Chromium without that flag don't). Where it is available, this is terminal in exactly the way a worker that never started is: the error is reported once as `transport`, and the storage's writes reject and reads resolve empty from then on instead of each request waiting out its `timeoutMs`. Where it isn't, those requests wait out the timeout, one by one, for as long as the tab is open, and each read or persister's write that does is reported as a `timeout`.

Firefox has one more gap of its own: a connection opened to a worker whose script has already failed to load — same URL and name — while another connection to that failed worker is still open, or in the same moment the last one closes, is attached to it without an `error` event. That connection's requests wait out `timeoutMs` like those to a worker that stopped without a `close` event, rather than failing straight away. Each storage closes its own connection as soon as it sees the failure, so this only arises for a storage created for the same worker in the moment the others are letting go of it. Chromium can also miss a failed load, but for a different reason; see [When the worker doesn't load](bundlers.md#when-the-worker-doesnt-load).

The test suite runs against real `SharedWorker`s in Chromium (with and without the `close` event), Firefox and WebKit.

Nothing reconnects on its own, and a long-lived application does not have to do anything either: TanStack Query's in-memory cache is untouched, so the app keeps working exactly as it does for a user whose browser has no `SharedWorker` at all — it just stops persisting and sharing. If you would rather have that back, rebuild it: take the `transport` report through [`onError`](diagnostics.md), create a new persister (in React, remounting `PersistQueryClientProvider` under a new `key` is enough), and it constructs a worker again. That is a fresh start rather than a resume — the terminated worker took the shared store with it, so the new one begins empty and warms up from what tabs write from then on.

If you'd rather branch on support yourself — for example to skip wiring up persistence entirely — use the exported check:

```typescript
import {
  createSharedWorkerPersister,
  isSharedWorkerSupported,
} from "@sjpnz/query-shared-worker-persister";

const persister = isSharedWorkerSupported() ? createSharedWorkerPersister() : undefined;
```

## Server-side rendering

Importing this package on the server is safe, and silent. Under a framework that renders on the server — Next.js, Remix, SvelteKit, Nuxt — the module that creates the persister is evaluated there too, and the server has no `SharedWorker`: `isSharedWorkerSupported()` is `false` and every factory hands back the no-op storage. Nothing is written to the server log and `onError` is not called, because a server never had a worker to lose and there is nothing to act on; the warning above is for a browser that lacks the API, which is a real fallback to know about. Nothing about server rendering needs to change to use this package, and no `next/dynamic` or `"use client"` gymnastics are needed to keep the logs clean.

The server-side persister is inert: every read resolves empty, every write is dropped, nothing throws, and the browser builds its own persister when the same module is evaluated there. Read `mode` if you want to branch on it — it is `"noop"` on the server.

A test environment that simulates a browser (jsdom, happy-dom) defines `document`, so your application's tests do see the warning when `SharedWorker` is missing there. Pass `onError` if you'd rather they didn't.
