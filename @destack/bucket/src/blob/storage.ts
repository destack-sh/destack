import { createHash } from "node:crypto";
import type { Environment } from "@destack/environment";
import {
    BlobPack,
    type BlobBody,
    type BlobPlacement,
    type BlobStorage,
    type BlobWrite,
} from "@destack/resource";
import { ResourceError } from "@destack/resource/error";
import { Digest, present, Uuid } from "@destack/schema";
import {
    type Bucket,
    type BucketFile,
    type MultipartOptions,
    type UploadedPart,
    MAX_BATCH_FILES,
} from "../bucket/index.ts";
import { BucketError } from "../error/index.ts";

/** The bytes of each part of a blob written in parts: 5 MiB, the S3 and R2 minimum. */
const PART_BYTES = 5 * 1024 * 1024;

/** The milliseconds in a day. */
const DAY_MILLISECONDS = 86_400_000;

/** The bucket prefix of locked packs, below which each lock class has a prefix of its own. */
const LOCKED_PREFIX = "locked/";

/** A locked pack's name: its class of days, then a whole UUID, unlike any plain pack's. */
const LOCKED_PACK = /^pack-(\d+)d-[0-9a-f]{8}-[0-9a-f]{4}-/u;

/** How a bucket locks packs: each file until a moment, or by a prefix rule per class of days. */
export type BucketLocking =
    | {
          /** The bucket locks each file until a moment, as S3 Object Lock does. */
          readonly kind: "file";
      }
    | {
          /** The bucket locks the files below each class's prefix by age, as R2 lock rules do. */
          readonly kind: "prefix";
          /** The classes, in days, each locking that long after upload below `locked/<days>d/`. */
          readonly days: readonly number[];
      };

/** Blobs in packs, files of any bucket below a prefix, such as an R2 or S3 bucket's. */
export class BucketBlobStorage implements BlobStorage {
    /** The region's bucket. */
    readonly #files: Bucket;
    /** The prefix of the bucket's packs, such as `bucket-…/`. */
    readonly #prefix: string;
    /** The randomness naming fresh packs, and the clock choosing a locked pack's class. */
    readonly #environment: Pick<Environment, "clock" | "random">;
    /** How the bucket locks packs. */
    readonly #locking: BucketLocking;

    /** Store a bucket's blobs below a prefix of the region's bucket, locked as the bucket locks. */
    constructor(
        files: Bucket,
        prefix: string,
        environment: Pick<Environment, "clock" | "random">,
        locking: BucketLocking,
    ) {
        // set the fields
        this.#files = files;
        this.#prefix = prefix;
        this.#environment = environment;
        this.#locking = locking;
    }

    /** Store the bodies in order, a pack per group, locked at least until a moment if given. */
    async write(bodies: readonly BlobBody[], lockedUntil: number | null): Promise<BlobWrite> {
        // write a pack per group, in order, collecting when each one's lock ends
        const placements: BlobPlacement[] = [];
        const ends: number[] = [];
        for (const group of BlobPack.groups(bodies)) {
            const written = await this.#writePack(group, lockedUntil);
            placements.push(...written.placements);
            if (written.lockedUntil !== null) {
                ends.push(written.lockedUntil);
            }
        }

        return {
            placements,
            lockedUntil: lockedUntil === null ? null : Math.max(lockedUntil, ...ends),
        };
    }

