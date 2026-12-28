import { CloudflarePath } from "../path.ts";
import type { Environment } from "@destack/environment";
import { present } from "@destack/schema";
import { WorkerdEnvironment } from "@destack/environment/workerd";
import { ModuleMetadata } from "@destack/package";
import { and, count, eq, inArray, or, sql } from "../../sql/index.ts";
import { DatabaseState, readEmpty, readTables } from "../../migration/state.ts";
import { DATABASE_MANAGER } from "../../log/format.ts";
import { Change } from "../../log/change.ts";
import { defineDatabase } from "../../declare/database.ts";
import { ResourceId, Plan } from "@destack/resource";
import { durableObjectConnector } from "../connector.ts";
import { DurableObjectDatabaseHost, DurableObjectMeasurement } from "../host.ts";
import { Condition } from "../../query/condition.ts";
import { Expression } from "../../expression/expression.ts";
import { defineTable, TABLE } from "../../table/table.ts";
import { bigint, binary, text } from "../../table/column.ts";
import { playlist } from "../../multikey/test/fixture.ts";
import type { DurableObjectStorage } from "../client.ts";
import { DurableObjectReader } from "../reader.ts";

/** The module the scenario's table belongs to. */
const MODULE = ModuleMetadata.parse({
    package: {
        id: "package-01996ab0-0000-7000-8000-00000000d001",
        name: "@destack/durable-scenario",
        version: "2026.9.0",
    },
});

/** Notes the scenario writes. */
const note = defineTable(
    "note",
    { id: text("id").primaryKey(), title: text("title").notNull() },
    {},
    MODULE,
);

/** Cards before their title is searched. */
const plainCard = defineTable(
    "card",
    { id: text("id").primaryKey(), title: text("title").notNull() },
    { log: {} },
    MODULE,
);

/** Cards whose title is searched. */
const card = defineTable(
    "card",
    { id: text("id").primaryKey(), title: text("title").notNull() },
    { log: {}, fullText: ["title"] },
    MODULE,
);

/** More cards than one statement binds values. */
const CARDS = 300;

/** Folders as first released, with a column a later release drops. */
const folderOne = defineTable(
    "folder",
    { id: text("id").primaryKey(), extra: text("extra") },
    {},
    MODULE,
);

/** Memos kept while their folder exists, which refuse its deletion. */
const memo = defineTable(
    "memo",
    {
        id: text("id").primaryKey(),
        folderId: text("folder_id")
            .notNull()
            .references(() => folderTwo.id),
    },
    {},
    MODULE,
);

/** Folders after dropping their extra column, which rebuilds the table. */
const folderTwo = defineTable("folder", { id: text("id").primaryKey() }, {}, MODULE);

/** Documents deleted with their folder. */
const document = defineTable(
    "document",
    {
        id: text("id").primaryKey(),
        folderId: text("folder_id")
            .notNull()
            .references(() => folderTwo.id, { onDelete: "cascade" }),
    },
    {},
    MODULE,
);

/** Pages deleted with their document. */
const page = defineTable(
    "page",
    {
        id: text("id").primaryKey(),
        documentId: text("document_id")
            .notNull()
            .references(() => document.id, { onDelete: "cascade" }),
    },
    {},
    MODULE,
);

/** Links deleted with their folder or their page. */
const link = defineTable(
    "link",
    {
        id: text("id").primaryKey(),
        folderId: text("folder_id")
            .notNull()
            .references(() => folderTwo.id, { onDelete: "cascade" }),
        pageId: text("page_id")
            .notNull()
            .references(() => page.id, { onDelete: "cascade" }),
    },
    {},
    MODULE,
);

/** Files the reader reads by their integer size and their bytes. */
const file = defineTable(
    "file",
    {
        id: text("id").primaryKey(),
        size: bigint("size").notNull(),
        content: binary("content").notNull(),
    },
    {},
    MODULE,
);

/** The size of the file the reader reads, the largest integer a double represents exactly. */
const FILE_SIZE = 2n ** 53n - 1n;

