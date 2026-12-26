# Releases

The declarations of each release people still run, as the release wrote them, a line per package.
`src/machine/release.test.ts` reads each file with this engine.

Write a release's file from its `releases` directory, the one with `index.json` and `blobs`:

```sh
layer=<releases directory> version=<release version>
for build in $(jq -r '.builds | keys[]' "$layer/index.json"); do
    declarations=$(jq -r .lists.declarations.digest "$layer/blobs/$build")
    jq -c --slurpfile declared "$layer/blobs/$declarations" \
        'select($declared[0] != []) | {package, declarations: $declared[0]}' "$layer/blobs/$build"
done | gzip -9n > "$version.ndjson.gz"
```

Delete a file once nobody runs its release.
