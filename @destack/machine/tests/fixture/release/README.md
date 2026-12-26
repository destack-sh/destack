# Releases

The declarations of each release people still run, as the release wrote them, a line per package.
`src/machine/release.test.ts` reads each file with this engine.

Write the files of the published release with `bun run src/main.ts release describe` in `@platform/distribution`.
Each nightly release compares itself with the published one, but CI knows only the files here.
So add the files after a release that changed what a description contains.

Delete a file once nobody runs its release.