    /** Store the bodies in one pack, uploaded in parts straight to its key, each body verified. */
    async #writePack(bodies: readonly BlobBody[], lockedUntil: number | null): Promise<BlobWrite> {
        // leave a lone blob of known digest stored before, and lock a locked pack as the bucket locks
        const pack = BlobPack.key(bodies, () => this.#fresh(lockedUntil), lockedUntil);
        const isFileLocked = lockedUntil !== null && this.#locking.kind === "file";
        const locked = isFileLocked ? { retainUntil: new Date(lockedUntil) } : {};
        const key = this.#key(pack);
        const [only] = bodies;
        const known =
            bodies.length === 1 && only?.digest !== undefined && only.size !== undefined
                ? { digest: only.digest, size: only.size }
                : undefined;
        if (bodies.length === 0) {
            return { placements: [], lockedUntil };
        } else if (known !== undefined && (await this.#files.head(key)) !== null) {
            return { placements: BlobPack.place(pack, [known]), lockedUntil };
        }

        // read up to two parts to tell a pack of one part from a longer one, placing each blob read
        const blobs: { readonly digest: Digest; readonly size: number }[] = [];
        const parts = partsOf(verifiedBodies(bodies, (blob) => blobs.push(blob)));
        const first = await parts.next();
        const second = await parts.next();

        // store a pack of one part at once, a lone blob of known digest under its checksum
        let file: BucketFile;
        if (first.done === true || second.done === true) {
            const bytes = first.done === true ? new Uint8Array() : first.value;
            file = await this.#files.put(key, bytes, {
                ...locked,
                ...(known === undefined ? {} : { sha256: known.digest }),
            });
        }
        // upload a longer pack in parts
        else {
            file = await this.#upload(key, resumed([first.value, second.value], parts), locked);
        }

        // end a pack's class lock its days after the bucket's upload time
        const days = BucketBlobStorage.#days(pack);
        const end =
            days === undefined ? lockedUntil : file.uploaded.getTime() + days * DAY_MILLISECONDS;

        return { placements: BlobPack.place(pack, blobs), lockedUntil: end };
    }

    /** Read a range of a pack's bytes. */
    async *slice(pack: string, offset: number, length: number): AsyncIterable<Uint8Array> {
        const file = await this.#files.get(this.#key(pack), { range: { offset, length } });
        yield* present(file, pack).body;
    }

    /** Delete a pack, refusing it while the bucket's lock on it lasts. */
    async delete(pack: string): Promise<void> {
        const key = this.#key(pack);
        try {
            await this.#files.delete(key);
        } catch (error) {
            // refuse a pack the bucket keeps locked, reading its lock from the file
            const file = BucketError.is(error, "ACCESS_DENIED")
                ? await this.#files.head(key)
                : null;
            if (file?.retainUntil !== undefined) {
                throw ResourceError.of(
                    "DELETION_DENIED",
                    `pack '${pack}' is forbidden: locked until '${file.retainUntil.toISOString()}'`,
                    { cause: error },
                );
            }
            throw error;
        }
    }

    /** List the packs directly below the prefix, which excludes class locked packs. */
    async *packs(): AsyncIterable<string> {
        for await (const keys of this.#pages(this.#prefix, "/")) {
            for (const key of keys) {
                const name = key.slice(this.#prefix.length);
                if (BlobPack.isKey(name)) {
                    yield name;
                }
            }
        }
    }

    /** Clean up after interrupted writes, whose multipart uploads the bucket's lifecycle aborts. */
    async clean(): Promise<void> {}

    /** Delete every file below the prefix, such as when the bucket is destroyed. */
    async clear(): Promise<void> {
        for await (const keys of this.#pages(this.#prefix)) {
            await this.#files.delete(keys);
        }
    }

    /** Upload a body in parts of one size under a key, skipping an empty last part. */
    async #upload(
        key: string,
        parts: AsyncIterable<Uint8Array<ArrayBuffer>>,
        options: MultipartOptions,
    ): Promise<BucketFile> {
        const upload = await this.#files.createMultipartUpload(key, options);
        try {
            const uploaded: UploadedPart[] = [];
            for await (const part of parts) {
                if (part.byteLength > 0) {
                    uploaded.push(await upload.uploadPart(uploaded.length + 1, part));
                }
            }
            return await upload.complete(uploaded);
        } catch (error) {
            // abort the upload, keeping the failure beside a failure to abort
            try {
                await upload.abort();
            } catch (cleanup) {
                throw new AggregateError([error, cleanup], "pack upload and abort failed", {
                    cause: cleanup,
                });
            }
            throw error;
        }
    }

    /** List the keys below a prefix a page at a time. */
    async *#pages(prefix: string, delimiter?: string): AsyncIterable<string[]> {
        let cursor: string | undefined;
        do {
            const page = await this.#files.list({
                prefix,
                limit: MAX_BATCH_FILES,
                ...(delimiter === undefined ? {} : { delimiter }),
                ...(cursor === undefined ? {} : { cursor }),
            });
            if (page.files.length > 0) {
                yield page.files.map((file) => file.key);
            }
            cursor = page.cursor;
        } while (cursor !== undefined);
    }

    /** Name a fresh pack: a locked one under a bucket with prefix locks by its class too. */
    #fresh(lockedUntil: number | null): string {
        // name an unlocked pack, or one the bucket locks per file
        const uuid = Uuid.v4(this.#environment.random);
        const locking = this.#locking;
        if (lockedUntil === null || locking.kind === "file") {
            return uuid;
        }

        // take the shortest class locking past the moment, refusing a moment past every class
        const remaining = lockedUntil - this.#environment.clock.now();
        const covering = locking.days.filter((days) => days * DAY_MILLISECONDS >= remaining);
        if (covering.length === 0) {
            throw BucketError.of(
                "ARGUMENT_INVALID",
                `lock until '${new Date(lockedUntil).toISOString()}' is invalid: past every lock class`,
            );
        }

        return `${Math.min(...covering)}d-${uuid}`;
    }

    /** Name a pack's file: a locked one below its class's prefix, else below the prefix. */
    #key(pack: string): string {
        // refuse a name that is no pack's
        if (!BlobPack.isKey(pack)) {
            throw BucketError.of(
                "ARGUMENT_INVALID",
                `pack key '${pack}' is invalid: not a pack key`,
            );
        }

        // place a pack of a lock class below its class's prefix
        const days = BucketBlobStorage.#days(pack);

        return days === undefined
            ? `${this.#prefix}${pack}`
            : `${LOCKED_PREFIX}${String(days)}d/${this.#prefix}${pack}`;
    }

    /** Read the lock class of a pack's name, in days, if any. */
    static #days(pack: string): number | undefined {
        const days = LOCKED_PACK.exec(pack)?.[1];

        return days === undefined ? undefined : Number(days);
    }
}

