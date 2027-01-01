# Contributing

Development needs Node 24 or newer, which npm checks when it installs dependencies or runs a script
here. The dev container in `.devcontainer/` has a suitable version and installs the dependencies for
you. Otherwise start with `npm ci`.

## Checking a change

These are the checks CI runs on every pull request:

| Command                        | What it does                                                                        | Needs first                                      |
| ------------------------------ | ----------------------------------------------------------------------------------- | ------------------------------------------------ |
| `npm run check`                | Checks formatting and lints; `npm run check:fix` fixes what it can                  | Nothing                                          |
| `npm run build`                | Type-checks and builds `dist/`                                                      | Nothing                                          |
| `npm run test:node`            | Runs the unit tests; `npm run test:watch -- --project node` reruns them as you edit | Nothing                                          |
| `npm run check:package`        | Checks the built worker and the package's exports and types                         | `npm run build`                                  |
| `npm run check:types-consumer` | Type-checks the built declarations as an application would                          | `npm run build`                                  |
| `npm run test:browser`         | Runs the browser tests in Chromium, Firefox and WebKit                              | `npm run build` and `npm run playwright:install` |
| `npm run test:bundlers`        | Builds a small app with each tested bundler and checks it in Chromium               | `npm run build` and `npm run playwright:install` |

The browser and bundler tests use the built package, so build again after changing `src/`.
`npm run playwright:install` downloads the browsers and installs the system packages they need; run
it again when the Playwright version changes.

`npm run test:bundlers` installs each bundler from npm. To check only some of them, name them:
`npm run test:bundlers -- vite webpack`. The names are `vite`, `webpack`, `rspack` and `parcel`.

CI also builds the package and runs the unit tests against the lowest TanStack versions that
`peerDependencies` allows, so a change can't rely on a newer TanStack API without raising that
range.

## Documenting a change

Add anything a user of the package would notice to `Unreleased` in
[`CHANGELOG.md`](CHANGELOG.md), and update the README or the guides in [`docs/`](docs) to match.
[`RELEASING.md`](RELEASING.md) covers publishing a release.
