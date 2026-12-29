import { canonicalize, Digest, schema } from "@destack/schema";
import type { ContentStore } from "@destack/resource";
import { BucketManifest } from "@destack/bucket/provider";
import type { Environment } from "@destack/environment";
import { SnapshotManifest } from "@destack/db/database";
import { RepositorySnapshot, StorageSnapshot } from "@destack/git/host";
import { InstallationName, InstallationSource } from "@destack/object";
import { PackageId } from "@destack/package";
import { bucket, database, gitStorage } from "@destack/installation/object";
import { ObjectReference, ObjectTypeReference } from "@destack/sync";

/** What a snapshot's pages are read with. */
type ManifestEnvironment = Pick<Environment, "compression" | "crypto">;

/** A space at one moment. */
const manifestSchema = schema.object({
    /** The space. */
    space: schema.identifier("space"),
    /** The space's installations by name. */
    installations: schema.array(
        schema.object({
            /** The installation. */
            id: schema.identifier("installation"),
            /** Its name, unique in the space. */
            name: InstallationName,
            /** The installed package. */
            packageId: PackageId,
            /** Where its code comes from. */
            source: InstallationSource,
            /** Whether a person added it, or another installation requires it. */
            kind: schema.enum(["manual", "automatic"]),
        }),
    ),
    /** The digest of the snapshot of the space's database, with the tables of its apps. */
    database: Digest,
    /** The space's resources with content beside that database, in the order of their keys. */
    resources: schema.array(
        schema.object({
            /** The resource, such as a bucket or a further database. */
            resource: ObjectReference,
            /** Its name, unique among the space's resources of its type. */
            name: schema.string().min(1),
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

    /** List every blob a space's snapshot needs, each once. */
    async *blobs(
        store: Pick<ContentStore, "read" | "missing">,
        digest: Digest,
        environment: ManifestEnvironment,
    ): AsyncGenerator<Digest> {
        // list the manifest, the database's blobs and each resource's
        const { database: rows, resources } = await SpaceManifest.read(store, digest);
        const listed = new Set([digest]);
        yield digest;
        const sources = [
            databaseBlobs(store, rows, environment),
            ...resources.map((each) => SpaceManifest.resourceBlobs(store, each, environment)),
        ];

        // pass over one an earlier source listed
        for (const source of sources) {
            for await (const each of source) {
                if (!listed.has(each)) {
                    listed.add(each);
                    yield each;
                }
            }
        }
    },

    /** List the blobs of a resource's snapshot, its own digest first. */
    async *resourceBlobs(
        store: Pick<ContentStore, "read" | "missing">,
        { resource, snapshot }: SpaceManifest["resources"][number],
        environment: ManifestEnvironment,
    ): AsyncGenerator<Digest> {
        const type = ObjectTypeReference.key(resource);
        // list a database's pages and the blobs of its rows
        if (type === ObjectTypeReference.key(database.typeReference)) {
            yield* databaseBlobs(store, snapshot, environment);
        }
        // list a bucket's catalogue and the blobs of its files
        else if (type === ObjectTypeReference.key(bucket.typeReference)) {
            const { catalogue, blobs } = await BucketManifest.read(store, snapshot);
            yield snapshot;
            yield catalogue;
            yield* SnapshotManifest.pages(await SnapshotManifest.read(store, catalogue));
            yield* blobs;
        }
        // list each repository with its packs
        else if (type === ObjectTypeReference.key(gitStorage.typeReference)) {
            yield snapshot;
            for (const repository of Object.values(await StorageSnapshot.read(store, snapshot))) {
                const { packs } = await RepositorySnapshot.read(store, repository);
                yield repository;
                yield* packs.map((pack) => pack.blob);
            }
        }
        // refuse a resource of a type without snapshots
        else {
            throw new TypeError(
                `cannot list the blobs of '${resource.id}': its type has no snapshots`,
            );
        }
    },
});

/** List the blobs of a database's snapshot: itself, its pages and those its rows reference. */
async function* databaseBlobs(
    store: Pick<ContentStore, "read" | "missing">,
    snapshot: Digest,
    environment: ManifestEnvironment,
): AsyncGenerator<Digest> {
    yield snapshot;
    yield* SnapshotManifest.pages(await SnapshotManifest.read(store, snapshot));
    yield* SnapshotManifest.blobs(store, snapshot, environment);
}
