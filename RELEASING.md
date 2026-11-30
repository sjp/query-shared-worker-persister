# Releasing

Publishing is done by CI, from a tag. Nothing is published from a developer machine, so the
tarball on npm is always the one GitHub Actions built from a tagged commit, and it carries an npm
provenance attestation pointing back at that commit and workflow run.

## Cutting a release

1. In `CHANGELOG.md`, move the `Unreleased` entries under a new `## [<version>] - <YYYY-MM-DD>`
   heading with today's date, and start a fresh, empty `## [Unreleased]` section above it.
2. Update the link definitions at the bottom of `CHANGELOG.md`, so both headings stay links:
   - point `[Unreleased]` at the new tag: `.../compare/v<version>...HEAD`;
   - add a line for the new version comparing it with the previous tag:
     `[<version>]: https://github.com/sjp/query-shared-worker-persister/compare/v<previous>...v<version>`.
3. Bump `version` in `package.json` with `npm version <major|minor|patch> --no-git-tag-version`,
   which keeps `package-lock.json` in step.
4. Commit those changes, tag the commit `v<version>`, and push the commit and the tag.

## What the tag does

The tag starts `.github/workflows/release.yml`. It stops if the tag and the `package.json`
version disagree, then runs the same checks as CI and publishes the `dist/` those checks built.
A version with a prerelease identifier (`1.2.0-beta.1`) is published under that identifier as its
dist-tag, or under `next`, rather than as `latest`.

The publish is staged, not live: the job ends by saying which version is waiting. Inspect it with
`npm stage list`, then make it installable with `npm stage approve <stage-id>`.

Authentication is npm trusted publishing over the job's OIDC token. There is no npm token in the
repository's secrets, so the package has to be configured on npmjs.com to trust this repository
and workflow for the publish step to be authorised.
