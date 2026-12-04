import { ChunkReader, type Environment } from "@destack/environment";
import { and, asc, count, gt, inArray, lte } from "../sql/operator.ts";
import { sql, type SQL } from "../sql/sql.ts";
import { Column } from "../table/column.ts";
import { DatabaseError } from "../error/error.ts";
import { TABLE, type Table } from "../table/table.ts";
import { Condition } from "../query/condition.ts";
import { columnDigests } from "../query/statement.ts";
import type { DatabaseConnection } from "../database/connection.ts";
import type { BlobEntry, BlobPlacement, BlobStorage, ContentStore } from "@destack/resource";
import {
    canonicalize,
    Digest,
    type DigestCrypto,
    type JsonValue,
    nth,
    present,
    schema,
} from "@destack/schema";
import type { Controller } from "../control/control.ts";
import { blobTable } from "./table.ts";
import { Now } from "../query/now.ts";

/** How long a store leases what it writes for a row to reference, by default: half an hour. */
const LEASE_MILLISECONDS = 30 * 60_000;

/** How long an unreferenced blob stays before deletion: an hour, so reads in flight finish. */
const GRACE_MILLISECONDS = 60 * 60_000;

/** The bytes a fetch gathers into one pack: 64 MiB, about 13 of R2's 5 MiB parts. */
const PACK_BYTES = 64 * 1024 * 1024;

/** The digests one statement binds: 500, far under SQLite's 32,766 parameters. */
const BATCH_DIGESTS = 500;

