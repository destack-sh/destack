import { canonicalize, Digest, schema } from "@destack/schema";
import type { ContentStore } from "@destack/resource";
import { ObjectReference } from "@destack/sync";

/** A space at one moment. */
const manifestSchema = schema.object({
    /** The space. */
    space: schema.identifier("space"),
    /** The digest of the snapshot of the space's database, with the tables of its apps. */
    database: Digest,
    /** The space's resources with content beside that database, in the order of their keys. */
    resources: schema.array(
        schema.object({
            /** The resource, such as a bucket or a further database. */
            resource: ObjectReference,
            /** The digest of its provider's snapshot. */
            snapshot: Digest,
        }),
    ),
});
/** A space at one moment. */
export type SpaceManifest = schema.Infer<typeof manifestSchema>;

/** A space at one moment. */
export const SpaceManifest = Object.assign(manifestSchema, {
    /** Store a manifest under its digest. */
    write(store: Pick<ContentStore, "write">, manifest: SpaceManifest): Promise<Digest> {
        return store.write(new Blob([canonicalize(manifest)]).stream());
    },

    /** Read a manifest from a store. */
    async read(store: Pick<ContentStore, "read">, digest: Digest): Promise<SpaceManifest> {
        const chunks = await Array.fromAsync(store.read(digest), (chunk) => new Uint8Array(chunk));

        return manifestSchema.parse(JSON.parse(await new Blob(chunks).text()));
    },
});
