# Releases

The tunnel's session of each release people still run, as its source describes it: the format, the frames and the messages.
`src/session/protocol.test.ts` compares each file with this engine.

Write the files of the published release with `bun run src/main.ts release describe` in `@platform/distribution`.
Each nightly release compares itself with the published one, but CI knows only the files here.
So add the files after a release that changed what a description contains.

Delete a file once nobody runs its release.
