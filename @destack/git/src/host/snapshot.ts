import { canonicalize, Digest, schema } from "@destack/schema";
import type { ContentStore } from "@destack/resource";

/** A repository at one moment. */
const repositorySnapshot = schema.object({
    /** The full name of the branch that HEAD points at. */
    head: schema.string(),
    /** The object of each reference by its full name. */
    references: schema.record(schema.string(), schema.string()),
    /** The packs with every object the references reach. */
    packs: schema.array(
        schema.object({
            /** The pack's name, which git derives from its content. */
            name: schema.string(),
            /** The digest of the pack's bytes. */
            blob: Digest,
        }),
    ),
});
/** A repository at one moment. */
export type RepositorySnapshot = schema.Infer<typeof repositorySnapshot>;

/** A repository at one moment. */
export const RepositorySnapshot = Object.assign(repositorySnapshot, {
    /** Store a snapshot. */
    write(store: Pick<ContentStore, "write">, snapshot: RepositorySnapshot): Promise<Digest> {
        return store.write(new Blob([canonicalize(snapshot)]).stream());
    },

    /** Read a snapshot from a store. */
    async read(store: Pick<ContentStore, "read">, digest: Digest): Promise<RepositorySnapshot> {
        return repositorySnapshot.parse(JSON.parse(await textOf(store, digest)));
    },
});

/** The snapshots of a storage's repositories, by name. */
const storageSnapshot = schema.record(schema.string(), Digest);
/** The snapshots of a storage's repositories, by name. */
export type StorageSnapshot = schema.Infer<typeof storageSnapshot>;

/** The snapshots of a storage's repositories, by name. */
export const StorageSnapshot = Object.assign(storageSnapshot, {
    /** Store the snapshots' digests. */
    write(store: Pick<ContentStore, "write">, snapshot: StorageSnapshot): Promise<Digest> {
        return store.write(new Blob([canonicalize(snapshot)]).stream());
    },

    /** Read the snapshots' digests from a store. */
    async read(store: Pick<ContentStore, "read">, digest: Digest): Promise<StorageSnapshot> {
        return storageSnapshot.parse(JSON.parse(await textOf(store, digest)));
    },
});

/** Read a blob as text. */
async function textOf(store: Pick<ContentStore, "read">, digest: Digest): Promise<string> {
    const chunks = await Array.fromAsync(store.read(digest), (chunk) => new Uint8Array(chunk));

    return await new Blob(chunks).text();
}
