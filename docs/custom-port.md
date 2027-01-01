# Supplying your own port

`port` takes over from worker construction: give it anything matching `PortAdapter` and the storage talks to that instead, ignoring `namespace` and `workerUrl` and skipping the `SharedWorker` support check and its no-op fallback. All three factories accept it, so an application wired up with `createSharedWorkerPersister` can hand one in without rebuilding that wiring itself.

```typescript
import {
  createSharedWorkerPersister,
  createSharedWorkerStorage,
  type PortAdapter,
  PROTOCOL_VERSION,
  type StorageRequest,
  type StorageResponse,
} from "@sjpnz/query-shared-worker-persister";

const port: PortAdapter = {
  onmessage: null,
  postMessage(request: StorageRequest) {
    const response: StorageResponse = {
      kind: "response",
      id: request.id,
      ok: true,
      result: null,
      version: PROTOCOL_VERSION,
    };
    port.onmessage?.({ data: response } as MessageEvent<StorageResponse>);
  },
};

const storage = createSharedWorkerStorage({ port });
const persister = createSharedWorkerPersister({ port });
```

Every request carries an `id` and is answered by the response with the same `id`, so replies may arrive in any order; a request never answered is left to `timeoutMs`. Anything that isn't a well-formed `StorageResponse` is ignored, since a real shared worker's port is reachable by any same-origin script.

`dispose()` calls `close()` on the port when it has one.

A port may also set `onclose`, which the storage assigns to be told that the transport is gone for good — a real `MessagePort` fires it when the worker behind it goes away — and every request from then on fails as a `transport` error rather than waiting out its timeout. If the port never calls it, a request the other end doesn't answer waits out `timeoutMs`.

Requests carry the wire protocol's own `version`, and so should responses. A port that answers on its own, as the one above does, stamps the exported `PROTOCOL_VERSION` — the version of the wire format it was built against. A port that forwards to a real worker passes the field through as it found it instead, since the version belongs to whichever build actually answered. A response with no version at all is read as `1`, which is what a build made before the field existed spoke; that keeps an old worker readable, but it is not a shape to write on purpose, because it becomes wrong the moment the protocol moves past `1`.

A response naming a version this build doesn't speak fails its request rather than being decoded, and ends the storage as a closed port does: whatever is in flight settles with the same `protocol` error, and so does every later request, without being posted.

This is mainly how the package's own tests drive the storage without a browser, and it is the seam to reach for when testing an application that persists through this package. It is not a plugin point for a different backing store: the worker's semantics — one store shared by every connected tab, last write wins — are what the rest of this documentation describes.
