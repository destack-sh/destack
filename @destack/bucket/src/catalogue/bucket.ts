import { Uuid } from "@destack/schema";
import { and, gt, inArray, Order, sum } from "@destack/db";
import type {
    BucketBody,
    BucketGetOptions,
    BucketListOptions,
    BucketListing,
    BucketPutOptions,
    MultipartOptions,
} from "../bucket/index.ts";
import {
    BucketFile,
    BucketFileBody,
    StorageClass,
    BucketKey,
    BucketRange,
    BucketCondition,
    MAX_BATCH_FILES,
} from "../bucket/index.ts";
import type {
    BucketCopyOptions,
    S3Bucket,
    S3MultipartUpload,
    UploadListing,
    UploadListOptions,
} from "../s3/bucket.ts";
import { BucketError, preconditionFailed } from "../error/index.ts";
import { file, segment } from "./stack/index.ts";
import { Content } from "./content.ts";
import { ContentReader } from "./reader.ts";
import { CatalogueMultipartUpload } from "./multipart.ts";
import { type Catalogue, CatalogueStorage } from "./storage.ts";
import { CatalogueFile } from "./file.ts";
import { CustomerKey } from "./encryption.ts";
import type { CatalogueHandle } from "./snapshot.ts";

/** Persistent file storage: a catalogue of files in its host's database over their blob store. */
export class CatalogueBucket implements S3Bucket, AsyncDisposable {
    /** The host's open storage. */
    readonly #storage: CatalogueStorage;

    /** Retain the opened catalogue and blobs. */
    protected constructor(storage: CatalogueStorage) {
        this.#storage = storage;
    }

    /** Keep a bucket over a catalogue its host opened, closing the catalogue with the bucket. */
    static create(catalogue: Catalogue): CatalogueBucket {
        return new CatalogueBucket(new CatalogueStorage(catalogue));
    }

    /** Share the catalogue and the bucket's blobs for copying the bucket between hosts. */
    database(): CatalogueHandle {
        const storage = this.#storage;

        return {
            get database() {
                return storage.database;
            },
            get tables() {
                return storage.tables;
            },
            get blobs() {
                return storage.blobs;
            },
            provider: storage.provider,
            environment: storage.environment,
            migrate: (beside) => storage.migrate(beside),
            close: async () => {},
        };
    }

    /** Count the bytes of the published files. */
    async bytes(): Promise<number> {
        const [row] = await this.#storage.database.select({ bytes: sum(file.size) }).from(file);

        return Number(row?.bytes ?? 0);
    }

