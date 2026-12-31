import { ChunkReader, type Environment } from "@destack/environment";
import { and, asc, combine, count, eq, gt, inArray, lte } from "../sql/operator.ts";
import { sql, type SQL } from "../sql/sql.ts";
import { Column } from "../table/column.ts";
import { DatabaseError } from "../error/error.ts";
import { Table, TABLE } from "../table/table.ts";
import { Condition } from "../query/condition.ts";
import { columnDigests } from "../query/statement.ts";
import type { DatabaseConnection } from "../database/connection.ts";
import { readBlobStates } from "../migration/state.ts";
import type { BlobEntry, BlobPlacement, BlobStorage, ContentStore } from "@destack/resource";
import {
    canonicalize,
    Digest,
    type DigestCrypto,
    type JsonValue,
    nth,
    Ordinal,
    present,
    schema,
} from "@destack/schema";
import type { Controller } from "../control/control.ts";
import { blobPackTable, blobTable } from "./table.ts";
import { Now } from "../query/now.ts";

/** How long a store leases what it writes for a row to reference, by default: half an hour. */
const LEASE_MILLISECONDS = 30 * 60_000;

/** How long an unreferenced blob stays before deletion: an hour, so reads in flight finish. */
const GRACE_MILLISECONDS = 60 * 60_000;

/** The bytes a fetch gathers into one pack: 64 MiB, about 13 of R2's 5 MiB parts. */
const PACK_BYTES = 64 * 1024 * 1024;

/** The bytes of missing blobs `#put` opens ahead: 2 MiB, plus at most one file over that. */
const PREFETCH_BYTES = 2 * 1024 * 1024;

/** The missing blobs `#put` opens ahead of the pack writer at once, under open-file limits. */
const PREFETCH_COUNT = 64;

/** The bytes of scattered blobs a batch reads ahead: 8 MiB, a sixteenth of a Worker's 128 MB. */
const AHEAD_BYTES = 8 * 1024 * 1024;

/** The gap a read spans between blobs: 64 KiB, about 1 ms of a stream against 30 ms for a read. */
const GAP_BYTES = 64 * 1024;

/** The packs' ranges a batch reads at once: six, the connections of one Worker request. */
const RANGE_READS = 6;

/** The digests one statement binds: 500, far under SQLite's 32,766 parameters. */
const BATCH_DIGESTS = 500;

/** A row of one blob, as a raw statement answers it. */
const DigestRow = schema.object({ digest: Digest });

/** A blob column with its table. */
interface BlobColumn {
    /** The table. */
    readonly table: Table;
    /** The column. */
    readonly column: Column;
}

/** The digests a blob column references. */
interface BlobReference {
    /** The table of the column. */
    readonly table: Table;
    /** The digest. */
    readonly digest: SQL;
    /** What the digest is selected from beside the table. */
    readonly from: SQL;
    /** Which rows reference it. */
    readonly where: SQL;
}

/** The storage, database and environment of a partition's blob store. */
export interface BlobStoreOptions<Storage extends BlobStorage = BlobStorage> {
    /** The storage of the blobs' packs. */
    readonly storage: Storage;
    /** The partition's database, which declares the blob tables beside its own. */
    readonly database: DatabaseConnection;
    /** The clock leases end on. */
    readonly environment: Pick<Environment, "clock">;
    /** How long a write's lease lasts for a row to reference it, half an hour by default. */
    readonly leaseMilliseconds?: number;
    /** How long unreferenced blobs and packs wait before deletion, an hour by default. */
    readonly graceMilliseconds?: number;
}

/** How long a put leases its blobs, and whether their packs lock as long. */
export interface BlobLease {
    /** When the lease ends, in UTC epoch milliseconds. */
    readonly until: number;
    /** Whether the blobs' packs lock until then, refusing any deletion before. */
    readonly isLocked: boolean;
}

/** A blob to store: its digest, its size, and how to read its bytes once the store lacks it. */
export interface BlobUpload {
    /** The blob's digest. */
    readonly digest: Digest;
    /** Its size in bytes. */
    readonly size: number;
    /** Read its bytes. */
    readonly open: () => Promise<AsyncIterable<Uint8Array>>;
}

/** How blobs to store are made. */
export const BlobUpload = {
    /** Take some bytes as an upload. */
    async bytes(bytes: Uint8Array<ArrayBuffer>, crypto: DigestCrypto): Promise<BlobUpload> {
        const digest = await Digest.of(bytes, crypto);

        return { digest, size: bytes.byteLength, open: async () => chunks(bytes) };
    },

    /** Take a JSON value's canonical form as an upload, as `BlobStore.writeJson` stores it. */
    json(value: JsonValue, crypto: DigestCrypto): Promise<BlobUpload> {
        return BlobUpload.bytes(new TextEncoder().encode(canonicalize(value)), crypto);
    },
};

/** A partition's blobs in packs, each alive while a row's blob column or a lease references it. */
export class BlobStore<Storage extends BlobStorage = BlobStorage> implements ContentStore {
    /** The storage of the blobs' packs. */
    readonly storage: Storage;
    /** The partition's database, with the row of each blob. */
    readonly database: DatabaseConnection;
    /** The clock leases end on. */
    readonly environment: Pick<Environment, "clock">;
    /** How long a write's lease lasts, in milliseconds. */
    readonly leaseMilliseconds: number;
    /** How long unreferenced blobs and packs wait before deletion, in milliseconds. */
    readonly graceMilliseconds: number;
    /** The bytes of blobs read and written, by database and direction. */
    readonly #io;

