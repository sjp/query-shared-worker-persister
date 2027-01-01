# Bundler requirements

The worker ships as a second file, `dist/cache.worker.js`, and the bundle loads it with

```javascript
new SharedWorker(new URL("./cache.worker.js", import.meta.url), { type: "module" });
```

Your bundler has to recognise that pattern _inside a dependency in `node_modules`_, copy the file into your output, and rewrite the URL to point at the copy. Vite and webpack 5 do this, as do bundlers built on the same convention (Rspack, Parcel 2). Plain esbuild, older bundlers, and serving the package straight from `node_modules` with no build step do not: the URL then resolves to something that isn't there.

Two more constraints on the emitted file:

- **It must be served from the same origin as your page.** A cross-origin worker script cannot be loaded at all, and sharing is per-origin anyway, so a copy on a separate asset domain gets you nothing. If your build uploads assets to a CDN on another origin, use `workerUrl` below to point at a same-origin copy.
- **Its URL is half the worker's identity.** Tabs share a store only while they load the worker from the same URL and under the same name — see [Which tabs share a worker](how-sharing-works.md#which-tabs-share-a-worker). Vite and Parcel put a content hash in its file name. webpack and Rspack treat it as a chunk, so it is named by `output.chunkFilename`, which has no hash by default: include `[contenthash]` there if an update to the worker should get a URL of its own.

If the worker asset isn't there, the browser reports the load failure and the persister treats it as terminal — the error is logged once, and every request from then on fails immediately rather than waiting out its timeout (see [Browser support](browser-support.md)). Queries still work; nothing is persisted or shared.

## Vite's dev server

Vite 8 needs no configuration, in production builds or on the dev server. Earlier releases build correctly too, but their dev server pre-bundles dependencies into `node_modules/.vite/deps` without carrying the worker reference along, so the URL there points at a `cache.worker.js` that doesn't exist and the worker fails to load during development only. On Vite 7 or older, leave this package out of pre-bundling:

```typescript
// vite.config.ts
import { defineConfig } from "vite";

export default defineConfig({
  optimizeDeps: { exclude: ["@sjpnz/query-shared-worker-persister"] },
});
```

The setting does no harm on Vite 8, so a project moving between versions can keep it.

## Parcel

Parcel 2 doesn't read a package's `exports` unless told to, so without this setting it fails the build with `Failed to resolve` on every import of this package. Turn it on in your app's `package.json`:

```json
{
  "@parcel/resolver-default": { "packageExports": true }
}
```

## Hosting the worker yourself

For builds that can't trace the asset, copy `cache.worker.js` and its source map, `cache.worker.js.map`, into whatever you serve and name the script with `workerUrl`:

```typescript
export const persister = createSharedWorkerPersister({
  workerUrl: "/static/cache.worker.js",
});
```

```shell
cp node_modules/@sjpnz/query-shared-worker-persister/dist/cache.worker.js* public/static/
```

The script ends with a `sourceMappingURL` comment naming `cache.worker.js.map` beside it, so copying the script alone leaves devtools requesting a map that isn't there and warning about the 404. The comment names the map by its original file name, so keep `cache.worker.js.map` beside the script and under that name even if you rename the script. The subpath export below resolves only the script; the map sits next to whatever path it resolves to.

The package also exports the subpath `@sjpnz/query-shared-worker-persister/cache.worker.js`, so a copy step that resolves rather than hard-codes a path — `import.meta.resolve("@sjpnz/query-shared-worker-persister/cache.worker.js")`, or a bundler plugin doing the same — keeps working if the published layout changes.

The URL must be on the page's own origin, and a relative one is resolved against the document's base URL, so `<base href>` applies to it. One that resolves to another origin is refused with a `TypeError` when the storage or persister is created: a cross-origin worker script cannot be loaded, and a store is shared per origin in any case, so a copy on an asset domain would share nothing even if it did load. A same-origin URL the browser refuses for its own reasons is reported as a warning naming that URL, and you get the no-op storage; a URL it accepts but nothing is served at fails to load, which is the terminal failure described above.

It is an ES module and must be served as JavaScript. Every app that should share a store has to pass the same `workerUrl`, and changing it between deployments starts a fresh, empty worker — the same trade-off a content-hashed asset URL brings; [How sharing works](how-sharing-works.md) covers what that means for open tabs.

Changing it is also the only way to get new worker code running while tabs are still open, because a worker keeps the script the first tab to connect loaded and tabs opening later attach to it as it is ([Which tabs share a worker](how-sharing-works.md#which-tabs-share-a-worker)). So if you take the copy step above and later update this package, put the copy in a directory named for the version you copied — `/static/1.2.3/cache.worker.js`, with its map beside it — and accept the empty store that comes with the new URL. A path you keep fixed forever is the trade in the other direction: the cache survives every deployment, and the worker code turns over only once every tab has closed.