/** A file size past the integers a number represents exactly, 2^62. */
const LARGE_SIZE = 2n ** 62n;

/** The bytes of the file the reader reads. */
const FILE_CONTENT = new Uint8Array([0, 1, 254, 255]);

/** Entries each namespaced database logs in the database's scope. */
const entry = defineTable(
    "entry",
    { id: text("id").primaryKey(), title: text("title").notNull() },
    { log: {} },
    MODULE,
);
/** The SQLite state of the notes alone, which the namespaces' plan declares. */
const NOTE_STATE = DatabaseState.of([note]).tables.sqlite;

/** Tables past the 100 result columns Durable Object SQLite answers, as emptiness checks read. */
const MANY = Array.from({ length: 120 }, (_, index) =>
    defineTable(`many${index}`, { id: text("id").primaryKey() }, {}, MODULE),
);

/** A logged table past the 127 function arguments its change triggers' JSON would take at once. */
const WIDE = defineTable(
    "wide",
    {
        id: text("id").primaryKey(),
        ...Object.fromEntries(
            Array.from({ length: 70 }, (_, index) => [`c${index}`, text(`c${index}`).notNull()]),
        ),
    },
    { log: {} },
    MODULE,
);

/** The database of entries a workload declares. */
export const entries = defineDatabase({ name: "entries", tables: [entry] }, MODULE);

/** The database resource the object stores for a workload. */
const RECORD = {
    id: ResourceId.parse("database-01996ab0-0000-7000-8000-00000000d002"),
    scope: "space-1",
    spec: { replicated: [] },
    reference: null,
};

/** The content keeper of operations that copy nothing, refusing every page. */
const UNKEPT = () => ({
    fetch: () => Promise.reject(new TypeError("the scenario has no content")),
});

/** How long the reader waits for note w at most, far above the write's delay. */
const READER_WAIT_MILLISECONDS = 20_000;

/** How long the object waits before writing note w, so the reader waits first. */
const READER_WRITE_DELAY_MILLISECONDS = 200;

/** A Durable Object that stores notes in its SQLite storage through a Destack connection. */
export class NoteStore {
    /** The host the object runs on, the Workers runtime's. */
    readonly environment: Environment;
    /** The databases the object stores in its storage. */
    readonly databases: DurableObjectDatabaseHost;

    /** Store the object's databases in its storage, on the runtime's host. */
    constructor(state: { readonly storage: DurableObjectStorage }) {
        // build the host once, as the runtime constructs the object
        this.environment = WorkerdEnvironment.system;
        this.databases = new DurableObjectDatabaseHost(state.storage, this.environment);
    }

    /** Answer the scenario in a request's path. */
    async fetch(request: Request): Promise<Response> {
        const { pathname } = new URL(request.url);
        if (pathname === "/namespaces") {
            return await this.namespaces();
        } else if (pathname === "/host") {
            return await this.host();
        } else if (pathname === "/parameters") {
            return await this.parameters();
        } else if (pathname === "/leaked") {
            return await this.leaked();
        } else if (pathname === "/limits") {
            return await this.limits();
        } else if (pathname === "/search") {
            return await this.search();
        } else if (pathname === "/rebuild") {
            return await this.rebuild();
        } else if (pathname === "/drop") {
            return await this.drop();
        } else if (pathname === "/memory") {
            return await this.memory();
        } else if (pathname === "/rows") {
            return await this.rows();
        } else if (pathname === "/reader") {
            return await this.reader();
        } else if (pathname === "/reader-wait") {
            return await this.readerWait();
        } else if (pathname === "/reader-refused") {
            return await this.readerRefused();
        } else if (pathname === CloudflarePath.database) {
            return await this.databases.read(request);
        }

        return await this.notes();
    }

    /** Wait through a reader of a database the object never opened, failing at the refusal. */
    async readerRefused(): Promise<Response> {
        // wait through a reader of an unopened namespace, taking the failure's message
        const reader = DurableObjectReader.connect(
            { fetch: (sent) => this.fetch(sent) },
            [note],
            this.environment,
            "unopened",
        );
        const signal = this.environment.clock.timeout(READER_WAIT_MILLISECONDS);
        const failure = await reader.log
            .waitUntil(async () => false, signal)
            .then(
                () => "waited",
                (error: unknown) => (error instanceof Error ? error.message : String(error)),
            );

        return Response.json({ failure, isAborted: signal.aborted });
    }