/** Pass on bodies' bytes in order, digesting and counting each, refusing an unexpected one. */
async function* verifiedBodies(
    bodies: readonly BlobBody[],
    placed: (blob: { readonly digest: Digest; readonly size: number }) => void,
): AsyncIterable<Uint8Array> {
    for (const body of bodies) {
        // hash and count the body's chunks on the way
        const hash = createHash("sha256");
        let size = 0;
        for await (const chunk of body.body) {
            hash.update(chunk);
            size += chunk.byteLength;
            yield chunk;
        }

        // refuse bytes unlike the expected digest or size, and report the placed blob
        const digest = Digest.parse(hash.digest("hex"));
        BlobPack.verify(body, digest, size);
        placed({ digest, size });
    }
}

/** Split a body into parts of one size and a last shorter or empty one. */
async function* partsOf(
    body: AsyncIterable<Uint8Array>,
): AsyncGenerator<Uint8Array<ArrayBuffer>, void> {
    // buffer chunks until they fill a part
    let buffered: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of body) {
        // pass on each full part
        let rest = chunk;
        while (size + rest.byteLength >= PART_BYTES) {
            const taken = PART_BYTES - size;
            buffered.push(rest.subarray(0, taken));
            yield joined(buffered, PART_BYTES);
            buffered = [];
            size = 0;
            rest = rest.subarray(taken);
        }

        // buffer the rest for the next part
        if (rest.byteLength > 0) {
            buffered.push(rest);
            size += rest.byteLength;
        }
    }
    yield joined(buffered, size);
}

/** Pass on the parts read so far, then the rest. */
async function* resumed(
    read: readonly Uint8Array<ArrayBuffer>[],
    rest: AsyncGenerator<Uint8Array<ArrayBuffer>, void>,
): AsyncIterable<Uint8Array<ArrayBuffer>> {
    yield* read;
    yield* rest;
}

/** Join chunks into one array of their total size. */
function joined(chunks: readonly Uint8Array[], size: number): Uint8Array<ArrayBuffer> {
    // copy each chunk after the one before
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }

    return bytes;
}
