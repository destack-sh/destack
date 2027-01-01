import { blobTable, BLOB_TABLES } from "../blob/table.ts";
import type { Simulation } from "@destack/environment/simulation";
import type { Scenario, SetStep } from "@destack/scenario";
import { MemoryBlobStorage } from "@destack/resource";
import { type Digest, type DigestCrypto, type JsonValue, present } from "@destack/schema";
import type { Driver } from "@destack/test/scenario";
import {
    type DatabaseObservation,
    type DatabaseStep,
    databaseInteraction,
} from "../scenario/interaction.ts";
import { BlobStore } from "../blob/store.ts";
import { BlobUpload } from "../blob/upload.ts";
import { eq } from "../sql/operator.ts";
import { text } from "../table/column.ts";
import { defineTable } from "../table/table.ts";
import { TestDatabase } from "./database.ts";

/** The scope every note of a database world lives in. */
const SCOPE = "notes";

/** The values a byte takes. */
const BYTE_VALUES = 256;

/** The notes a database world writes and reads. */
const note = defineTable(
    "note",
    {
        /** The note's key. */
        id: text("id").primaryKey(),
        /** The scope the note lives in. */
        scope: text("scope").notNull(),
        /** The note's text. */
        body: text("body").notNull(),
    },
    { log: {} },
);

/** A driver that plays database scenarios over one database and its blobs in a simulated world. */
export class DatabaseDriver implements Driver<DatabaseStep, DatabaseObservation> {
    /** The interaction the driver speaks. */
    static readonly interaction = databaseInteraction;
    /** The settings of the worlds: test databases commit without flushing to disk. */
    static readonly configuration = { durability: "off" };
    /** Reach a scenario's start by restoring its `from`'s world image. */
    static readonly from = "image";
    /** Leave examples to a rendering driver. */
    static readonly isRendering = false;
    /** Play one scenario at a time. */
    static readonly isConcurrent = false;
    /** Leave host processes off its worlds' network. */
    static readonly isBridged = false;
    /** The observations it saves to files, by file name: on request, and all as a step fails. */
    static readonly files = {};

    /** The world the database runs in. */
    readonly simulation: Simulation;
    /** The database. */
    readonly #database: TestDatabase;
    /** The database's blobs, over memory storage. */
    readonly #blobs: BlobStore;
    /** The crypto digesting batched blobs. */
    readonly #crypto: DigestCrypto;
    /** The notes inserted so far, numbering each one's key. */
    #notes = 0;
    /** The blobs stored so far, in order. */
    readonly #stored: Digest[] = [];
    /** The reads of notes so far, each reading the next one, past the read cache. */
    #noteReads = 0;
    /** The reads of blobs so far, each reading the next one, past the read cache. */
    #blobReads = 0;

    /** Take a started world, its database, its blobs and its crypto. */
    constructor(
        simulation: Simulation,
        database: TestDatabase,
        blobs: BlobStore,
        crypto: DigestCrypto,
    ) {
        // keep the world, database, blob store and digest crypto
        this.simulation = simulation;
        this.#database = database;
        this.#blobs = blobs;
        this.#crypto = crypto;
    }

    /** Start a database of notes and blobs in a world, its blobs in memory. */
    static async start(_scenario: Scenario, simulation: Simulation): Promise<DatabaseDriver> {
        // open the database mounted in the world, and its blob store over memory
        const environment = simulation.environment("database");
        const database = await TestDatabase.open([note, ...BLOB_TABLES], {
            simulation,
            mount: "notes",
            environment,
        });
        const memory = new MemoryBlobStorage(environment.crypto);
        const blobs = new BlobStore({
            storage: memory,
            database: database.database,
            environment,
        });

        return new DatabaseDriver(simulation, database, blobs, environment.crypto);
    }