    /** Wait through a reader for a row the object writes after, woken by the write's commit. */
    async readerWait(): Promise<Response> {
        // store the notes, and wait for note w through a reader of them
        const database = this.databases.connect([note]);
        await database.migrate([note], { scope: "space-1" });
        const reader = DurableObjectReader.connect(
            { fetch: (sent) => this.fetch(sent) },
            [note],
            this.environment,
        );
        const { clock } = this.environment;
        const started = clock.now();
        const waiting = reader.log.waitUntil(
            async () =>
                (await reader
                    .snapshot()
                    .read(note)
                    .findFirst({ where: { id: "w" } })) !== undefined,
            clock.timeout(READER_WAIT_MILLISECONDS),
        );

        // write note w once the reader waits, and settle the wait
        await clock.sleep(READER_WRITE_DELAY_MILLISECONDS);
        await database.transaction(
            async (transaction) =>
                await transaction.insert(note).values({ id: "w", title: "Waited for" }),
        );
        await waiting;

        return Response.json({
            isWoken: clock.now() - started < READER_WAIT_MILLISECONDS,
        });
    }

    /** Rebuild a table other tables' rows reference, and read those rows after. */
    async rebuild(): Promise<Response> {
        // store a folder with a document and its page
        const database = this.databases.connect([folderOne, document, page]);
        await database.migrate([folderOne, document, page], { scope: "space-1" });
        await database.transaction(async (transaction) => {
            await transaction.insert(folderOne).values({ id: "f", extra: "x" });
            await transaction.insert(document).values({ id: "d", folderId: "f" });
            await transaction.insert(page).values({ id: "p", documentId: "d" });
        });

        // drop the folder's column, which rebuilds the table the document references
        await database.migrate([folderTwo, document, page], { scope: "space-1" });
        const [folders, documents, pages] = await Promise.all([
            database.select().from(folderTwo),
            database.select().from(document),
            database.select().from(page),
        ]);

        // delete the folder, which still deletes its document and the page with it
        await database.transaction(async (transaction) => {
            await transaction.delete(folderTwo).where(eq(folderTwo.id, "f"));
        });
        const [left] = await database.select({ count: count() }).from(page);

        return Response.json({ folders, documents, pages, left: left?.count });
    }

    /** Drop a namespace whose tables reference each other, twice over rows. */
    async drop(): Promise<Response> {
        // store a folder with what references it in a namespace, then drop the namespace
        await this.fillDropped();
        await this.databases.drop("dropped");
        const first = await this.databases.relations("dropped");

        // fill and drop it again, as an instance starting over its earlier database does
        await this.fillDropped();
        await this.databases.drop("dropped");

        return Response.json({ first, second: await this.databases.relations("dropped") });
    }

    /** Open two memory databases of the same table at once, each apart and dropped as it closes. */
    async memory(): Promise<Response> {
        // open both at once and write a different folder to each
        const tables = [folderTwo];
        const opened = await Promise.all([
            this.databases.memory(tables),
            this.databases.memory(tables),
        ]);
        const rows = await Promise.all(
            opened.map(async (database, index) => {
                await database.migrate(tables, { scope: "space-1" });
                await database.transaction(async (transaction) => {
                    await transaction.insert(folderTwo).values({ id: `folder-${index}` });
                });

                return await database.select().from(folderTwo);
            }),
        );

        // list the storage's own tables, which leave out the memory databases' tables
        const own = await readTables(this.databases.connect([]));

        // close both, which leaves no relation below the memory namespace
        await Promise.all(opened.map((database) => database.close()));

        return Response.json({ rows, own, left: await this.databases.relations("memory") });
    }

