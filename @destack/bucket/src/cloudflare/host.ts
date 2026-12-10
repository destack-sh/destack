import type { Table } from "@destack/db";
import { BlobStore } from "@destack/db/database";
import { TelemetryScope } from "@destack/telemetry";
import type { DurableObjectDatabaseHost } from "@destack/db/cloudflare";
import { schema, type Identifier } from "@destack/schema";
import type { Bucket } from "../bucket/index.ts";
import {
    CatalogueBucket,
    CatalogueBucketHost,
    type CatalogueEnvironment,
    type CatalogueProvider,
    type CatalogueStore,
    CatalogueStorage,
} from "../catalogue/index.ts";
import { BucketError } from "../error/index.ts";
import type { BucketReference, S3Credentials } from "../s3/index.ts";
import { BucketBlobStorage } from "../blob/index.ts";

/** The file below a bucket's prefix marking it fenced while a transfer copies it. */
const FENCE_FILE = "fence";

/** Where a cell keeps its buckets. */
export interface R2BucketHostOptions {
    /** The region's R2 bucket. */
    readonly bucket: Bucket;
    /** The name of the region's R2 bucket, such as `destack-production-eu`. */
    readonly name: string;
    /** The key prefix of the host's buckets, such as `spaces/<space>/buckets/`. */
    readonly prefix: string;
    /** The databases of the buckets' catalogues. */
    readonly catalogues: CatalogueStore;
    /** The URL serving the host's buckets over S3. */
    readonly endpoint: URL;
    /** The region requests are signed for. */
    readonly region: string;
    /** Read the S3 credentials of a scope, absent for a scope without credentials on the host. */
    readonly credentials: (scope: string) => Promise<S3Credentials | undefined>;
    /** The clock, randomness, network and telemetry the catalogues' writes run on. */
    readonly environment: CatalogueEnvironment;
}

/** A cell that keeps buckets, each opened once and served over S3 at one endpoint. */
export class R2BucketHost extends CatalogueBucketHost {
    /** The provider code of R2 buckets. */
    readonly provider: CatalogueProvider;
    /** The region's R2 bucket. */
    readonly #bucket: Bucket;
    /** The name of the region's R2 bucket. */
    readonly name: string;
    /** The key prefix of the host's buckets. */
    readonly #prefix: string;
    /** The databases of the buckets' catalogues. */
    readonly #catalogues: CatalogueStore;
    /** The clock, randomness, network and telemetry the catalogues' writes run on. */
    readonly #environment: CatalogueEnvironment;
    /** The spans and durations of the bucket opens. */
    readonly #scope: TelemetryScope;

    /** Keep a cell's buckets in the region's R2 bucket and the cell's database. */
    constructor(options: R2BucketHostOptions) {
        // keep the region's bucket and the catalogues
        super(options);
        this.provider = "r2";
        this.#bucket = options.bucket;
        this.name = options.name;
        this.#prefix = options.prefix;
        this.#catalogues = options.catalogues;
        this.#environment = options.environment;
        this.#scope = TelemetryScope.of(import.meta.destack.package, options.environment.telemetry);
    }

    /** Name where a bucket's blobs live: its prefix in the region's R2 bucket. */
    override reference(bucket: Pick<BucketReference, "bucketId">): string {
        return `r2://${this.name}/${this.#key(bucket.bucketId)}`;
    }

    /** Open the bucket an S3 request addresses by its resource, absent when the host has none. */
    override async named(name: string): Promise<CatalogueBucket | undefined> {
        const bucketId = schema.identifier("bucket").safeParse(name);
        if (!bucketId.success || !(await this.#catalogues.has(bucketId.data))) {
            return undefined;
        }

        return this.open({ bucketId: bucketId.data });
    }

    /** Fence a bucket while a transfer copies it, across restarts until lifted. */
    override async fence(bucket: Pick<BucketReference, "bucketId">): Promise<boolean> {
        // mark the bucket fenced below its prefix, then refuse its writes
        const opened = await this.open(bucket);
        await this.#bucket.put(`${this.#key(bucket.bucketId)}${FENCE_FILE}`, new Uint8Array());

        return await opened.fence();
    }

    /** Lift a bucket's fence, accepting its writes again. */
    override async lift(bucket: Pick<BucketReference, "bucketId">): Promise<void> {
        // remove the fence file, then accept the bucket's writes
        const opened = await this.open(bucket);
        await this.#bucket.delete(`${this.#key(bucket.bucketId)}${FENCE_FILE}`);
        await opened.lift();
    }

    /** Close a bucket, then delete its blobs and its catalogue. */
    override async destroy(bucket: Pick<BucketReference, "bucketId">): Promise<void> {
        await this.close(bucket);
        await new BucketBlobStorage(this.#bucket, this.#key(bucket.bucketId), this.#environment, {
            kind: "file",
        }).clear();
        await this.#catalogues.destroy(bucket.bucketId);
    }