    /** Store a partition's blobs in a storage, indexed and referenced from its database. */
    constructor(options: BlobStoreOptions<Storage>) {
        // store the storage, database, environment, lease and grace lengths
        this.storage = options.storage;
        this.database = options.database;
        this.environment = options.environment;
        this.leaseMilliseconds = options.leaseMilliseconds ?? LEASE_MILLISECONDS;
        this.graceMilliseconds = options.graceMilliseconds ?? GRACE_MILLISECONDS;

        // count the bytes the store moves
        this.#io = options.database.state.scope.metric.counter("destack.blob.io", {
            unit: "By",
            attributes: {
                "db.namespace": [options.database.state.name],
                "destack.blob.io.direction": ["read", "write"],
            },
        });
    }

    /** Run a blob verb in its span, recording its duration. */
    #trace<Value>(
        verb: "put" | "write" | "fetch" | "collect",
        run: () => Promise<Value>,
    ): Promise<Value> {
        const attributes = { "db.namespace": this.database.state.name };

        return this.database.state.scope.span(`destack.blob.${verb}`, attributes, run, {
            duration: { attributes },
        });
    }

    /** Count the bytes of blobs read or written. */
    #count(direction: "read" | "write", bytes: number): void {
        this.#io.add(bytes, {
            "db.namespace": this.database.state.name,
            "destack.blob.io.direction": direction,
        });
    }

    /** Lease the stored blobs for a row to reference, and store the missing ones in one pack. */
    put(
        uploads: readonly BlobUpload[],
        lease: BlobLease = { until: this.#leaseEnd(), isLocked: false },
    ): Promise<void> {
        return this.#trace("put", () => this.#put(uploads, lease));
    }

    /** Lease the stored blobs and store the missing ones in one pack. */
    async #put(uploads: readonly BlobUpload[], lease: BlobLease): Promise<void> {
        // lease the stored blobs, under a locked lease only those in packs kept as long
        const unique = [...new Map(uploads.map((upload) => [upload.digest, upload])).values()];
        const digests = unique.map((upload) => upload.digest);
        const leased = lease.isLocked
            ? await this.#leaseLocked(digests, lease.until)
            : await this.lease(digests, lease.until);

        // store the missing ones in one pack, reading ahead in write order
        const missing = unique.filter((upload) => !leased.has(upload.digest));
        if (missing.length > 0) {
            const window = new Map<number, Promise<AsyncIterable<Uint8Array>>>();
            const pending = missing.entries();
            let windowBytes = 0;
            const fill = (): void => {
                while (window.size < PREFETCH_COUNT && windowBytes < PREFETCH_BYTES) {
                    const { value: next } = pending.next();
                    if (next === undefined) {
                        return;
                    }
                    const [index, upload] = next;
                    const body = Promise.resolve().then(() => upload.open());
                    void body.catch(() => undefined);
                    window.set(index, body);
                    windowBytes += upload.size;
                }
            };
            const entries: BlobEntry[] = missing.map(({ digest, size }, index) => ({
                digest,
                size,
                body: (async function* () {
                    // keep the read-ahead window full in write order
                    fill();
                    const body = present(window.get(index), `blob ${digest} in read-ahead window`);
                    window.delete(index);
                    windowBytes -= size;
                    yield* await body;
                })(),
            }));
            const lockedUntil = lease.isLocked ? lease.until : null;
            try {
                const written = await this.storage.write(entries, lockedUntil);
                const until = lease.isLocked
                    ? present(written.lockedUntil, "the locked write's lock end")
                    : lease.until;
                await this.record(written.placements, { ...lease, until });
            } finally {
                // close any bodies still open in the window on success or failure
                await Promise.allSettled(
                    [...window.values()].map(async (body) => {
                        const iterable = await body;
                        await iterable[Symbol.asyncIterator]().return?.();
                    }),
                );
            }
        }
    }

    /** Lease the blobs in packs kept at least until a moment. */
    async #leaseLocked(digests: readonly Digest[], until: number): Promise<Set<Digest>> {
        // lease each batch in one transaction, leaving a later lease
        const leased = new Set<Digest>();
        await this.database.transaction(async (transaction) => {
            for (let start = 0; start < digests.length; start += BATCH_DIGESTS) {
                const batch = [...new Set(digests.slice(start, start + BATCH_DIGESTS))];
                const rows = await transaction
                    .update(blobTable)
                    .set({
                        leasedUntil: BlobStore.#later(blobTable.leasedUntil, until),
                        isRetired: false,
                        freedAt: null,
                        collectAt: BlobStore.#later(blobTable.leasedUntil, until),
                    })
                    .where(
                        sql`${inArray(blobTable.digest, batch)} AND ${blobTable.pack} IN (
                            SELECT ${blobPackTable.pack} FROM ${blobPackTable}
                            WHERE ${blobPackTable.until} >= ${until})`,
                    )
                    .returning({ digest: blobTable.digest });
                for (const { digest } of rows) {
                    leased.add(digest);
                }
            }
        });

        return leased;
    }

    /** Read when a lease taken now ends. */
    #leaseEnd(): number {
        return this.environment.clock.now() + this.leaseMilliseconds;
    }

    /** Stream bytes into a blob before a row refers to it, refusing an unexpected digest. */
    write(body: AsyncIterable<Uint8Array>, expected?: Digest): Promise<Digest> {
        return this.#trace("write", () => this.#write(body, expected));
    }

    /** Store streamed bytes and lease their blob, refusing an unexpected digest. */
    async #write(body: AsyncIterable<Uint8Array>, expected?: Digest): Promise<Digest> {
        // store them, then record where they lie under a lease
        const lease = { until: this.#leaseEnd(), isLocked: false };
        const { placements } = await this.storage.write(
            [expected === undefined ? { body } : { body, digest: expected }],
            null,
        );
        await this.record(placements, lease);

        return present(placements[0], "the written blob's placement").digest;
    }

    /** Read a blob's bytes. */
    read(digest: Digest): AsyncIterable<Uint8Array> {
        return this.slice(digest, 0, Number.POSITIVE_INFINITY);
    }

    /** Place some blobs once, to read them while a transaction has the database. */
    async reader(digests: readonly Digest[]): Promise<Pick<ContentStore, "read">> {
        const placements = new Map(
            (await this.placements(digests)).map((placement) => [placement.digest, placement]),
        );

        return {
            read: (digest) => {
                const placement = present(placements.get(digest), `blob ${digest}`);

                return this.slicePlaced(placement, 0, placement.size);
            },
        };
    }

    /** Read a range of a blob's bytes from its pack. */
    async *slice(digest: Digest, offset: number, length: number): AsyncIterable<Uint8Array> {
        const placement = present((await this.placements([digest]))[0], `blob ${digest}`);
        yield* this.slicePlaced(placement, offset, length);
    }

    /** Read a range of a placed blob's bytes from its pack. */
    async *slicePlaced(
        placement: BlobPlacement,
        offset: number,
        length: number,
    ): AsyncIterable<Uint8Array> {
        // reject negative or non-finite slice bounds that would read outside the blob
        if (!Number.isFinite(offset) || offset < 0 || Number.isNaN(length) || length < 0) {
            throw new RangeError(`blob slice range is invalid: offset ${offset}, length ${length}`);
        }

        // read the range from its pack
        const end = Math.min(placement.size, offset + length);
        const bytes = Math.max(0, end - offset);
        yield* this.#pack(placement.pack, placement.offset + offset, bytes);

        // count the bytes read once the slice is drained
        this.#count("read", bytes);
    }

    /** Read a blob's whole bytes. */
    bytes(digest: Digest): Promise<Uint8Array<ArrayBuffer>> {
        return gathered(this.read(digest));
    }

    /** Read many blobs in order, each body read before the next blob's. */
    async *batch(digests: readonly Digest[]): AsyncIterable<BlobEntry> {
        // place each blob in the given order
        const placements = new Map(
            (await this.placements(digests)).map((placement) => [placement.digest, placement]),
        );
        const ordered = digests.map((digest) => present(placements.get(digest), `blob ${digest}`));

        // stream a lone run, and read scattered blobs a window ahead
        for (const window of BlobStore.#windows(BlobStore.#runs(ordered))) {
            yield* window.length === 1 ? this.#run(nth(window, 0)) : this.#scattered(window.flat());
        }
    }

    /** Stream blobs lying back to back in a pack with one slice, cut into their bodies. */
    async *#run(run: readonly BlobPlacement[]): AsyncIterable<BlobEntry> {
        // open the run from its first blob to its last
        const first = nth(run, 0);
        const last = nth(run, run.length - 1);
        const length = last.offset + last.size - first.offset;
        await using reader = this.#reader(first.pack, first.offset, length);
        for (const { digest, size } of run) {
            // yield the body, then skip what its reader left
            const body = reader.stream(size);
            yield { digest, size, body };
            const drained = body[Symbol.asyncIterator]();
            while ((await drained.next()).done !== true) {
                // drain what the reader left
            }
        }

        // count the run's bytes read
        this.#count("read", length);
    }

    /** Read a window of scattered blobs ahead, then pass on their bodies in order. */
    async *#scattered(window: readonly BlobPlacement[]): AsyncIterable<BlobEntry> {
        const bodies = await this.#ahead(window);
        for (const { digest, size } of window) {
            yield { digest, size, body: chunks(present(bodies.get(digest), `blob ${digest}`)) };
        }
    }

    /** Read blobs whole, those near each other in a pack with one slice. */
    async #ahead(
        placements: readonly BlobPlacement[],
    ): Promise<Map<Digest, Uint8Array<ArrayBuffer>>> {
        // order the distinct blobs as they lie, and split them at each wide gap
        const unique = new Map(placements.map((placement) => [placement.digest, placement]));
        const lying = [...unique.values()].toSorted(
            (left, right) =>
                Ordinal.compare(left.pack, right.pack) ||
                left.offset - right.offset ||
                left.size - right.size,
        );
        const ranges = BlobStore.#runs(lying, GAP_BYTES).values();

        // read a few ranges at once
        const bodies = new Map<Digest, Uint8Array<ArrayBuffer>>();
        const read = async () => {
            for (const range of ranges) {
                await this.#range(range, bodies);
            }
        };
        await Promise.all(Array.from({ length: RANGE_READS }, read));

        return bodies;
    }

    /** Read a range of blobs with one slice, copying each body out of it. */
    async #range(
        range: readonly BlobPlacement[],
        bodies: Map<Digest, Uint8Array<ArrayBuffer>>,
    ): Promise<void> {
        // open the range from its first blob to its last
        const first = nth(range, 0);
        const last = nth(range, range.length - 1);
        const length = last.offset + last.size - first.offset;
        await using reader = this.#reader(first.pack, first.offset, length);

        // skip the gap before each blob, and copy its bytes, so none retains the slice's chunks
        let { offset } = first;
        for (const placement of range) {
            await reader.read(placement.offset - offset);
            bodies.set(placement.digest, (await reader.read(placement.size)).slice());
            offset = placement.offset + placement.size;
        }

        // count the range's bytes read
        this.#count("read", length);
    }

    /** Read a range of a pack through a cursor, refusing a pack that ends before it. */
    #reader(pack: string, offset: number, length: number): ChunkReader {
        return new ChunkReader(this.#pack(pack, offset, length), () =>
            DatabaseError.of(
                "CONTENT_UNAVAILABLE",
                `pack '${pack}' is unavailable: ends before its blobs`,
            ),
        );
    }

    /** Read a range of a pack, nothing for an empty one, which storages refuse. */
    async *#pack(pack: string, offset: number, length: number): AsyncIterable<Uint8Array> {
        if (length > 0) {
            yield* this.storage.slice(pack, offset, length);
        }
    }

    /** Gather runs into windows of up to the bytes read ahead, a longer run alone. */
    static #windows(runs: readonly BlobPlacement[][]): BlobPlacement[][][] {
        // start a window at each run the previous one has no room for
        const windows: BlobPlacement[][][] = [];
        let bytes = Number.POSITIVE_INFINITY;
        for (const run of runs) {
            const size = run.reduce((sum, placement) => sum + placement.size, 0);
            if (bytes + size > AHEAD_BYTES) {
                windows.push([]);
                bytes = 0;
            }
            nth(windows, windows.length - 1).push(run);
            bytes += size;
        }

        return windows;
    }

    /** Split placements into runs that lie in order in one pack, at most a gap apart. */
    static #runs(placements: readonly BlobPlacement[], gap = 0): BlobPlacement[][] {
        // start a run at each blob that does not follow the previous one
        const runs: BlobPlacement[][] = [];
        let previous: BlobPlacement | undefined;
        for (const placement of placements) {
            // extend the run when the blob starts within the gap after the previous one
            const between =
                previous?.pack === placement.pack
                    ? placement.offset - (previous.offset + previous.size)
                    : -1;
            const isNext = between >= 0 && between <= gap;
            if (isNext) {
                nth(runs, runs.length - 1).push(placement);
            } else {
                runs.push([placement]);
            }
            previous = placement;
        }

        return runs;
    }

    /** Lease some blobs, those this store lacks stored from another store. */
    fetch(digests: readonly Digest[], source: Pick<ContentStore, "batch">): Promise<void> {
        return this.#trace("fetch", () => this.#fetch(digests, source));
    }

    /** Gather the missing blobs among some digests from another store, writing them in packs. */
    async #fetch(digests: readonly Digest[], source: Pick<ContentStore, "batch">): Promise<void> {
        // lease the stored blobs
        const leased = await this.lease(digests);
        const missing = [...new Set(digests).difference(leased)];

        // gather the missing ones in order, writing a pack each time they reach a pack's bytes
        let gathering: BlobEntry[] = [];
        let bytes = 0;
        for await (const entry of source.batch(missing)) {
            gathering.push({ ...entry, body: chunks(await gathered(entry.body)) });
            bytes += entry.size;
            if (bytes >= PACK_BYTES) {
                await this.#writePack(gathering);
                gathering = [];
                bytes = 0;
            }
        }

        // write the rest
        if (gathering.length > 0) {
            await this.#writePack(gathering);
        }
    }

    /** Write blobs as one pack, recorded under a write's lease. */
    async #writePack(entries: readonly BlobEntry[]): Promise<void> {
        const lease = { until: this.#leaseEnd(), isLocked: false };
        await this.record((await this.storage.write(entries, null)).placements, lease);
    }

    /** Count the bytes the store's blobs take, or some of them. */
    async size(digests?: readonly Digest[]): Promise<number> {
        // sum every blob's size, or the given blobs', a batch at a time
        const batches =
            digests === undefined
                ? [undefined]
                : Array.from({ length: Math.ceil(digests.length / BATCH_DIGESTS) }, (_, batch) =>
                      digests.slice(batch * BATCH_DIGESTS, (batch + 1) * BATCH_DIGESTS),
                  );
        let bytes = 0;
        for (const batch of batches) {
            const [total] = await this.database
                .select({ bytes: sql<number | string>`COALESCE(SUM(${blobTable.size}), 0)` })
                .from(blobTable)
                .where(batch === undefined ? undefined : inArray(blobTable.digest, [...batch]));
            bytes += Number(present(total, "the blobs' total").bytes);
        }

        return bytes;
    }

    /** List the digests the store lacks, in the given order. */
    async missing(digests: readonly Digest[]): Promise<Digest[]> {
        const stored = new Set((await this.placements(digests)).map(({ digest }) => digest));

        return digests.filter((digest) => !stored.has(digest));
    }

    /** Put a JSON value's canonical form as a blob before a row refers to it. */
    async writeJson(value: JsonValue): Promise<Digest> {
        // lease its blob once stored, else store it
        const upload = await BlobUpload.json(value, this.database.state.environment.crypto);
        await this.put([upload]);

        return upload.digest;
    }

    /** Read a JSON blob's value, parsed once by the schema its writer wrote it with. */
    async readJson<Value>(digest: Digest, written: schema.Schema<Value>): Promise<Value> {
        const decoded = new TextDecoder().decode(await this.bytes(digest));

        return written.parse(JSON.parse(decoded));
    }

    /** Lease stored blobs until a moment, rescuing retired ones, and return which are stored. */
    async lease(
        digests: readonly Digest[],
        until: number = this.#leaseEnd(),
    ): Promise<Set<Digest>> {
        // lease nothing for no blobs, without a transaction
        const leased = new Set<Digest>();
        if (digests.length === 0) {
            return leased;
        }

        // lease each batch in one transaction
        await this.database.transaction(async (transaction) => {
            for (let start = 0; start < digests.length; start += BATCH_DIGESTS) {
                // lease the batch, leaving a later lease, and take it out of retirement
                const batch = [...new Set(digests.slice(start, start + BATCH_DIGESTS))];
                const rows = await transaction
                    .update(blobTable)
                    .set({
                        leasedUntil: BlobStore.#later(blobTable.leasedUntil, until),
                        isRetired: false,
                        freedAt: null,
                        collectAt: BlobStore.#later(blobTable.leasedUntil, until),
                    })
                    .where(inArray(blobTable.digest, batch))
                    .returning({ digest: blobTable.digest });
                for (const { digest } of rows) {
                    leased.add(digest);
                }
            }
        });

        return leased;
    }

    /** Keep a column's stored moment or a given one, whichever is later. */
    static #later(column: Column, until: number): SQL {
        return sql`CASE WHEN ${column} > ${until} THEN ${column} ELSE ${until} END`;
    }

    /** Retire blobs whose rows went without a mutation retiring them, for a collection to check. */
    async retire(digests: readonly Digest[]): Promise<void> {
        for (let start = 0; start < digests.length; start += BATCH_DIGESTS) {
            const batch = [...new Set(digests.slice(start, start + BATCH_DIGESTS))];
            await this.database
                .update(blobTable)
                .set({ isRetired: true, collectAt: 0 })
                .where(inArray(blobTable.digest, batch));
        }
    }

    /** End the leases of some blobs, at their packs' locks at the latest. */
    async release(digests: readonly Digest[]): Promise<void> {
        const now = this.environment.clock.now();
        for (let start = 0; start < digests.length; start += BATCH_DIGESTS) {
            // end each lease now, or when its pack's lock ends
            const batch = [...new Set(digests.slice(start, start + BATCH_DIGESTS))];
            const until = sql`COALESCE((SELECT ${blobPackTable.until}
                FROM ${blobPackTable} WHERE ${blobPackTable.pack} = ${blobTable.pack}
                AND ${blobPackTable.until} > ${now}), 0)`;
            await this.database
                .update(blobTable)
                .set({
                    leasedUntil: until,
                    isRetired: true,
                    collectAt: until,
                })
                .where(inArray(blobTable.digest, batch));
        }
    }

    /** List the blobs whose live leases fall in the earliest share or end by a moment. */
    async leases(selection: number | { readonly until: number }): Promise<Digest[]> {
        // resolve the cutoff moment from the earliest share of live leases or directly from the caller
        const now = this.environment.clock.now();
        const live = gt(blobTable.leasedUntil, now);
        let until: number;
        if (typeof selection === "object") {
            until = selection.until;
        } else {
            const counted = await this.database
                .select({ count: count() })
                .from(blobTable)
                .where(live);
            const taken = Math.ceil(nth(counted, 0).count * selection);
            if (taken === 0) {
                return [];
            }
            const [last] = await this.database
                .select({ until: blobTable.leasedUntil })
                .from(blobTable)
                .where(live)
                .orderBy(asc(blobTable.leasedUntil))
                .offset(taken - 1)
                .limit(1);
            until = present(last, "lease end").until;
        }

        // take every blob leased until that moment
        const rows = await this.database
            .select({ digest: blobTable.digest })
            .from(blobTable)
            .where(and(live, lte(blobTable.leasedUntil, until)));

        return rows.map(({ digest }) => digest);
    }

    /** Declare the controllers collecting blobs and packs. */
    controllers(): readonly (Controller<typeof blobTable> | Controller<typeof blobPackTable>)[] {
        // retire ended leases, then free and delete unreferenced blobs
        const collect: Controller<typeof blobTable> = {
            name: "destack.blob.collect",
            table: blobTable,
            when: { collectAt: { lte: new Now() } },
            by: [],
            reconcile: async () => {
                await this.#collectBlobs(this.environment.clock.now(), this.graceMilliseconds);
            },
        };

        // delete the packs past their moment
        const unlock: Controller<typeof blobPackTable> = {
            name: "destack.blob.pack",
            table: blobPackTable,
            when: { until: { lte: new Now() } },
            by: [],
            reconcile: async (rows) => this.#deletePacks(rows.map((row) => row.pack)),
        };

        return [collect, unlock];
    }

    /** Delete the packs past their moment that no blob row points into. */
    async #deletePacks(packs: readonly string[]): Promise<void> {
        // read the packs past their moment
        const now = this.environment.clock.now();
        const ended = sql`${blobPackTable.until} <= ${now}`;
        const due = await this.database
            .select({ pack: blobPackTable.pack })
            .from(blobPackTable)
            .where(sql`${inArray(blobPackTable.pack, [...packs])} AND ${ended}`);

        // delete each unused one, then its row, kept for the next pass if the deletion fails
        for (const { pack } of due) {
            const [used] = await this.database
                .select({ digest: blobTable.digest })
                .from(blobTable)
                .where(eq(blobTable.pack, pack))
                .limit(1);
            if (used === undefined) {
                await this.storage.delete(pack);
            }
            await this.database
                .delete(blobPackTable)
                .where(sql`${blobPackTable.pack} = ${pack} AND ${ended}`);
        }
    }

    /** Keep some packs until a moment, or until a later moment already stored. */
    static async #end(database: DatabaseConnection, packs: readonly string[], until: number) {
        // keep each until the given moment, or until its later moment
        if (packs.length === 0) {
            return;
        }
        await database
            .insert(blobPackTable)
            .values([...new Set(packs)].map((pack) => ({ pack, until })))
            .onConflictDoUpdate({
                target: [blobPackTable.pack],
                set: { until: BlobStore.#later(blobPackTable.until, until) },
            });
    }

    /** Delete retired blobs a grace after no row or lease referenced them. */
    collect(grace: number = this.graceMilliseconds): Promise<number | undefined> {
        return this.#trace("collect", () => this.#collect(grace));
    }

    /** Retire the blobs of ended leases and delete those a grace after nothing referenced them. */
    async #collect(grace: number): Promise<number | undefined> {
        // retire ended leases and delete unreferenced blobs past their grace
        const now = this.environment.clock.now();
        await this.#collectBlobs(now, grace);

        // delete the packs past their moment
        const due = await this.database
            .select({ pack: blobPackTable.pack })
            .from(blobPackTable)
            .where(lte(blobPackTable.until, now));
        await this.#deletePacks(due.map((row) => row.pack));

        // look again once the next lease or grace ends
        return this.#nextCollection(now, grace);
    }

    /** Retire ended leases and free or delete retired blobs until none remain due. */
    async #collectBlobs(now: number, grace: number): Promise<void> {
        // retire the blobs of the ended leases, writing only when one ended
        const [ending] = await this.database
            .select({ digest: blobTable.digest })
            .from(blobTable)
            .where(sql`${blobTable.leasedUntil} > 0 AND ${blobTable.leasedUntil} <= ${now}`)
            .limit(1);
        if (ending !== undefined) {
            await this.database
                .update(blobTable)
                .set({ leasedUntil: 0, isRetired: true, collectAt: 0 })
                .where(sql`${blobTable.leasedUntil} > 0 AND ${blobTable.leasedUntil} <= ${now}`);
        }

        // delete retired blobs until none is left, as the rows deleted with one retire further ones
        for (
            let retired = await this.#retired(now, grace);
            retired.length > 0;
            retired = await this.#retired(now, grace)
        ) {
            for (let start = 0; start < retired.length; start += BATCH_DIGESTS) {
                const batch = retired.slice(start, start + BATCH_DIGESTS);
                await this.#delete(batch, now, grace);
                await this.database.state.environment.scheduler.yield();
            }
        }
    }

    /** Read when a collection next has work: the next lease or grace to end. */
    async #nextCollection(after: number, grace: number): Promise<number | undefined> {
        // read the first lease to end and the first unreferenced blob's grace
        const [lease] = await this.database
            .select({ until: blobTable.leasedUntil })
            .from(blobTable)
            .where(gt(blobTable.leasedUntil, after))
            .orderBy(asc(blobTable.leasedUntil))
            .limit(1);
        const [freed] = await this.database
            .select({ at: blobTable.freedAt })
            .from(blobTable)
            .where(sql`${blobTable.isRetired} AND ${blobTable.freedAt} IS NOT NULL`)
            .orderBy(asc(blobTable.freedAt))
            .limit(1);

        // wake at the earliest of them
        const ends = [
            ...(lease === undefined ? [] : [lease.until]),
            ...(freed?.at === undefined || freed.at === null ? [] : [freed.at + grace]),
        ];

        return ends.length === 0 ? undefined : Math.min(...ends);
    }

    /** Delete unfinished writes and the packs no row points into, while no writer runs. */
    async prune(): Promise<void> {
        await this.storage.clean();
        for await (const pack of this.storage.packs()) {
            await this.#deletePackUnlessKept(this.database, pack);
        }
    }

    /** Delete every blob and every unlocked pack, as a partition leaving its host does. */
    async clear(): Promise<void> {
        // delete every blob row, then every unlocked pack
        await this.database.delete(blobTable);
        for await (const pack of this.storage.packs()) {
            await this.#deletePackUnlessKept(this.database, pack);
        }
    }

    /** Record where stored blobs lie under a lease. */
    async record(placements: readonly BlobPlacement[], lease: BlobLease): Promise<void> {
        // record each blob, or extend the lease of a recorded one
        const inserted = new Set<Digest>();
        const left: string[] = [];
        await this.database.transaction(async (transaction) => {
            for (let start = 0; start < placements.length; start += BATCH_DIGESTS) {
                // keep a locked pack until its lease ends, and read the packs it replaces
                const batch = placements.slice(start, start + BATCH_DIGESTS);
                const ours = new Map(batch.map((placement) => [placement.digest, placement.pack]));
                if (lease.isLocked) {
                    const before = await transaction
                        .select({ pack: blobTable.pack })
                        .from(blobTable)
                        .where(inArray(blobTable.digest, [...ours.keys()]));
                    left.push(...before.map((row) => row.pack));
                    const { until } = lease;
                    await transaction
                        .insert(blobPackTable)
                        .values([...new Set(ours.values())].map((pack) => ({ pack, until })))
                        .onConflictDoUpdate({
                            target: [blobPackTable.pack],
                            set: { until: BlobStore.#later(blobPackTable.until, until) },
                        });
                }

                // insert or lease each blob, moved into a locked pack
                const rows = await transaction
                    .insert(blobTable)
                    .values(
                        batch.map((placement) => ({
                            ...placement,
                            leasedUntil: lease.until,
                            isRetired: false,
                            collectAt: lease.until,
                        })),
                    )
                    .onConflictDoUpdate({
                        target: [blobTable.digest],
                        set: {
                            leasedUntil: BlobStore.#later(blobTable.leasedUntil, lease.until),
                            isRetired: false,
                            freedAt: null,
                            collectAt: BlobStore.#later(blobTable.leasedUntil, lease.until),
                            ...(lease.isLocked ? BlobStore.#moved() : {}),
                        },
                    })
                    .returning({ digest: blobTable.digest, pack: blobTable.pack });

                // count a row in this writer's pack as inserted here
                for (const { digest, pack } of rows) {
                    if (ours.get(digest) === pack) {
                        inserted.add(digest);
                    }
                }
            }
        });

        // count the bytes of the blobs this writer stored
        const written = placements.filter(({ digest }) => inserted.has(digest));
        const bytes = written.reduce((sum, { size }) => sum + size, 0);
        this.#count("write", bytes);

        // delete packs that never entered the table immediately, and hold moved-from packs for grace
        const now = this.environment.clock.now();
        const used = new Set(written.map(({ pack }) => pack));
        const unused = placements.filter(({ pack }) => !used.has(pack)).map(({ pack }) => pack);
        await BlobStore.#end(this.database, unused, now);
        await BlobStore.#end(this.database, left, now + this.graceMilliseconds);
        await this.#deletePacks([...new Set([...unused, ...left])]);
    }

    /** Point a recorded blob at the locked pack an insert placed it in. */
    static #moved(): Record<"pack" | "offset" | "size", SQL> {
        return {
            pack: sql`excluded.${sql.identifier("pack")}`,
            offset: sql`excluded.${sql.identifier("offset")}`,
            size: sql`excluded.${sql.identifier("size")}`,
        };
    }

    /** Read where the store has blobs of some digests. */
    async placements(
        digests: readonly Digest[],
        database: DatabaseConnection = this.database,
    ): Promise<BlobPlacement[]> {
        const found: BlobPlacement[] = [];
        for (let start = 0; start < digests.length; start += BATCH_DIGESTS) {
            const batch = [...new Set(digests.slice(start, start + BATCH_DIGESTS))];
            found.push(
                ...(await database
                    .select({
                        digest: blobTable.digest,
                        pack: blobTable.pack,
                        offset: blobTable.offset,
                        size: blobTable.size,
                    })
                    .from(blobTable)
                    .where(inArray(blobTable.digest, batch))),
            );
        }

        return found;
    }

    /** List the retired blobs a collection acts on: unchecked ones, and those past their grace. */
    async #retired(now: number, grace: number): Promise<Digest[]> {
        const rows = await this.database
            .select({ digest: blobTable.digest })
            .from(blobTable)
            .where(
                sql`${blobTable.isRetired} AND (${blobTable.freedAt} IS NULL
                    OR ${blobTable.freedAt} <= ${now - grace})`,
            );

        return rows.map(({ digest }) => digest);
    }

    /** Delete each of some retired blobs still unreferenced, with the rows cascading from it. */
    async #delete(batch: readonly Digest[], now: number, grace: number): Promise<void> {
        await this.database.transaction(async (transaction) => {
            // read the batch's retired rows, and which of them no blob column or live lease references
            const retired = await transaction
                .select({ digest: blobTable.digest, freedAt: blobTable.freedAt })
                .from(blobTable)
                .where(sql`${blobTable.isRetired} AND ${inArray(blobTable.digest, batch)}`);
            const { restricting, cascading } = await this.#blobColumns(transaction);
            const references = BlobStore.#references(restricting, cascading);
            const unreferenced = new Set(
                await this.#unreferenced(transaction, references, retired, now),
            );

            // split them: referenced, newly free with a grace to wait, or due once free past the grace
            const referenced: Digest[] = [];
            const freed: Digest[] = [];
            const due: Digest[] = [];
            for (const { digest, freedAt } of retired) {
                // take a referenced blob out of retirement
                if (!unreferenced.has(digest)) {
                    referenced.push(digest);
                }
                // free a blob found unreferenced now, which waits a grace
                else if (freedAt === null && grace > 0) {
                    freed.push(digest);
                }
                // delete a blob free past its grace, or at once without a grace
                else if ((freedAt ?? now) <= now - grace) {
                    due.push(digest);
                }
            }
            await transaction
                .update(blobTable)
                .set({
                    isRetired: false,
                    freedAt: null,
                    collectAt: sql`CASE WHEN ${blobTable.leasedUntil} > 0 THEN ${blobTable.leasedUntil} ELSE NULL END`,
                })
                .where(inArray(blobTable.digest, referenced));
            await transaction
                .update(blobTable)
                .set({ freedAt: now, collectAt: now + grace })
                .where(inArray(blobTable.digest, freed));

            // delete the due ones with the rows cascading from them, which retires the blobs those rows referenced
            if (due.length === 0) {
                return;
            }
            transaction.state.declare(cascading.map(({ table }) => table));
            for (const { table, column } of cascading) {
                await transaction.delete(table).where(inArray(column, due));
            }

            // keep their packs until now, deleted once this commits
            const deleted = await transaction
                .delete(blobTable)
                .where(inArray(blobTable.digest, due))
                .returning({ pack: blobTable.pack });
            await BlobStore.#end(
                transaction,
                deleted.map((row) => row.pack),
                now,
            );
        });
    }

    /** Delete a pack unless a blob row points into it or its lock lasts. */
    async #deletePackUnlessKept(database: DatabaseConnection, pack: string): Promise<void> {
        // read whether a row points into it or its lock lasts
        const now = this.environment.clock.now();
        const [used] = await database
            .select({ digest: blobTable.digest })
            .from(blobTable)
            .where(sql`${blobTable.pack} = ${pack}`)
            .limit(1);
        const [locked] = await database
            .select({ pack: blobPackTable.pack })
            .from(blobPackTable)
            .where(sql`${blobPackTable.pack} = ${pack} AND ${blobPackTable.until} > ${now}`)
            .limit(1);

        // delete it and its row
        if (used === undefined && locked === undefined) {
            await this.storage.delete(pack);
            await database.delete(blobPackTable).where(eq(blobPackTable.pack, pack));
        }
    }

    /** Filter some blobs down to those no blob column and no live lease references. */
    async #unreferenced(
        transaction: DatabaseConnection,
        references: readonly BlobReference[],
        retired: readonly { readonly digest: Digest }[],
        now: number,
    ): Promise<Digest[]> {
        // read which of them a blob column of any table, or a live lease, references
        const digests = retired.map(({ digest }) => digest);
        if (digests.length === 0) {
            return [];
        }
        const rows = await transaction.all(this.#referencing(references, now, digests));
        const referenced = new Set(rows.map((row) => DigestRow.parse(row).digest));

        return digests.filter((digest) => !referenced.has(digest));
    }

    /** Describe each restricting blob column's references: its digests and rows. */
    static #references(
        restricting: readonly BlobColumn[],
        cascading: readonly BlobColumn[],
    ): BlobReference[] {
        return restricting.map(({ table, column }) => {
            // reference the blob only while the column's condition holds for the row
            const options = column.definition.blob;
            const condition = options?.onDelete === "cascade" ? undefined : options?.while;
            const holds =
                condition === undefined
                    ? sql.empty()
                    : sql`AND (${Condition.render(condition, table)})`;

            // never keep alive the blob the row cascades from, as a build attached to itself
            const { digest, from } = columnDigests(column);
            const others = sql.join(
                cascading
                    .filter((each) => each.table === table)
                    .map((owner) => sql`AND ${digest} <> ${owner.column}`),
                sql` `,
            );

            return {
                table,
                digest,
                from,
                where: sql`${column} IS NOT NULL AND ${digest} IS NOT NULL ${holds} ${others}`,
            };
        });
    }

    /** Select every digest the partition's blob columns and live leases reference, by statement. */
    #referenced(references: readonly BlobReference[], now: number): SQL[] {
        const selects = references.map(
            ({ table, digest, from, where }) =>
                sql`SELECT ${digest} AS digest FROM ${table}${from} WHERE ${where}`,
        );
        const leased = sql`SELECT ${blobTable.digest} AS digest FROM ${blobTable}
            WHERE ${blobTable.leasedUntil} > ${now}`;

        return [...selects, leased];
    }

    /** Select which of some blobs a live lease or a column references, in one statement. */
    #referencing(references: readonly BlobReference[], now: number, among: readonly Digest[]): SQL {
        // probe each candidate for its lease, then its first reference in each column, as one select
        const candidate = sql.raw("candidate");
        const referencing = references.map(
            ({ table, digest, from, where }) =>
                sql`EXISTS (
                    SELECT 1 FROM ${table}${from} WHERE ${where} AND ${digest} = ${candidate}.digest
                )`,
        );
        const leased = sql`${candidate}.leased_until > ${now}`;

        return sql`SELECT ${candidate}.digest AS digest FROM ${blobTable} AS ${candidate}
            WHERE ${candidate}.digest IN ${among} AND ${combine([leased, ...referencing], "OR")}`;
    }

    /** List the blobs the partition's rows or leases reference, each once. */
    async list(): Promise<Digest[]> {
        // read the blob columns
        const { restricting, cascading } = await this.#blobColumns(this.database);
        const references = BlobStore.#references(restricting, cascading);
        const selects = this.#referenced(references, this.environment.clock.now());
        const rows = await this.database.all(sql.join(selects, sql` UNION `));

        return rows.map((row) => DigestRow.parse(row).digest);
    }

    /** Read the blob columns of every applied table, as code may no longer declare one. */
    async #blobColumns(database: DatabaseConnection): Promise<{
        /** The columns whose rows refuse to delete their blobs. */
        readonly restricting: readonly BlobColumn[];
        /** The columns whose rows are deleted with their blobs. */
        readonly cascading: readonly BlobColumn[];
    }> {
        // list the columns with blobs
        const states = await readBlobStates(database);
        const listed = states.flatMap((state) => {
            const table = Table.describe(state);

            return Object.values(table[TABLE].columns)
                .filter((column): column is Column => Column.is(column))
                .filter((column) => column.definition.blob !== undefined)
                .map((column) => ({ table, column }));
        });
        const isCascading = ({ column }: BlobColumn) =>
            column.definition.blob?.onDelete === "cascade";

        return {
            restricting: listed.filter((each) => !isCascading(each)),
            cascading: listed.filter((each) => isCascading(each)),
        };
    }
}

/** Gather a body's chunks into one array of bytes. */
export async function gathered(body: AsyncIterable<Uint8Array>): Promise<Uint8Array<ArrayBuffer>> {
    const parts = await Array.fromAsync(body);

    return new Blob(parts.map((part) => new Uint8Array(part))).bytes();
}

/** Read some bytes as one chunk. */
async function* chunks(bytes: Uint8Array): AsyncIterable<Uint8Array> {
    yield bytes;
}