    /** Store a folder and the rows referencing it in a namespace, the page deleting its folder. */
    async fillDropped(): Promise<void> {
        // migrate the tables
        const tables = [folderTwo, document, page, memo, link];
        const database = this.databases.connect(tables, { namespace: "dropped" });
        await database.migrate(tables, { scope: "space-1" });

        // write one row of each
        await database.transaction(async (transaction) => {
            // write the folder first, then the rows referencing it
            await transaction.insert(folderTwo).values({ id: "f" });
            await transaction.insert(document).values({ id: "d", folderId: "f" });
            await transaction.insert(page).values({ id: "p", documentId: "d" });
            await transaction.insert(memo).values({ id: "m", folderId: "f" });
            await transaction.insert(link).values({ id: "l", folderId: "f", pageId: "p" });
        });

        // delete a page's folder with it through a trigger, as tables with dependents do
        const [pages, folders] = [page, folderTwo].map(
            (table) => `"dropped.${table[TABLE].sqlName}"`,
        );
        this.databases.storage.sql.exec(
            `CREATE TRIGGER "dropped.page_folder" AFTER DELETE ON ${pages} BEGIN DELETE FROM ${folders} WHERE id = OLD.id; END`,
        );
    }

    /** Check emptiness past 100 tables, filter by 150 predicates, and log a 70-column row. */
    async limits(): Promise<Response> {
        // migrate 120 tables, a note and the wide logged table, writing one row of the first table
        const database = this.databases.connect([note, WIDE, ...MANY]);
        await database.migrate([note, WIDE, ...MANY], { scope: "space-1" });
        const [first] = MANY;
        await database.transaction(async (transaction) => {
            await transaction.insert(present(first, "the first table")).values({ id: "a" });
        });

        // read which of the 120 are empty, past the columns one statement answers
        const stored = await readTables(database);
        const many = stored.filter((name) => /many\d+$/u.test(name));
        const empty = await readEmpty(database, many);

        // read notes matching one of 150 predicates, past the expression depth of one chain
        await database.transaction(async (transaction) => {
            await transaction.insert(note).values({ id: "n149", title: "Last" });
        });
        const predicates = Array.from({ length: 150 }, (_, index) => eq(note.id, `n${index}`));
        const [head, ...rest] = predicates;
        const matched = await database
            .select()
            .from(note)
            .where(or(present(head, "a predicate"), ...rest));

        // read them again by a value of 2 kilobytes that 60 of the conditions repeat
        const long = "y".repeat(2048);
        const unequal = Array.from({ length: 60 }, () => sql`${note.title} <> ${long}`);
        const repeated = await database
            .select()
            .from(note)
            .where(and(or(present(head, "a predicate"), ...rest), ...unequal));

        // log a row of the wide table, past the arguments one JSON call takes
        const values = Object.fromEntries(
            Array.from({ length: 70 }, (_, index) => [`c${index}`, `v${index}`]),
        );
        await database.transaction(async (transaction) => {
            await transaction.insert(WIDE).values({ id: "w", ...values });
        });
        const { changes } = await database.log.read({ tables: [WIDE], after: 0 });
        const logged = changes.map((change) => Object.keys(Change.image(change) ?? {}).length);

        // insert 300 notes of a kilobyte each at once, past the 100 kilobytes one statement carries
        const bulk = Array.from({ length: 300 }, (_, index) => ({
            id: `b${index}`,
            title: "x".repeat(1024),
        }));
        await database.transaction(async (transaction) => {
            await transaction.insert(note).values(bulk);
        });
        const [counted] = await database.select({ count: count() }).from(note);

        return Response.json({
            empty: empty.size,
            matched,
            repeated,
            logged,
            notes: counted?.count,
        });
    }

    /** Write in a transaction, then refuse its client used past it while another runs. */
    async leaked(): Promise<Response> {
        // return the client of a committed transaction
        const database = this.databases.connect([note]);
        await database.migrate([note], { scope: "space-1" });
        const kept = await database.transaction(async (transaction) => {
            await transaction.insert(note).values({ id: "a", title: "Kept" });

            return transaction;
        });

        // refuse the stale client while a later transaction is open, which commits only its write
        const refused = await database.transaction(async (transaction) => {
            await transaction.insert(note).values({ id: "b", title: "Later" });

            return kept
                .insert(note)
                .values({ id: "c", title: "Leaked" })
                .then(
                    () => "written",
                    (error: unknown) => (error instanceof Error ? error.message : String(error)),
                );
        });
        const rows = await database.select().from(note).orderBy(note.id);

        return Response.json({ refused, rows });
    }