    /** Close the database. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#database.close();
    }

    /** Take one step, then run the world until the work it started settles. */
    async act(step: SetStep | DatabaseStep): Promise<void> {
        // insert notes in one transaction
        const { database } = this.#database;
        if ("insert" in step) {
            const rows = Array.from({ length: step.insert.rows }, () => this.#next());
            await database.transaction((transaction) =>
                transaction.insert(note).values(rows).execute(),
            );
        }
        // read the next note, a page of notes, a point-in-time snapshot, or the log
        else if ("read" in step) {
            this.#requireNotes("read");
            const { limit, source = "table" } = step.read;
            if (source === "log") {
                if (limit === undefined) {
                    await database.log.position();
                } else {
                    await database.log.read({ tables: [note], after: 0, limit });
                }
            } else if (source === "snapshot") {
                const position = await database.log.position();
                await database.log.at(position).rows(note, { limit: limit ?? 50 });
            } else if (limit === undefined) {
                this.#noteReads += 1;
                const key = `note-${(this.#noteReads % this.#notes) + 1}`;
                await database.select().from(note).where(eq(note.id, key));
            }
            // read a page of notes in scope
            else {
                await database.select().from(note).where(eq(note.scope, SCOPE)).limit(limit);
            }
        }
        // update the note inserted last
        else if ("update" in step) {
            this.#requireNotes("update");
            const body = `note ${this.#notes} updated`;
            const key = this.#latest();
            await database.transaction((transaction) =>
                transaction.update(note).set({ body }).where(eq(note.id, key)).execute(),
            );
        }
        // insert a note through the log, as an object call commits
        else if ("transact" in step) {
            const row = this.#next();
            await database.commit((transaction) =>
                transaction.write({ table: note, before: null, after: row }),
            );
        }
        // store one blob or a batch of distinct blobs of the given bytes
        else if ("store" in step) {
            const count = step.store.count;
            if (count === undefined) {
                const bytes = blobBytes(step.store.bytes, this.#stored.length);
                this.#stored.push(await this.#blobs.write(chunked(bytes)));
            }
            // write a batch of blobs in one put call, as a build store writes a package's files
            else {
                const base = this.#stored.length;
                const uploads = await Promise.all(
                    Array.from({ length: count }, (_, index) =>
                        BlobUpload.bytes(blobBytes(step.store.bytes, base + index), this.#crypto),
                    ),
                );
                await this.#blobs.put(uploads);
                this.#stored.push(...uploads.map((upload) => upload.digest));
            }
        }
        // read the next stored blob in turn, which no earlier read cached
        else if ("fetch" in step) {
            this.#blobReads += 1;
            const blob = this.#stored[this.#blobReads % this.#stored.length];
            await this.#blobs.bytes(present(blob, "a blob stored before the fetch"));
        }
        // refuse the set step, as a database world has no example properties
        else {
            throw new TypeError("a database world takes no example properties");
        }

        // settle the work the step started
        await this.simulation.run(this.simulation.clock.now());
    }

    /** Count the notes or the stored blobs. */
    async observe(observation: DatabaseObservation): Promise<JsonValue> {
        // count the rows of the notes' or the blobs' table
        const { database } = this.#database;
        const rows = await database.select().from(observation.count === "notes" ? note : blobTable);

        return rows.length;
    }

    /** Read the fingerprint of everything the world did so far. */
    fingerprint(): number {
        return this.simulation.fingerprint;
    }

    /** Refuse a step on notes before any note was inserted. */
    #requireNotes(action: string): void {
        if (this.#notes === 0) {
            throw new TypeError(`a database world cannot '${action}' a note before inserting one`);
        }
    }

    /** Number the next note. */
    #next(): { readonly id: string; readonly scope: string; readonly body: string } {
        this.#notes += 1;

        return { id: `note-${this.#notes}`, scope: SCOPE, body: `note ${this.#notes}` };
    }

    /** Read the key of the note inserted last. */
    #latest(): string {
        return `note-${this.#notes}`;
    }
}

/** Build distinct deterministic bytes for a numbered blob. */
function blobBytes(length: number, number: number): Uint8Array<ArrayBuffer> {
    // fill the payload and stamp its index so batches past 256 blobs remain distinct
    const bytes = new Uint8Array(length).fill(number % BYTE_VALUES);
    const view = new DataView(bytes.buffer);
    if (length >= 4) {
        view.setUint32(0, number);
    }

    return bytes;
}

/** Stream bytes as one chunk. */
async function* chunked(bytes: Uint8Array): AsyncIterable<Uint8Array> {
    yield bytes;
}