    /** Open a bucket's catalogue, created in its scope once, over its blobs below its prefix. */
    protected override load(
        bucket: Pick<BucketReference, "bucketId">,
        scope: string | undefined,
    ): Promise<CatalogueBucket> {
        const provider = { "destack.bucket.provider": this.provider };

        return this.#scope.span("destack.bucket.open", provider, () => this.#load(bucket, scope), {
            duration: { attributes: provider },
        });
    }

    /** Connect and migrate a bucket's catalogue, fenced while its fence file remains. */
    async #load(
        { bucketId }: Pick<BucketReference, "bucketId">,
        scope: string | undefined,
    ): Promise<CatalogueBucket> {
        // refuse creating a bucket without the scope it belongs to
        const isNew = !(await this.#catalogues.has(bucketId));
        if (isNew && scope === undefined) {
            throw BucketError.of("BUCKET_NOT_FOUND", `bucket '${bucketId}' not found`);
        }

        // read whether a transfer fenced the bucket
        const isFenced = (await this.#bucket.head(`${this.#key(bucketId)}${FENCE_FILE}`)) !== null;

        // connect to the catalogue and migrate it in a new bucket's scope, else in the scope its log keeps
        const tables = CatalogueStorage.database.tables;
        let database = await this.#catalogues.connect(bucketId, tables);
        let owner: string;
        try {
            owner = scope ?? (await database.log.scope());
            await database.migrate(tables, { scope: owner });
        } catch (error) {
            await database.close();
            throw error;
        }

        // open the bucket, its blobs indexed in the catalogue, reconnecting both over the tables beside its own
        const storage = new BucketBlobStorage(
            this.#bucket,
            this.#key(bucketId),
            this.#environment,
            { kind: "file" },
        );
        const environment = this.#environment;
        let blobs = new BlobStore({ storage, database, environment });
        const opened = CatalogueBucket.create({
            get database() {
                return database;
            },
            get tables() {
                return database.tables;
            },
            get blobs() {
                return blobs;
            },
            provider: this.provider,
            environment,
            migrate: async (beside) => {
                // migrate, then reconnect declaring every table
                const migrated = [...tables, ...beside];
                await database.migrate(migrated, { scope: owner });
                await database.close();
                database = await this.#catalogues.connect(bucketId, migrated);
                blobs = new BlobStore({ storage, database, environment });
            },
            close: () => database.close(),
            // delete blobs at once, as the Durable Object is the catalogue's only instance
            reclaim: async (deletion) => {
                await deletion();

                return true;
            },
        });

        // refuse writes while the fence file remains from a transfer
        if (isFenced) {
            await opened.fence();
        }

        return opened;
    }

    /** Write a bucket's key prefix in the region's bucket. */
    #key(bucketId: string): string {
        return `${this.#prefix}${bucketId}/`;
    }
}

/** The catalogues of a cell's buckets in its Durable Object's storage. */
export class DurableObjectCatalogueStore implements CatalogueStore {
    /** The object's databases. */
    readonly #databases: DurableObjectDatabaseHost;

    /** Keep catalogues among the databases of an object's one storage host. */
    constructor(databases: DurableObjectDatabaseHost) {
        this.#databases = databases;
    }

    /** Report whether a bucket has a catalogue. */
    async has(bucketId: Identifier<"bucket">): Promise<boolean> {
        return (await this.#databases.relations(bucketId)).length > 0;
    }

    /** Connect to a bucket's catalogue declaring some tables in its namespace. */
    async connect(bucketId: Identifier<"bucket">, tables: readonly Table[]) {
        return this.#databases.connect(tables, { namespace: bucketId });
    }

    /** Remove a bucket's catalogue. */
    async destroy(bucketId: Identifier<"bucket">): Promise<void> {
        await this.#databases.drop(bucketId);
    }
}