    /** Write rows binding more values or larger integers than the storage binds. */
    async parameters(): Promise<Response> {
        // write 80 notes with a quote and a marker in their titles in one insert of 160 values, split to bind within the limit
        const database = this.databases.connect([note, file]);
        await database.migrate([note, file], { scope: "space-1" });
        const notes = Array.from({ length: 80 }, (_, index) => ({
            id: `n${index.toString().padStart(2, "0")}`,
            title: `it's ${index}?`,
        }));
        await database.transaction((transaction) =>
            transaction.insert(note).values(notes).execute(),
        );

        // read them back in one statement of 80 values
        const rows = await database
            .select()
            .from(note)
            .where(
                inArray(
                    note.id,
                    notes.map((written) => written.id),
                ),
            )
            .orderBy(note.id);

        // write a file whose size a number cannot store exactly, and read the integer as text
        await database.transaction(
            async (transaction) =>
                await transaction
                    .insert(file)
                    .values({ id: "g", size: LARGE_SIZE, content: FILE_CONTENT }),
        );
        const [stored] = this.databases.storage.sql
            .exec(`SELECT CAST(size AS TEXT) AS size FROM "${file[TABLE].sqlName}"`)
            .toArray();

        // bind a boolean in a statement of its own, which the storage takes as a number
        const [bound] = await database.all(sql`SELECT typeof(${true}) AS boolean`);

        return Response.json({
            isEqual: JSON.stringify(rows) === JSON.stringify(notes),
            stored,
            bound,
        });
    }

    /** Provision, plan, apply, open, write, measure and destroy a workload database. */
    async host(): Promise<Response> {
        // provision the database and plan its tables as another object asks
        const placed = await this.databases.provision(RECORD);
        const record = { ...RECORD, reference: placed.reference };
        const desired = [entries.state()];
        const answered = await this.databases.answer(
            new Request("https://instance.test/.destack/cloudflare/database", {
                method: "POST",
                body: JSON.stringify({ operation: "plan", record, desired }),
            }),
            UNKEPT,
        );
        const plan = Plan.parse(await answered.json());

        // apply another object's reviewed plan, then write through the connector
        const digest = await Plan.digest(plan, this.environment.crypto);
        await this.databases.answer(
            new Request("https://instance.test/.destack/cloudflare/database", {
                method: "POST",
                body: JSON.stringify({ operation: "apply", record, desired, digest }),
            }),
            UNKEPT,
        );
        const binding = {
            resource: RECORD.id,
            kind: "database",
            provider: this.databases.provider,
            reference: placed.reference,
        };
        const rows = await (async () => {
            await using database = await durableObjectConnector(this.databases).connect(
                binding,
                entries,
                this.environment,
            );
            await database.transaction((transaction) =>
                transaction.insert(entry).values({ id: "a", title: "Kept" }).execute(),
            );

            return await database.select().from(entry);
        })();

        // measure the object's databases as another object asks
        const measuring = await this.databases.answer(
            new Request("https://instance.test/.destack/cloudflare/database", {
                method: "POST",
                body: JSON.stringify({ operation: "measure" }),
            }),
            UNKEPT,
        );
        const { bytes } = DurableObjectMeasurement.parse(await measuring.json());
        const isMeasured = bytes > 0 && bytes === this.databases.storage.sql.databaseSize;

        // destroy the database with every relation of its namespace
        await this.databases.destroy(record);
        const remaining = this.databases.storage.sql
            .exec(
                "SELECT count(*) AS count FROM sqlite_schema WHERE substr(name, 1, ?) = ?",
                RECORD.id.length + 1,
                `${RECORD.id}.`,
            )
            .toArray();

        return Response.json({
            reference: placed.reference,
            steps: plan.steps.map((step) => step.target),
            rows,
            isMeasured,
            remaining,
        });
    }

