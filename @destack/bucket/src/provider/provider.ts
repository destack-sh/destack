import {
    type Fence,
    type Opener,
    type Provider,
    type Provisioner,
    type ResourceRecord,
    type Snapshotter,
} from "@destack/resource";
import { DatabaseHandle } from "@destack/db/database";
import { schema } from "@destack/schema";
import type { CatalogueBucketHost } from "../catalogue/host.ts";
import { BucketSnapshot, type CatalogueHandle } from "../catalogue/snapshot.ts";
import type { BucketReference } from "../s3/index.ts";
import { BucketKind } from "../declare/index.ts";

/** A bucket provider for one host's buckets. */
export type BucketProvider<Object> = Provider<typeof BucketKind, Object, CatalogueHandle> & {
    readonly provision: Provisioner<typeof BucketKind>;
    readonly open: Opener<typeof BucketKind, CatalogueHandle>;
    readonly fence: Fence<typeof BucketKind>;
    readonly snapshot: Snapshotter<typeof BucketKind>;
};

/** Provide a host's buckets under its provider code, one per resource. */
export function bucketProvider<Object>(
    buckets: Pick<
        CatalogueBucketHost,
        "environment" | "provider" | "reference" | "open" | "fence" | "lift" | "destroy"
    >,
    object: Object,
): BucketProvider<Object> {
    return {
        kind: BucketKind,
        code: buckets.provider,
        object,
        provision: {
            provision: async (resource) => {
                // create the bucket in its space
                await buckets.open(bucketOf(resource), resource.scope);

                return { reference: buckets.reference(bucketOf(resource)) };
            },
            destroy: (resource) => buckets.destroy(bucketOf(resource)),
        },
        open: {
            // open the bucket's catalogue and blobs
            open: async (resource) => (await buckets.open(bucketOf(resource))).database(),
        },
        fence: {
            fence: (resource) => buckets.fence(bucketOf(resource)),
            lift: (resource) => buckets.lift(bucketOf(resource)),
        },
        snapshot: {
            // read the position of the catalogue's log, as each write to the bucket is a row there
            mark: async (resource) =>
                DatabaseHandle.mark((await buckets.open(bucketOf(resource))).database().database),
            // copy the bucket's catalogue and the blobs of the files it lists
            snapshot: async (resource, _desired, store) =>
                BucketSnapshot.take((await buckets.open(bucketOf(resource))).database(), store),
            compare: async (resource, digest, store, { rename }) => {
                const bucket =
                    resource === undefined
                        ? undefined
                        : (await buckets.open(bucketOf(resource.record))).database();

                return await BucketSnapshot.compare(bucket, digest, store, {
                    environment: buckets.environment,
                    rename,
                });
            },
            restore: async (resource, _desired, digest, store, options) => {
                const bucket = (await buckets.open(bucketOf(resource))).database();
                await BucketSnapshot.restore(bucket, digest, store, options);
            },
        },
    };
}

/** Name the bucket a bucket resource is. */
function bucketOf(resource: Pick<ResourceRecord, "id">): Pick<BucketReference, "bucketId"> {
    return { bucketId: schema.identifier("bucket").parse(resource.id) };
}