    /** Read the current metadata. */
    head(key: string): Promise<BucketFile | null> {
        return this.#storage.trace("head", { "destack.bucket.key": key }, async () => {
            BucketKey.check(key);
            const entry = await this.#storage.exclusive(() => this.#storage.entry(key));

            return entry ? CatalogueFile.describe(entry) : null;
        });
    }

    /** Open the immutable contents the catalogue selects, refusing a failed precondition. */
    get(key: string, options: BucketGetOptions = {}): Promise<BucketFileBody | null> {
        return this.#storage.trace("get", { "destack.bucket.key": key }, () =>
            this.#get(key, options),
        );
    }

    /** Open a file's selected bytes under its preconditions and customer key. */
    async #get(key: string, options: BucketGetOptions): Promise<BucketFileBody | null> {
        // validate the requested key, customer key and byte selection before entering the catalogue lock
        BucketKey.check(key);
        const customerKey = await CustomerKey.read(options.ssecKey);
        if (options.range) {
            BucketRange.check(options.range);
        }

        return await this.#storage.exclusive(async () => {
            // require the file's customer key, then evaluate preconditions against the current file
            const entry = await this.#storage.entry(key);
            if (!entry) {
                return null;
            }
            CustomerKey.require(customerKey, entry.ssecKeyMd5);
            const current = CatalogueFile.describe(entry);
            if (!BucketCondition.matches(current, options.onlyIf)) {
                throw preconditionFailed(current);
            }

            // read the selected bytes, cancelling the read when the body cannot take it
            const range = options.range
                ? BucketRange.resolve(entry.size, options.range)
                : undefined;
            const reader = await this.#reader(entry, range, customerKey);
            try {
                return new BucketFileBody(current, reader.stream, range);
            } catch (error) {
                try {
                    await reader.stream.cancel();
                } catch (cleanup) {
                    throw new AggregateError(
                        [error, cleanup],
                        "file read and cancellation failed",
                        {
                            cause: cleanup,
                        },
                    );
                }
                throw error;
            }
        });
    }

    /** Read a range of an entry's bytes. */
    async #reader(
        entry: CatalogueFile,
        range: { readonly offset: number; readonly length: number } | undefined,
        customerKey: CustomerKey | undefined,
    ): Promise<ContentReader> {
        // read the segments, whose blobs a collection deletes only a grace after their last reference
        const segments = await this.#storage.segments(entry.version);

        return new ContentReader(
            this.#storage.blobs,
            segments,
            range?.offset ?? 0,
            range?.length ?? entry.size,
            customerKey,
        );
    }

    /** Write immutable contents, then atomically publish their catalogue entry. */
    put(key: string, body: BucketBody | null, options: BucketPutOptions = {}): Promise<BucketFile> {
        return this.#storage.trace("put", { "destack.bucket.key": key }, () => {
            // refuse a lock not ahead, then write
            BucketFile.checkRetainUntil(options.retainUntil, this.#storage.environment.clock.now());

            return this.#write(key, body, options);
        });
    }

    /** Write a file with the entity tag, version and upload time another bucket gave it. */
    restore(
        key: string,
        body: BucketBody | null,
        stored: Pick<BucketFile, "etag" | "version" | "uploaded"> &
            Omit<BucketPutOptions, "onlyIf">,
    ): Promise<BucketFile> {
        const { etag, version, uploaded, ...options } = stored;

        return this.#storage.trace("restore", { "destack.bucket.key": key }, () =>
            this.#write(key, body, options, { etag, version, uploaded }),
        );
    }

    /** Fetch a file from a URL with the identity another bucket gave it. */
    fetch(
        url: string,
        source: Pick<BucketFile, "key" | "etag" | "version" | "uploaded"> &
            Omit<BucketPutOptions, "onlyIf">,
    ): Promise<void> {
        return this.#storage.trace("fetch", { "destack.bucket.key": source.key }, () =>
            this.#fetch(url, source),
        );
    }

    /** Stream a file from its source unless the bucket has the same version. */
    async #fetch(
        url: string,
        source: Pick<BucketFile, "key" | "etag" | "version" | "uploaded"> &
            Omit<BucketPutOptions, "onlyIf">,
    ): Promise<void> {
        // skip a file the bucket has at the same version
        const { key, ...identity } = source;
        const present = await this.head(key);
        if (present?.etag === source.etag && present.version === source.version) {
            return;
        }

        // stream the file from its source
        const response = await this.#storage.environment.network.fetch(new Request(url));
        if (!response.ok) {
            throw BucketError.of(
                "SOURCE_UNREACHABLE",
                `could not fetch file '${key}' from its source: HTTP ${response.status}`,
            );
        }
        await this.restore(key, response.body, identity);
    }

    /** List the keys in a range, by UTF-8 bytes as listings sort them. */
    async keys(range: { readonly after?: string; readonly last?: string }): Promise<string[]> {
        // list pages after the first key until one passes the last
        const { after, last } = range;
        const keys: string[] = [];
        let cursor: string | undefined;
        let isPast = false;
        do {
            const page = await this.list({
                ...(cursor === undefined ? {} : { cursor }),
                ...(after === undefined ? {} : { startAfter: after }),
            });
            keys.push(...page.files.map((listed) => listed.key));
            cursor = page.cursor;
            const final = keys.at(-1);
            isPast = last !== undefined && final !== undefined && isAfter(final, last);
        } while (cursor !== undefined && !isPast);

        return last === undefined ? keys : keys.filter((key) => !isAfter(key, last));
    }

    /** Write immutable contents, then publish their catalogue entry. */
    async #write(
        key: string,
        body: BucketBody | null,
        options: BucketPutOptions,
        identity?: Pick<BucketFile, "etag" | "version" | "uploaded">,
    ): Promise<BucketFile> {
        // retain the storage while writing unpublished content
        BucketKey.check(key);
        const customerKey = await CustomerKey.read(options.ssecKey);
        const storageClass = StorageClass.read(options.storageClass ?? "Standard");
        await this.#storage.beginWrite();
        try {
            const content = await Content.write(this.#storage, body, options, customerKey);

            // describe the file its blob becomes
            const segments = [{ blob: content.blob, nonce: content.nonce, size: content.size }];
            const entry = {
                ...CatalogueBucket.#entryOf(
                    key,
                    content,
                    options,
                    identity,
                    this.#storage.environment.clock.now(),
                ),
                storageClass,
                ssecKeyMd5: customerKey?.md5 ?? null,
            };

            // replace the catalogue entry only when its precondition still matches
            return await this.#storage.exclusive(async () => {
                // check the precondition against the current entry
                const previous = await this.#storage.entry(key);
                const current = previous ? CatalogueFile.describe(previous) : null;
                if (!BucketCondition.matches(current, options.onlyIf)) {
                    throw preconditionFailed(current);
                }

                // atomically publish the new immutable file, which retires the previous blobs
                await this.#storage.database.transaction((transaction) =>
                    this.#storage.publish(entry, segments, transaction),
                );

                return CatalogueFile.describe(entry);
            });
        } finally {
            // release the writer, a failed upload's blob collected once its write's lease ends
            this.#storage.endWrite();
        }
    }

    /** Describe the catalogue entry of written content, under its own or a restored identity. */
    static #entryOf(
        key: string,
        content: Content,
        options: BucketPutOptions,
        identity: Pick<BucketFile, "etag" | "version" | "uploaded"> | undefined,
        now: number,
    ) {
        return {
            key,
            version: identity?.version ?? content.version,
            etag: identity?.etag ?? content.etag,
            digest: content.digest,
            size: content.size,
            uploaded: identity?.uploaded.getTime() ?? now,
            httpMetadata: CatalogueFile.encodeHttpMetadata(options.httpMetadata ?? {}),
            customMetadata: options.customMetadata ?? {},
            retainUntil: options.retainUntil?.getTime() ?? null,
        };
    }

    /** Publish a new version of the destination that shares the source's immutable content. */
    copy(
        source: string,
        destination: string,
        options: BucketCopyOptions = {},
    ): Promise<BucketFile> {
        return this.#storage.trace("copy", { "destack.bucket.key": destination }, () =>
            this.#copy(source, destination, options),
        );
    }

    /** Publish the destination over the source's segments under the source's preconditions. */
    async #copy(
        source: string,
        destination: string,
        options: BucketCopyOptions,
    ): Promise<BucketFile> {
        // validate both keys and the storage class before entering the catalogue lock
        BucketKey.check(source);
        BucketKey.check(destination);
        const storageClass = StorageClass.read(options.storageClass ?? "Standard");

        return await this.#storage.exclusive(async () => {
            // require an unfenced bucket, the source and its preconditions
            this.#storage.checkWritable();
            const entry = await this.#storage.entry(source);
            if (!entry) {
                throw BucketError.of("KEY_NOT_FOUND", `source file '${source}' not found`);
            }
            const current = CatalogueFile.describe(entry);
            if (!BucketCondition.matches(current, options.onlyIf)) {
                throw preconditionFailed(current);
            }

            // describe the copy with the source's metadata unless the caller replaces it
            const copied = {
                ...entry,
                key: destination,
                version: Uuid.v7(this.#storage.environment),
                uploaded: this.#storage.environment.clock.now(),
                httpMetadata:
                    options.httpMetadata === undefined
                        ? entry.httpMetadata
                        : CatalogueFile.encodeHttpMetadata(options.httpMetadata),
                customMetadata: options.customMetadata ?? entry.customMetadata,
                storageClass,
            };

            // publish the copy sharing the source's segments, which retires the contents it replaces
            const segments = await this.#storage.segments(entry.version);
            await this.#storage.database.transaction((transaction) =>
                this.#storage.publish(copied, segments, transaction),
            );

            return CatalogueFile.describe(copied);
        });
    }

    /** Remove the current key while retaining contents already opened by readers. */
    delete(key: string | string[]): Promise<void> {
        const attributes = typeof key === "string" ? { "destack.bucket.key": key } : {};

        return this.#storage.trace("delete", attributes, () => this.#delete(key));
    }

    /** Delete up to 1000 unlocked files and their segments in one transaction. */
    async #delete(key: string | string[]): Promise<void> {
        // validate the complete request before deleting any keys
        const keys = typeof key === "string" ? [key] : key;
        if (keys.length > MAX_BATCH_FILES) {
            throw BucketError.of(
                "ARGUMENT_INVALID",
                "delete is invalid: accepts at most 1000 file keys",
            );
        }
        for (const each of keys) {
            BucketKey.check(each);
        }

        // delete the keys under the catalogue lock
        await this.#storage.exclusive(async () => {
            // refuse a fenced bucket
            this.#storage.checkWritable();

            // refuse the whole batch while one of its files is locked
            const locked = await this.#storage.database
                .select({ key: file.key })
                .from(file)
                .where(
                    and(
                        inArray(file.key, keys),
                        gt(file.retainUntil, this.#storage.environment.clock.now()),
                    ),
                );
            if (locked.length > 0) {
                throw BucketError.of(
                    "ACCESS_DENIED",
                    `file '${locked.map((entry) => entry.key).join(", ")}' is forbidden: retained until its lock expires`,
                );
            }

            // delete the files and their segments in one transaction, which retires their blobs
            await this.#storage.database.transaction(async (transaction) => {
                const deleted = await transaction
                    .delete(file)
                    .where(inArray(file.key, keys))
                    .returning({ version: file.version });
                await transaction.delete(segment).where(
                    inArray(
                        segment.version,
                        deleted.map((entry) => entry.version),
                    ),
                );
            });
        });
    }

    /** Delete the retired blobs no row references and no lease covers. */
    collect(): Promise<void> {
        return this.#storage.trace("collect", {}, async () => {
            await this.#storage.blobs.collect();
        });
    }

    /** Delete what interrupted writes left, answering false when writers kept it from finishing. */
    prune(): Promise<boolean> {
        return this.#storage.trace("prune", {}, () => this.#storage.prune());
    }

    /** Refuse new writes while a transfer copies the bucket. */
    fence(): Promise<boolean> {
        return this.#storage.trace("fence", {}, () => this.#storage.fence());
    }

    /** Accept writes again after a fence. */
    lift(): Promise<void> {
        return this.#storage.trace("lift", {}, () => this.#storage.lift());
    }

    /** Refuse a write into a fenced bucket, such as before presigning one. */
    checkWritable(): void {
        this.#storage.checkWritable();
    }

    /** List keys in UTF-8 byte order. */
    list(options: BucketListOptions = {}): Promise<BucketListing> {
        return this.#storage.trace("list", {}, () =>
            this.#storage.exclusive(() => this.#storage.list(options)),
        );
    }

    /** Create a durable multipart upload. */
    createMultipartUpload(key: string, options: MultipartOptions = {}): Promise<S3MultipartUpload> {
        return this.#storage.trace("create_multipart_upload", { "destack.bucket.key": key }, () =>
            CatalogueMultipartUpload.create(this.#storage, this, key, options),
        );
    }

    /** Reference an existing multipart upload. */
    resumeMultipartUpload(key: string, uploadId: string): S3MultipartUpload {
        return new CatalogueMultipartUpload(this.#storage, this, key, uploadId);
    }

    /** List active uploads in key and upload identifier order. */
    listUploads(options: UploadListOptions = {}): Promise<UploadListing> {
        return this.#storage.trace("list_uploads", {}, () =>
            CatalogueMultipartUpload.list(this.#storage, options),
        );
    }

    /** Close the catalogue, rejecting while readers or writers have blobs open. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#storage[Symbol.asyncDispose]();
    }
}

/** Report whether a key sorts after another by UTF-8 bytes, as listings sort them. */
function isAfter(key: string, other: string): boolean {
    return Order.codePoints(key, other) > 0;
}