    /** Count the rows the storage's statements write and read, each in the next measure. */
    async rows(): Promise<Response> {
        // migrate the notes, leaving the migration's rows to a first measure
        const database = this.databases.connect([note]);
        await database.migrate([note], { scope: "space-1" });
        this.databases.measure();

        // write three notes, read them back, then measure nothing more
        await database.transaction(
            async (transaction) =>
                await transaction
                    .insert(note)
                    .values(["a", "b", "c"].map((id) => ({ id, title: id }))),
        );
        const written = this.databases.measure();
        const rows = await database.select().from(note);
        const read = this.databases.measure();
        const none = this.databases.measure();
        const counts = [written, read, none].map((each) => [each.rowsRead, each.rowsWritten]);

        return Response.json({ counts, notes: rows.length });
    }

    /** Read notes and a file through a reader of this object's database, refusing a write. */
    async reader(): Promise<Response> {
        // write two notes and a file
        const database = this.databases.connect([note, file]);
        await database.migrate([note, file], { scope: "space-1" });
        await database.transaction(
            async (transaction) =>
                await transaction
                    .insert(note)
                    .values(["a", "b"].map((id) => ({ id, title: `Note ${id}` }))),
        );
        await database.transaction(
            async (transaction) =>
                await transaction
                    .insert(file)
                    .values({ id: "f", size: FILE_SIZE, content: FILE_CONTENT }),
        );

        // read the file's bytes back from the storage
        const stored = await database.select().from(file);

        // read a note and the file by its size and bytes through the reader
        const reader = DurableObjectReader.connect(
            { fetch: (sent) => this.fetch(sent) },
            [note, file],
            this.environment,
        );
        const found = await reader
            .snapshot()
            .read(note)
            .findFirst({ where: { id: "b" } });
        const files = await reader
            .select()
            .from(file)
            .where(and(eq(file.size, FILE_SIZE), eq(file.content, FILE_CONTENT)));

        // write a note in a namespace of the object, and read it through a reader of that namespace
        const spaced = this.databases.connect([note], { namespace: "space-2" });
        await spaced.migrate([note], { scope: "space-1" });
        await spaced.transaction((transaction) =>
            transaction.insert(note).values({ id: "n", title: "Spaced" }).execute(),
        );
        const named = await DurableObjectReader.connect(
            { fetch: (sent) => this.fetch(sent) },
            [note],
            this.environment,
            "space-2",
        )
            .snapshot()
            .read(note)
            .findFirst({ where: { id: "n" } });

        // try to delete the notes through it
        const deleted = await new DurableObjectReader({ fetch: (sent) => this.fetch(sent) })
            .values(`DELETE FROM "${note[TABLE].sqlName}" RETURNING id`, [])
            .then(
                () => "deleted",
                (error: unknown) => (error instanceof Error ? error.message : String(error)),
            );
        const kept = await database.select().from(note).orderBy(note.id);

        // refuse any other operation sent where reads arrive
        const measured = await this.fetch(
            new Request(`https://object.test${CloudflarePath.database}`, {
                method: "POST",
                body: JSON.stringify({ operation: "measure" }),
            }),
        ).then(
            () => "measured",
            (error: unknown) => (error instanceof Error ? error.message : String(error)),
        );

        return Response.json({
            found,
            named,
            measured,
            files: files.map((row) => [row.id, row.size.toString(), row.content.toHex()]),
            stored: stored.map((row) => row.content.toHex()),
            deleted,
            kept: kept.map((row) => row.id),
        });
    }

