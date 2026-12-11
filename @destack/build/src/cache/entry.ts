import { PackageFile } from "@destack/package/file";
import { Digest, schema } from "@destack/schema";

/** What a cache key stores: a build, a derived file or a bundle. */
const entry = schema.discriminatedUnion("kind", [
    schema.object({
        /** A whole build. */
        kind: schema.literal("build"),
        /** The digest of the stored build's manifest. */
        manifest: Digest,
    }),
    schema.object({
        /** One file a transform derived, such as an image's rendition. */
        kind: schema.literal("file"),
        /** The stored file. */
        file: PackageFile,
    }),
    schema.object({
        /** A linked bundle. */
        kind: schema.literal("bundle"),
        /** The digest of the bundle's manifest. */
        manifest: Digest,
        /** The blobs of its chunks, source maps and assets. */
        blobs: schema.array(Digest),
    }),
]);
/** What a cache key stores: a build, a derived file or a bundle. */
export const BuildCacheEntry = Object.assign(entry, {
    /** List the blobs an entry references: a manifest, a file, or a bundle's form and blobs. */
    digests(value: BuildCacheEntry): Digest[] {
        switch (value.kind) {
            // list a build's manifest
            case "build":
                return [value.manifest];
            // list a transform's file
            case "file":
                return [value.file.digest];
            // list a bundle's manifest and blobs
            case "bundle":
                return [value.manifest, ...value.blobs];
        }
    },
});
/** What a cache key stores. */
export type BuildCacheEntry = schema.Infer<typeof entry>;
