import { DependencyName } from "@destack/package";
import { PackageFile } from "@destack/package/file";
import { Digest, schema } from "@destack/schema";

/** What a cache key stores: a build, a link, a linked image, or one file a transform derived. */
const entry = schema.discriminatedUnion("kind", [
    schema.object({
        /** A whole build. */
        kind: schema.literal("build"),
        /** The digest of the stored build's manifest. */
        manifest: Digest,
    }),
    schema.object({
        /** A build with its browser output bundled. */
        kind: schema.literal("link"),
        /** The digest of the stored bundled build's manifest. */
        manifest: Digest,
        /** The packages its bundle imports, which the image links it to. */
        imports: schema.array(DependencyName),
    }),
    schema.object({
        /** A linked image. */
        kind: schema.literal("image"),
        /** The digest of the stored image. */
        image: Digest,
    }),
    schema.object({
        /** One file a transform derived, such as an image's rendition. */
        kind: schema.literal("file"),
        /** The stored file. */
        file: PackageFile,
    }),
]);
/** What a cache key stores: a build, a link, a linked image, or one file a transform derived. */
export const BuildCacheEntry = Object.assign(entry, {
    /** List the blobs an entry references: a manifest, an image, or a file. */
    digests(value: BuildCacheEntry): Digest[] {
        switch (value.kind) {
            // list a build's manifest, bundled or not
            case "build":
            case "link":
                return [value.manifest];
            // list a linked image
            case "image":
                return [value.image];
            // list a transform's file
            case "file":
                return [value.file.digest];
        }
    },
});
/** What a cache key stores. */
export type BuildCacheEntry = schema.Infer<typeof entry>;
