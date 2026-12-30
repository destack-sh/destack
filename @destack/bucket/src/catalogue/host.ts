import { join } from "node:path";
import type { PageEnvironment } from "@destack/db/database";
import type { BlobStorage, LeaseMode } from "@destack/resource";
import { type Identifier, schema } from "@destack/schema";
import { BucketError } from "../error/index.ts";
import type { BucketEndpoint, BucketHost, BucketReference, S3Credentials } from "../s3/index.ts";
import { CatalogueBucket, type CatalogueBucketEnvironment } from "./bucket.ts";
import type { CatalogueProvider } from "./storage.ts";

/** The file in a bucket's directory marking it fenced while a transfer copies it. */
const FENCE_FILE = "fence";

/** Options for hosting SQLite-catalogue buckets under a directory over S3. */
export interface CatalogueBucketHostOptions {
    /** The directory with one subdirectory per bucket. */
    readonly directory: string;
    /** The URL serving the host's buckets over S3. */
    readonly endpoint: URL;
    /** The region requests are signed for. */
    readonly region: string;
    /** Read the S3 credentials of a scope, absent for a scope without credentials on the host. */
    readonly credentials: (scope: string) => Promise<S3Credentials | undefined>;
    /** The files the catalogues live in, and their clock and randomness. */
    readonly environment: CatalogueBucketEnvironment & PageEnvironment;
    /** External blob storage (e.g. regional S3 bucket) per bucket. */
    readonly blobs?: (bucket: Pick<BucketReference, "bucketId">) => BlobStorage;
    /** Grace period before collecting retired blobs and moved packs. */
    readonly graceMilliseconds?: number;
    /** Called after a bucket catalogue commits a write. */
    readonly onWrite?: (bucket: Pick<BucketReference, "bucketId">) => void;
    /** Async guard checked before a bucket catalogue commits a write. */
    readonly beforeWrite?: () => Promise<void>;
}

/** A host keeping SQLite-catalogue buckets under a directory, each opened once at a time. */
export class CatalogueBucketHost implements BucketHost, AsyncDisposable {
    /** The provider code of the host's buckets: local files or external bucket blobs. */
    readonly provider: CatalogueProvider;
    /** The directory with one subdirectory per bucket. */
    readonly directory: string;
    /** The URL serving the host's buckets over S3. */
    readonly endpoint: URL;
    /** The region requests are signed for. */
    readonly region: string;
    /** Read the S3 credentials of a scope, absent for a scope without credentials on the host. */
    readonly credentials: (scope: string) => Promise<S3Credentials | undefined>;
    /** The files the catalogues live in, and their clock and randomness. */
    readonly environment: CatalogueBucketEnvironment & PageEnvironment;
    /** External blob storage per bucket. */
    readonly #blobs: CatalogueBucketHostOptions["blobs"];
    /** Blob collection grace window. */
    readonly #graceMilliseconds: number | undefined;
    /** Callback invoked after a bucket catalogue commits a write. */
    readonly #onWrite: ((bucket: Pick<BucketReference, "bucketId">) => void) | undefined;
    /** Async guard checked before a bucket catalogue commits a write. */
    readonly #beforeWrite: (() => Promise<void>) | undefined;
    /** The opening and opened buckets, by resource. */
    readonly #buckets = new Map<Identifier<"bucket">, Promise<CatalogueBucket>>();

    /** Serve a host's buckets under a directory over S3 at one endpoint. */
    constructor(options: CatalogueBucketHostOptions) {
        // keep the directory, endpoint, region, credentials and external blob storage
        this.provider = options.blobs === undefined ? "local" : "bucket";
        this.directory = options.directory;
        this.endpoint = options.endpoint;
        this.region = options.region;
        this.credentials = options.credentials;
        this.environment = options.environment;
        this.#blobs = options.blobs;
        this.#graceMilliseconds = options.graceMilliseconds;
        this.#onWrite = options.onWrite;
        this.#beforeWrite = options.beforeWrite;
    }

    /** Build the directory of a bucket. */
    path(bucket: Pick<BucketReference, "bucketId">): string {
        return join(this.directory, bucket.bucketId);
    }

    /** Read where a bucket lives below the host's directory: its identifier. */
    reference(bucket: Pick<BucketReference, "bucketId">): string {
        return bucket.bucketId;
    }

    /** Open the bucket an S3 request addresses by its resource, absent when the host has none. */
    async named(name: string): Promise<CatalogueBucket | undefined> {
        // refuse a name no bucket takes, and a bucket without a directory
        const bucketId = schema.identifier("bucket").safeParse(name);
        if (!bucketId.success) {
            return undefined;
        }
        const isPresent = await this.environment.files.exists(
            this.path({ bucketId: bucketId.data }),
        );

        return isPresent ? this.open({ bucketId: bucketId.data }) : undefined;
    }

