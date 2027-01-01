# Bundler requirements

The worker ships as a second file, `dist/cache.worker.js`, and the bundle loads it with

```javascript
new SharedWorker(new URL("./cache.worker.js", import.meta.url), { type: "module" });
```

Your bundler has to recognise that pattern _inside a dependency in `node_modules`_, copy the file into your output, and rewrite the URL to point at the copy. Vite, webpack 5, Rspack and Parcel 2 do this. Plain esbuild, older bundlers, and serving the package straight from `node_modules` with no build step do not: the URL then resolves to something that isn't there.

These versions are tested in Chromium, by installing the package into a small app and sharing a value between two pages:

| Bundler | Production build               | Dev server                                                     |
| ------- | ------------------------------ | -------------------------------------------------------------- |
| Vite    | 5, 7 and 8                     | 8, and 5 and 7 with [the setting they need](#vites-dev-server) |
| webpack | 5                              | Untested                                                       |
| Rspack  | 1 and 2                        | Untested                                                       |
| Parcel  | 2, with [its setting](#parcel) | Untested                                                       |

Other versions, including Vite 4 and 6, and frameworks built on these bundlers are likely to behave the same but aren't tested.

Two more constraints on the emitted file:

- **It must be served from the same origin as your page.** A cross-origin worker script cannot be loaded at all, and sharing is per-origin anyway, so a copy on a separate asset domain gets you nothing. If your build uploads assets to a CDN on another origin, use `workerUrl` below to point at a same-origin copy.
- **Its URL is half the worker's identity.** Tabs share a store only while they load the worker from the same URL and under the same name — see [Which tabs share a worker](how-sharing-works.md#which-tabs-share-a-worker). Vite and Parcel put a content hash in its file name. webpack and Rspack treat it as a chunk, so it is named by `output.chunkFilename`, which has no hash by default: include `[contenthash]` there if an update to the worker should get a URL of its own.

If the worker asset isn't there, the browser reports the load failure and the persister treats it as terminal — the error is logged once, and every request from then on fails immediately rather than waiting out its timeout (see [Browser support](browser-support.md)). Queries still work; nothing is persisted or shared.

## When the worker doesn't load

The same mistake is reported differently depending on the browser:

| Report                                                                     | Usual causes                                                                                                                                                                                                          |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `transport`, "worker could not be started"                                 | The worker is missing from the build output, a `Content-Security-Policy` blocks it, or, outside Chromium, the build put it on another origin.                                                                         |
| `unsupported`, "SharedWorker could not be created", and `mode` is `"noop"` | In Chromium browsers such as Chrome and Edge, the build put the worker on another origin; the message quotes the browser's reason, which gives the URL. In any browser, the page isn't allowed to use shared workers. |

Two exceptions: Parcel wraps a worker on another origin in a `blob:` script, so Chromium reports that as `transport` too. And Chromium sometimes reports nothing at all for a script that failed to load while the page itself was loading, in which case requests fail as `timeout`. Where the browser has a `close` event for ports, the `transport` message may say the connection was closed instead, and gives the same causes.

With `workerUrl` set, each of these messages names the URL that was tried. Without it they can't: your bundler chose the URL, and neither it nor the browser tells the package what it is. To find it:

- **Look in the build output** for the emitted worker. Vite and Parcel name it `cache.worker` followed by a hash; webpack and Rspack name it as they do any other chunk, so search the output for the text `onconnect`, which the worker contains. If no file has it, your bundler didn't emit the worker.
- **Look in the developer tools.** Chrome, Edge and Safari list the request for the script in the network panel. When a Content Security Policy blocked the script, the console says so and gives its URL.

If the worker is missing or on another origin, [host it yourself](#hosting-the-worker-yourself) and set `workerUrl`. If a policy blocks it, [change the policy](#content-security-policy): a copy on your own origin is subject to the same one.

## Content Security Policy

If your pages are served with a `Content-Security-Policy`, it has to allow the worker's script, which is always on the page's own origin:

```
Content-Security-Policy: worker-src 'self'
```

Without a `worker-src`, browsers check the script against the first of `child-src`, `script-src` and `default-src` that the policy has, and ignore the rest. So `script-src 'self'` or `default-src 'self'` allows the worker too, but `default-src 'self'` doesn't help a policy whose `script-src` lists only nonces or hashes: that needs the `worker-src`, unless it has `'strict-dynamic'`. Chromium, Firefox and WebKit all behave this way.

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

The URL must be on the page's own origin, and a relative one is resolved against the document's base URL, so `<base href>` applies to it. One that resolves to another origin is refused with a `TypeError` when the storage or persister is created: a cross-origin worker script cannot be loaded, and a store is shared per origin in any case, so a copy on an asset domain would share nothing even if it did load. A same-origin URL the browser refuses for its own reasons is reported as a warning, and you get the no-op storage; a URL it accepts but nothing is served at fails to load, which is the terminal failure described above. Both reports name the URL as it was resolved.

It is an ES module and must be served as JavaScript. Every app that should share a store has to pass the same `workerUrl`, and changing it between deployments starts a fresh, empty worker — the same trade-off a content-hashed asset URL brings; [How sharing works](how-sharing-works.md) covers what that means for open tabs.

Changing it is also the only way to get new worker code running while tabs are still open, because a worker keeps the script the first tab to connect loaded and tabs opening later attach to it as it is ([Which tabs share a worker](how-sharing-works.md#which-tabs-share-a-worker)). So if you take the copy step above and later update this package, put the copy in a directory named for the version you copied — `/static/1.2.3/cache.worker.js`, with its map beside it — and accept the empty store that comes with the new URL. A path you keep fixed forever is the trade in the other direction: the cache survives every deployment, and the worker code turns over only once every tab has closed.