    /** Store two databases of one declaration in the storage, each with namespace and log. */
    async namespaces(): Promise<Response> {
        // migrate the same table in two namespaces, each logged in its scope
        const databases = [
            this.databases.connect([entry, playlist], { namespace: "first" }),
            this.databases.connect([entry, playlist], { namespace: "second" }),
        ];
        for (const [index, database] of databases.entries()) {
            await database.migrate([entry, playlist], { scope: `space-${index + 1}` });
            await database.transaction(async (transaction) => {
                await transaction.insert(entry).values({ id: "a", title: `Entry ${index + 1}` });
                await transaction
                    .insert(playlist)
                    .values({ id: "p", tracks: [{ title: `Track ${index + 1}` }] });
            });
        }

        // read each database's rows, index entries, logged changes and plan
        const tracks = playlist[TABLE].entryTable("playlist_track");
        const read = await Promise.all(
            databases.map(async (database) => ({
                rows: await database.select().from(entry),
                tracks: await database.select().from(tracks),
                changes: (await database.log.read({ tables: [entry], after: 0 })).changes.map(
                    (change) => [change.operation, change.scope, Change.image(change)],
                ),
                steps: (await database.plan({ declared: NOTE_STATE }, DATABASE_MANAGER)).steps.map(
                    (step) => step.target,
                ),
            })),
        );

        return Response.json(read);
    }

    /** Search the cards of two namespaces, indexed by a migration and by changing them all. */
    async search(): Promise<Response> {
        // store the cards of each namespace before their title is searched
        const found: unknown[] = [];
        for (const namespace of ["first", "second"]) {
            const plain = this.databases.connect([plainCard], { namespace });
            await plain.migrate([plainCard], { scope: `space-${namespace}` });
            const ids = Array.from({ length: CARDS }, (_, index) => `C-${String(index)}`);
            await plain.transaction((transaction) =>
                transaction
                    .insert(plainCard)
                    .values(ids.map((id) => ({ id, title: `${namespace} 東京都庁 ${id}` })))
                    .execute(),
            );

            // search them, then change them all and search them again
            const database = this.databases.connect([card], { namespace });
            await database.migrate([card], { scope: `space-${namespace}` });
            const search = async (typed: string) => {
                const relevance = Expression.relevance(["title"], typed);
                const rows = await database
                    .select({ id: card.id, score: Expression.select(relevance, card) })
                    .from(card)
                    .where(Condition.render({ SEARCH: typed }, card));

                return [rows.length, rows.find(({ id }) => id === "C-7")?.score];
            };
            const filled = [await search(namespace), await search("都庁"), await search("c 7")];
            await database.transaction(
                async (transaction) =>
                    await transaction.update(card).set({ title: `Łódź ${namespace}` }),
            );
            const changed = [await search("lodz"), await search("都庁")];
            const index = present(card[TABLE].fullText, "the cards' index");
            found.push({ filled, changed, terms: await index.terms(database, "lodx") });
        }

        return Response.json(found);
    }

    /** Migrate, write, roll back a failed nested transaction, and read the notes back. */
    async notes(): Promise<Response> {
        // migrate the table and write a note
        const database = this.databases.connect([note]);
        await database.migrate([note], { scope: "space-1" });
        await database.transaction((transaction) =>
            transaction.insert(note).values({ id: "a", title: "Kept" }).execute(),
        );

        // commit the transaction's write when a nested transaction fails
        await database.transaction(async (transaction) => {
            await transaction.insert(note).values({ id: "b", title: "Outer" });
            await transaction
                .transaction(async (nested) => {
                    await nested.insert(note).values({ id: "c", title: "Undone" });
                    throw new Error("undo the nested write");
                })
                .catch(() => undefined);
        });
        await database.transaction((transaction) =>
            transaction.update(note).set({ title: "Changed" }).where(eq(note.id, "a")).execute(),
        );

        // read every note
        const rows = await database.select().from(note).orderBy(note.id);

        return Response.json(rows);
    }
}

/** The Worker routing every request to the one notes object. */
export default {
    /** Forward each request to the one notes object. */
    fetch(
        request: Request,
        bindings: {
            readonly NOTES: {
                readonly idFromName: (name: string) => unknown;
                readonly get: (id: unknown) => {
                    readonly fetch: (request: Request) => Promise<Response>;
                };
            };
        },
    ) {
        return bindings.NOTES.get(bindings.NOTES.idFromName("notes")).fetch(request);
    },
};