    /** Open a bucket, or create it in the scope it belongs to, reusing the one opened before. */
    open(bucket: Pick<BucketReference, "bucketId">, scope?: string): Promise<CatalogueBucket> {
        // reuse a bucket opened before
        const opened = this.#buckets.get(bucket.bucketId);
        if (opened !== undefined) {
            return opened;
        }

        // open the bucket, deleting what writes a crash interrupted, and keep the opening
        const opening = this.#load(bucket, scope).then(async (loaded) => {
            await loaded.prune();

            return loaded;
        });
        this.#buckets.set(bucket.bucketId, opening);

        // forget a failed open, so the next call opens the bucket again
        opening.catch(() => {
            if (this.#buckets.get(bucket.bucketId) === opening) {
                this.#buckets.delete(bucket.bucketId);
            }
        });

        return opening;
    }

    /** Fence a bucket while a transfer copies it, across restarts until lifted. */
    async fence(bucket: Pick<BucketReference, "bucketId">): Promise<boolean> {
        // mark the bucket fenced in its directory, then refuse its writes
        const opened = await this.open(bucket);
        const { files } = this.environment;
        await files.writeFile(join(this.path(bucket), FENCE_FILE), new Uint8Array());
        await files.sync(this.path(bucket), "device");

        return await opened.fence();
    }

    /** Lift a bucket's fence, accepting its writes again. */
    async lift(bucket: Pick<BucketReference, "bucketId">): Promise<void> {
        // remove the fence file, then accept the bucket's writes
        const opened = await this.open(bucket);
        const { files } = this.environment;
        await files.remove(join(this.path(bucket), FENCE_FILE), { force: true });
        await files.sync(this.path(bucket), "device");
        await opened.lift();
    }

    /** Close a bucket and remove its directory with its files. */
    async destroy(bucket: Pick<BucketReference, "bucketId">): Promise<void> {
        await this.close(bucket);
        await this.environment.files.remove(this.path(bucket), { recursive: true, force: true });
    }

    /** Locate a bucket at the host's S3 endpoint. */
    async locate(bucket: BucketReference, mode: LeaseMode): Promise<BucketEndpoint> {
        // refuse a write into a fenced bucket
        if (mode === "write") {
            (await this.open(bucket)).checkWritable();
        }

        // presign with the credentials of the bucket's space
        const credentials = await this.credentials(bucket.scope);
        if (credentials === undefined) {
            throw BucketError.of(
                "BUCKET_NOT_FOUND",
                `credentials for '${bucket.scope}' on this host not found`,
            );
        }

        return {
            location: { endpoint: this.endpoint, bucket: bucket.bucketId, region: this.region },
            credentials,
        };
    }

    /** Count the bytes a bucket's published files keep, opening it when closed. */
    async bytes(bucket: Pick<BucketReference, "bucketId">): Promise<number> {
        return (await this.open(bucket)).bytes();
    }

    /** Close a bucket opened before. */
    async close(bucket: Pick<BucketReference, "bucketId">): Promise<void> {
        // close nothing of an open that failed, which its opener answers
        const opening = this.#buckets.get(bucket.bucketId);
        this.#buckets.delete(bucket.bucketId);
        const opened = await opening?.catch(() => undefined);
        await opened?.[Symbol.asyncDispose]();
    }

    /** Close every opened bucket. */
    async [Symbol.asyncDispose](): Promise<void> {
        for (const bucketId of this.#buckets.keys()) {
            await this.close({ bucketId });
        }
    }

    /** Open a bucket's directory, fenced when its fence file remains from a transfer. */
    async #load(
        bucket: Pick<BucketReference, "bucketId">,
        scope: string | undefined,
    ): Promise<CatalogueBucket> {
        // read whether a transfer fenced the bucket, then open it
        const isFenced = await this.environment.files.exists(join(this.path(bucket), FENCE_FILE));
        const blobs = this.#blobs?.(bucket);
        const opened = await CatalogueBucket.open(this.path(bucket), scope, this.environment, {
            ...(blobs === undefined ? {} : { blobs }),
            ...(this.#graceMilliseconds === undefined
                ? {}
                : { graceMilliseconds: this.#graceMilliseconds }),
            ...(this.#onWrite === undefined ? {} : { onWrite: () => this.#onWrite?.(bucket) }),
            ...(this.#beforeWrite === undefined ? {} : { beforeWrite: this.#beforeWrite }),
        });

        // refuse writes while the fence file remains
        if (isFenced) {
            await opened.fence();
        }

        return opened;
    }
}