/** A row of one blob, as a raw statement answers it. */
const DigestRow = schema.object({ digest: Digest });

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
    /** Take a JSON value's canonical form as an upload, as `BlobStore.writeJson` stores it. */
    async json(value: JsonValue, crypto: DigestCrypto): Promise<BlobUpload> {
        const bytes = new TextEncoder().encode(canonicalize(value));
        const digest = await Digest.of(bytes, crypto);

        return { digest, size: bytes.byteLength, open: async () => chunks(bytes) };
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
    /** The bytes of blobs read and written, by database and direction. */
    readonly #io;

    /** Store a partition's blobs in a storage, indexed and referenced from its database. */
    constructor(options: BlobStoreOptions<Storage>) {
        // store the storage, database, environment and lease length
        this.storage = options.storage;
        this.database = options.database;
        this.environment = options.environment;
        this.leaseMilliseconds = options.leaseMilliseconds ?? LEASE_MILLISECONDS;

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
    #traced<Value>(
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
        until: number = this.environment.clock.now() + this.leaseMilliseconds,
    ): Promise<void> {
        return this.#traced("put", () => this.#put(uploads, until));
    }

    /** Lease the stored blobs until a moment, storing the missing ones in one pack. */
    async #put(uploads: readonly BlobUpload[], until: number): Promise<void> {
        // lease the stored blobs, learning the missing ones
        const unique = [...new Map(uploads.map((upload) => [upload.digest, upload])).values()];
        const leased = await this.lease(
            unique.map((upload) => upload.digest),
            until,
        );

        // store the missing ones in one pack, each body opened as the pack reaches it
        const entries: BlobEntry[] = unique
            .filter((upload) => !leased.has(upload.digest))
            .map(({ digest, size, open }) => ({
                digest,
                size,
                body: (async function* () {
                    yield* await open();
                })(),
            }));
        if (entries.length > 0) {
            await this.record(await this.storage.write(entries), until);
        }
    }

    /** Stream bytes into a blob before a row refers to it, refusing an unexpected digest. */
    write(body: AsyncIterable<Uint8Array>, expected?: Digest): Promise<Digest> {
        return this.#traced("write", () => this.#write(body, expected));
    }

    /** Store streamed bytes and lease their blob, refusing an unexpected digest. */
    async #write(body: AsyncIterable<Uint8Array>, expected?: Digest): Promise<Digest> {
        // store them, then record where they lie under a lease
        const until = this.environment.clock.now() + this.leaseMilliseconds;
        const placements = await this.storage.write([
            expected === undefined ? { body } : { body, digest: expected },
        ]);
        await this.record(placements, until);

        return present(placements[0], "the written blob's placement").digest;
    }

    /** Read a blob's bytes. */
    read(digest: Digest): AsyncIterable<Uint8Array> {
        return this.slice(digest, 0, Number.POSITIVE_INFINITY);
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

        // read each run of blobs lying back to back in a pack with one slice, cut into their bodies
        for (const run of BlobStore.#runs(ordered)) {
            const first = nth(run, 0);
            const last = nth(run, run.length - 1);
            const length = last.offset + last.size - first.offset;
            await using reader = new ChunkReader(this.#pack(first.pack, first.offset, length), () =>
                DatabaseError.of(
                    "CONTENT_UNAVAILABLE",
                    `pack '${first.pack}' is unavailable: ends before its blobs`,
                ),
            );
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
    }

    /** Read a range of a pack, nothing for an empty one, which storages refuse. */
    async *#pack(pack: string, offset: number, length: number): AsyncIterable<Uint8Array> {
        if (length > 0) {
            yield* this.storage.slice(pack, offset, length);
        }
    }

    /** Split placements into runs that lie back to back in one pack, in order. */
    static #runs(placements: readonly BlobPlacement[]): BlobPlacement[][] {
        // start a run at each blob that does not follow the previous one
        const runs: BlobPlacement[][] = [];
        let previous: BlobPlacement | undefined;
        for (const placement of placements) {
            // extend the run when the blob starts where the previous one ends
            const isNext =
                previous !== undefined &&
                previous.pack === placement.pack &&
                previous.offset + previous.size === placement.offset;
            if (isNext) {
                nth(runs, runs.length - 1).push(placement);
            } else {
                runs.push([placement]);
            }
            previous = placement;
        }

        return runs;
    }

    /** Store the blobs this store lacks among some digests, read from another store. */
    fetch(digests: readonly Digest[], source: Pick<ContentStore, "batch">): Promise<void> {
        return this.#traced("fetch", () => this.#fetch(digests, source));
    }

    /** Gather the missing blobs among some digests from another store, writing them in packs. */
    async #fetch(digests: readonly Digest[], source: Pick<ContentStore, "batch">): Promise<void> {
        // gather the missing blobs in order, writing a pack each time they reach a pack's bytes
        const missing = await this.missing([...new Set(digests)]);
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
        const until = this.environment.clock.now() + this.leaseMilliseconds;
        await this.record(await this.storage.write(entries), until);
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

    /** Write a JSON value's canonical form as a blob before a row refers to it. */
    writeJson(value: JsonValue): Promise<Digest> {
        return this.write(chunks(new TextEncoder().encode(canonicalize(value))));
    }

    /** Read a JSON blob's value, parsed once by the schema its writer wrote it with. */
    async readJson<Value>(digest: Digest, written: schema.Schema<Value>): Promise<Value> {
        const decoded = new TextDecoder().decode(await this.bytes(digest));

        return written.parse(JSON.parse(decoded));
    }

    /** Lease stored blobs until a moment, rescuing retired ones, and answer which are stored. */
    async lease(
        digests: readonly Digest[],
        until: number = this.environment.clock.now() + this.leaseMilliseconds,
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
                        leasedUntil: BlobStore.#later(until),
                        isRetired: false,
                        freedAt: null,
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

    /** Keep a row's lease or a later moment, whichever ends last. */
    static #later(until: number): SQL {
        return sql`CASE WHEN ${blobTable.leasedUntil} > ${until}
            THEN ${blobTable.leasedUntil} ELSE ${until} END`;
    }

    /** Retire blobs whose rows went without a mutation retiring them, for a collection to check. */
    async retire(digests: readonly Digest[]): Promise<void> {
        for (let start = 0; start < digests.length; start += BATCH_DIGESTS) {
            const batch = [...new Set(digests.slice(start, start + BATCH_DIGESTS))];
            await this.database
                .update(blobTable)
                .set({ isRetired: true })
                .where(inArray(blobTable.digest, batch));
        }
    }

    /** End the leases of some blobs, for a collection to delete those no row references. */
    async release(digests: readonly Digest[]): Promise<void> {
        for (let start = 0; start < digests.length; start += BATCH_DIGESTS) {
            const batch = [...new Set(digests.slice(start, start + BATCH_DIGESTS))];
            await this.database
                .update(blobTable)
                .set({ leasedUntil: 0, isRetired: true })
                .where(inArray(blobTable.digest, batch));
        }
    }

    /** List the blobs of the earliest share of live leases. */
    async leases(share: number): Promise<Digest[]> {
        // find the last lease end in the share
        const now = this.environment.clock.now();
        const live = gt(blobTable.leasedUntil, now);
        const counted = await this.database.select({ count: count() }).from(blobTable).where(live);
        const taken = Math.ceil(nth(counted, 0).count * share);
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

        // take every blob leased until then
        const rows = await this.database
            .select({ digest: blobTable.digest })
            .from(blobTable)
            .where(and(live, lte(blobTable.leasedUntil, present(last, "lease end").until)));

        return rows.map(({ digest }) => digest);
    }

    /** Declare the controllers collecting blobs: ended leases, then retired and freed ones. */
    controllers(): readonly Controller<typeof blobTable>[] {
        const table = blobTable;
        const collect = async (rows: readonly { readonly digest: Digest }[]) => {
            // free or delete each retired blob, a batch at a time
            const at = this.environment.clock.now();
            const cascading = this.#blobColumns("cascade");
            const digests = rows.map((row) => row.digest);
            for (let start = 0; start < digests.length; start += BATCH_DIGESTS) {
                const batch = digests.slice(start, start + BATCH_DIGESTS);
                await this.#delete(batch, cascading, at, GRACE_MILLISECONDS);
            }
        };

        return [
            {
                name: "destack.blob.release",
                table,
                when: { leasedUntil: { gt: 0, lte: new Now() } },
                by: [],
                reconcile: async (rows) => {
                    // retire the blobs whose leases ended
                    await this.database
                        .update(table)
                        .set({ leasedUntil: 0, isRetired: true })
                        .where(
                            inArray(
                                table.digest,
                                rows.map((row) => row.digest),
                            ),
                        );
                },
            },
            {
                name: "destack.blob.collect",
                table,
                when: { isRetired: true, freedAt: { isNull: true } },
                by: [],
                reconcile: collect,
            },
            {
                name: "destack.blob.delete",
                table,
                when: {
                    isRetired: true,
                    freedAt: { lte: new Now().minus({ milliseconds: GRACE_MILLISECONDS }) },
                },
                by: [],
                reconcile: collect,
            },
        ];
    }

    /** Delete retired blobs a grace after no row or lease referenced them. */
    collect(grace: number = GRACE_MILLISECONDS): Promise<number | undefined> {
        return this.#traced("collect", () => this.#collect(grace));
    }

    /** Retire the blobs of ended leases and delete those a grace after nothing referenced them. */
    async #collect(grace: number): Promise<number | undefined> {
        // retire the blobs of the ended leases, writing only when one ended
        const now = this.environment.clock.now();
        const [ending] = await this.database
            .select({ digest: blobTable.digest })
            .from(blobTable)
            .where(sql`${blobTable.leasedUntil} > 0 AND ${blobTable.leasedUntil} <= ${now}`)
            .limit(1);
        if (ending !== undefined) {
            await this.database
                .update(blobTable)
                .set({ leasedUntil: 0, isRetired: true })
                .where(sql`${blobTable.leasedUntil} > 0 AND ${blobTable.leasedUntil} <= ${now}`);
        }

        // delete retired blobs until none is left, as deleting one's cascading rows retires what they kept
        const cascading = this.#blobColumns("cascade");
        for (
            let retired = await this.#retired(now, grace);
            retired.length > 0;
            retired = await this.#retired(now, grace)
        ) {
            for (let start = 0; start < retired.length; start += BATCH_DIGESTS) {
                const batch = retired.slice(start, start + BATCH_DIGESTS);
                await this.#delete(batch, cascading, now, grace);
            }
        }

        // look again once the next lease or grace ends
        return this.#nextCollection(now, grace);
    }

    /** Read when a collection next has work: the next lease or grace to end. */
    async #nextCollection(after: number, grace: number): Promise<number | undefined> {
        // read the first lease to end, and the first unreferenced blob's grace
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

        // wake at the earlier of the two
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
            await this.#deletePackUnlessUsed(this.database, pack);
        }
    }

    /** Delete every blob and pack, as a partition leaving its host does. */
    async clear(): Promise<void> {
        for await (const pack of this.storage.packs()) {
            await this.storage.delete(pack);
        }
        await this.database.delete(blobTable);
    }

    /** Record where blobs a storage stored lie, leased, deleting a pack no row points into. */
    async record(placements: readonly BlobPlacement[], until: number): Promise<void> {
        // record each blob, or extend the lease of one already recorded
        const inserted = new Set<Digest>();
        await this.database.transaction(async (transaction) => {
            for (let start = 0; start < placements.length; start += BATCH_DIGESTS) {
                const batch = placements.slice(start, start + BATCH_DIGESTS);
                const ours = new Map(batch.map((placement) => [placement.digest, placement.pack]));
                const rows = await transaction
                    .insert(blobTable)
                    .values(
                        batch.map((placement) => ({
                            ...placement,
                            leasedUntil: until,
                            isRetired: false,
                        })),
                    )
                    .onConflictDoUpdate({
                        target: [blobTable.digest],
                        set: {
                            leasedUntil: BlobStore.#later(until),
                            isRetired: false,
                            freedAt: null,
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

        // delete each pack of a blob another writer recorded first, unless a row points into it
        const used = new Set(
            placements.filter(({ digest }) => inserted.has(digest)).map(({ pack }) => pack),
        );
        const unused = placements.filter(({ pack }) => !used.has(pack)).map(({ pack }) => pack);
        for (const pack of new Set(unused)) {
            await this.#deletePackUnlessUsed(this.database, pack);
        }
    }

    /** Read where the stored blobs among some digests lie, leaving out the ones the store lacks. */
    async placements(digests: readonly Digest[]): Promise<BlobPlacement[]> {
        const found: BlobPlacement[] = [];
        for (let start = 0; start < digests.length; start += BATCH_DIGESTS) {
            const batch = [...new Set(digests.slice(start, start + BATCH_DIGESTS))];
            found.push(
                ...(await this.database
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
    async #delete(
        batch: readonly Digest[],
        cascading: readonly { readonly table: Table; readonly column: Column }[],
        now: number,
        grace: number,
    ): Promise<void> {
        await this.database.transaction(async (transaction) => {
            // read the batch's retired rows, and which of them no blob column or live lease references
            const taken = await transaction
                .select({ digest: blobTable.digest, freedAt: blobTable.freedAt })
                .from(blobTable)
                .where(sql`${blobTable.isRetired} AND ${inArray(blobTable.digest, batch)}`);
            const unreferenced = new Set(await this.#unreferenced(transaction, taken, now));

            // split them: referenced, newly free with a grace to wait, or due once free past the grace
            const referenced: Digest[] = [];
            const freed: Digest[] = [];
            const due: Digest[] = [];
            for (const { digest, freedAt } of taken) {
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
                .set({ isRetired: false, freedAt: null })
                .where(inArray(blobTable.digest, referenced));
            await transaction
                .update(blobTable)
                .set({ freedAt: now })
                .where(inArray(blobTable.digest, freed));

            // delete the due ones with the rows cascading from them, which retires the blobs those rows referenced
            if (due.length === 0) {
                return;
            }
            for (const { table, column } of cascading) {
                await transaction.delete(table).where(inArray(column, due));
            }
            const deleted = await transaction
                .delete(blobTable)
                .where(inArray(blobTable.digest, due))
                .returning({ pack: blobTable.pack });

            // delete each pack no row points into any more
            for (const pack of new Set(deleted.map((row) => row.pack))) {
                await this.#deletePackUnlessUsed(transaction, pack);
            }
        });
    }

    /** Delete a pack unless a row points into it. */
    async #deletePackUnlessUsed(database: DatabaseConnection, pack: string): Promise<void> {
        const [used] = await database
            .select({ digest: blobTable.digest })
            .from(blobTable)
            .where(sql`${blobTable.pack} = ${pack}`)
            .limit(1);
        if (used === undefined) {
            await this.storage.delete(pack);
        }
    }

    /** Filter some blobs down to those no blob column and no live lease references. */
    async #unreferenced(
        transaction: DatabaseConnection,
        taken: readonly { readonly digest: Digest }[],
        now: number,
    ): Promise<Digest[]> {
        // read which of them a blob column of any table, or a live lease, references
        const digests = taken.map(({ digest }) => digest);
        if (digests.length === 0) {
            return [];
        }
        const rows = await BlobStore.#readAll(transaction, this.#referencing(now, digests));
        const referenced = new Set(rows.map((row) => DigestRow.parse(row).digest));

        return digests.filter((digest) => !referenced.has(digest));
    }

    /** Describe each restricting blob column's references: its digests and holding rows. */
    #references(): {
        readonly table: Table;
        readonly digest: SQL;
        readonly where: SQL;
        readonly from: SQL;
    }[] {
        const cascading = this.#blobColumns("cascade");

        return this.#blobColumns("restrict").map(({ table, column }) => {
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
    #referenced(now: number): SQL[] {
        const references = this.#references().map(
            ({ table, digest, from, where }) =>
                sql`SELECT ${digest} AS digest FROM ${table}${from} WHERE ${where}`,
        );
        const leased = sql`SELECT ${blobTable.digest} AS digest FROM ${blobTable}
            WHERE ${blobTable.leasedUntil} > ${now}`;

        return [...references, leased];
    }

    /** Select which of some blobs a column or a live lease references, a probe per blob. */
    #referencing(now: number, among: readonly Digest[]): SQL[] {
        // probe each candidate for its first reference in each column
        const candidate = sql.raw("candidate");
        const references = this.#references().map(
            ({ table, digest, from, where }) =>
                sql`SELECT ${candidate}.digest AS digest FROM ${blobTable} AS ${candidate}
                    WHERE ${candidate}.digest IN ${among} AND EXISTS (
                        SELECT 1 FROM ${table}${from} WHERE ${where} AND ${digest} = ${candidate}.digest
                    )`,
        );
        const leased = sql`SELECT ${blobTable.digest} AS digest FROM ${blobTable}
            WHERE ${blobTable.leasedUntil} > ${now} AND ${blobTable.digest} IN ${among}`;

        return [...references, leased];
    }

    /** List the blobs the partition's rows or leases reference, each once. */
    async list(): Promise<Digest[]> {
        const selects = this.#referenced(this.environment.clock.now());
        const rows = await BlobStore.#readAll(this.database, selects);

        return [...new Set(rows.map((row) => DigestRow.parse(row).digest))];
    }

    /** Read the rows of selects in turn, as Durable Object SQLite joins five selects at most. */
    static async #readAll(
        database: Pick<DatabaseConnection, "all">,
        selects: readonly SQL[],
    ): Promise<Record<string, unknown>[]> {
        const rows: Record<string, unknown>[] = [];
        for (const select of selects) {
            rows.push(...(await database.all(select)));
        }

        return rows;
    }

    /** List the blob columns doing one thing on delete, each with its table. */
    #blobColumns(
        onDelete: "restrict" | "cascade",
    ): { readonly table: Table; readonly column: Column }[] {
        return this.database.tables.flatMap((table) =>
            Object.values(table[TABLE].columns)
                .filter((column): column is Column => Column.is(column))
                .filter((column) => {
                    const options = column.definition.blob;

                    return options !== undefined && (options.onDelete ?? "restrict") === onDelete;
                })
                .map((column) => ({ table, column })),
        );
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
