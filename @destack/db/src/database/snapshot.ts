import { canonicalize, Digest, Edition, type JsonObject, present, schema } from "@destack/schema";
import { Pipe } from "@destack/environment";
import type { ContentStore } from "@destack/resource";
import { LogPosition } from "../log/position.ts";
import { Key } from "../query/key.ts";
import { Order } from "../query/order.ts";
import { and, sql, type SQLWrapper } from "../sql/index.ts";
import type { Row } from "../table/row.ts";
import { TABLE, Table } from "../table/table.ts";
import type { DatabaseConnection, DatabaseEnvironment } from "./connection.ts";

/** The rows of one read of a snapshot: 128 rows of about 500 B are 64 kB, read in about 1 ms. */
const READ_ROWS = 128;

/**
 * The shift that leaves a key hash's high 7 bits, which end a page of 128 rows on average.
 *
 * A changed row writes its page again: 128 rows of about 500 B are 64 kB before compression.
 * A page adds about 200 B to the manifest, so a million rows add 7,800 pages, or 1.6 MB.
 */
const PAGE_BOUNDARY_SHIFT = 25;

/** The most rows of a page that no row ends sooner: 1024, missed once in e^8 pages. */
const PAGE_MAX_ROWS = 1024;

/** The FNV-1a 32-bit offset basis. */
const FNV_OFFSET = 0x811c9dc5;

/** The FNV-1a 32-bit prime. */
const FNV_PRIME = 0x01000193;

/** The format of a page's blob: raw deflate, whose bytes have no header of their platform. */
const PAGE_COMPRESSION = "deflate-raw";

/** The bytes of pages a writer gathers into one pack: 4 MiB, about 1,000 compressed pages. */
const PACK_BYTES = 4 * 1024 * 1024;

/** What a snapshot's blobs are written and read with. */
export type PageEnvironment = Pick<DatabaseEnvironment, "compression" | "crypto">;

/** Rewrite a row of a table, such as wrapping its host-bound values for another host. */
export type RowRewrite = (table: Table, row: Row) => Promise<Row>;

/** The rows a page starts from: its rows in key order, and their canonical JSON. */
export interface PageContent {
    /** The rows, in key order. */
    readonly rows: readonly Row[];
    /** The rows as canonical JSON, which the page's digest covers. */
    readonly text: string;
}

/** A page of a table's encoded rows. */
const pageSchema = schema.object({
    /** The digest of the rows as canonical JSON, by which two snapshots compare. */
    rows: Digest,
    /** The digest of the compressed rows, by which a store has them. */
    blob: Digest,
});
/** A page of a table's encoded rows. */
export type SnapshotPage = schema.Infer<typeof pageSchema>;

/** A page of a table's encoded rows. */
export const SnapshotPage = Object.assign(pageSchema, {
    /** Read a table's rows in key order, in pages. */
    list(
        database: DatabaseConnection,
        table: Table,
        options: { readonly where?: SQLWrapper | undefined; readonly rewrite?: RowRewrite } = {},
    ): AsyncGenerator<PageContent> {
        return SnapshotPage.split(table, rowsOf(database, table, options));
    },

    /** Select the next rows of a table in key order, after a row if given. */
    select(
        database: DatabaseConnection,
        table: Table,
        { where, after }: { readonly where?: SQLWrapper | undefined; readonly after?: Row },
    ) {
        // seek along the key alone, as another index would sort every row again for each read
        const order = Order.complete([], table);
        const filter = where === undefined ? sql`TRUE` : sql`(${where}) IS TRUE`;
        const seek = after === undefined ? undefined : Order.after(order, table, after);

        return database
            .select()
            .from(table)
            .where(and(filter, seek))
            .orderBy(...Order.render(order, table))
            .limit(READ_ROWS);
    },

    /** Split rows in key order into pages that end by their keys, so an update moves none. */
    async *split(
        table: Table,
        batches: AsyncIterable<readonly Row[]>,
    ): AsyncGenerator<PageContent> {
        // end a page after a key that hashes to a break or at its most rows
        let page: { readonly rows: Row[]; readonly texts: string[] } = { rows: [], texts: [] };
        for await (const rows of batches) {
            for (const row of rows) {
                const key = canonicalize(Key.tuple(table, row));
                page.rows.push(row);
                page.texts.push(canonicalize(table[TABLE].encode(row)));
                if (fnv(key) >>> PAGE_BOUNDARY_SHIFT === 0 || page.rows.length === PAGE_MAX_ROWS) {
                    yield { rows: page.rows, text: `[${page.texts.join(",")}]` };
                    page = { rows: [], texts: [] };
                }
            }
        }

        // end the last page
        if (page.rows.length > 0) {
            yield { rows: page.rows, text: `[${page.texts.join(",")}]` };
        }
    },

    /** Compress a page's rows into the page and the bytes of its blob. */
    async compress(
        { text }: Pick<PageContent, "text">,
        environment: PageEnvironment,
    ): Promise<{ readonly page: SnapshotPage; readonly bytes: Uint8Array<ArrayBuffer> }> {
        // compress the canonical JSON
        const rows = new TextEncoder().encode(text);
        const compressed = Pipe.through(
            new Blob([rows]).stream(),
            environment.compression.compress(PAGE_COMPRESSION),
        );
        const bytes = new Uint8Array(await new Response(compressed).arrayBuffer());

        // digest the rows and the blob
        const page = {
            rows: await Digest.of(rows, environment.crypto),
            blob: await Digest.of(bytes, environment.crypto),
        };

        return { page, bytes };
    },

    /** Read a page's encoded rows from a store, of the edition that they were written at. */
    async encoded(
        store: Pick<ContentStore, "read">,
        page: SnapshotPage,
        environment: PageEnvironment,
    ): Promise<JsonObject[]> {
        // decompress the blob
        const compressed = new Blob(await Array.fromAsync(store.read(page.blob), copied));
        const rows = Pipe.through(
            compressed.stream(),
            environment.compression.decompress(PAGE_COMPRESSION),
        );
        const text = await new Response(rows).text();

        // require a list of objects, whose values are JSON as they were parsed
        const parsed: unknown = JSON.parse(text);
        if (!isRows(parsed)) {
            throw new TypeError(`page '${page.rows}' is invalid: not a list of rows`);
        }

        return parsed;
    },
});

/** A snapshot of a database's rows at one moment. */
const snapshotSchema = schema
    .object({
        /** The position of the database's log at the moment. */
        position: LogPosition,
        /** The pages of each table in key order, by its SQL name. */
        tables: schema.record(schema.string(), schema.array(pageSchema)),
        /** The edition of each table's rows, by its SQL name. */
        editions: schema.record(schema.string(), Edition),
    })
    .refine(
        ({ tables, editions }) =>
            Object.keys(tables).every((name) => Object.hasOwn(editions, name)),
        { error: "snapshot is invalid: a table lacks its edition" },
    );
/** A snapshot of a database's rows at one moment. */
export type DatabaseSnapshot = schema.Infer<typeof snapshotSchema>;

/** A snapshot of a database's rows at one moment. */
export const DatabaseSnapshot = Object.assign(snapshotSchema, {
    /** Store a snapshot. */
    write(store: Pick<ContentStore, "write">, snapshot: DatabaseSnapshot): Promise<Digest> {
        return store.write(new Blob([canonicalize(snapshot)]).stream());
    },

    /** Read a snapshot from a store. */
    async read(store: Pick<ContentStore, "read">, digest: Digest): Promise<DatabaseSnapshot> {
        const text = await new Blob(await Array.fromAsync(store.read(digest), copied)).text();

        return snapshotSchema.parse(JSON.parse(text));
    },

    /** Read a table's rows of a snapshot, a page at a time. */
    async *rows(
        store: Pick<ContentStore, "read">,
        snapshot: Pick<DatabaseSnapshot, "tables" | "editions">,
        table: Table,
        environment: PageEnvironment,
    ): AsyncGenerator<Row[]> {
        for await (const rows of DatabaseSnapshot.encoded(store, snapshot, table, environment)) {
            yield rows.map((row) => Table.decode(table, row));
        }
    },

    /** Read a table's encoded rows at its edition, all pages or those given, a page at a time. */
    async *encoded(
        store: Pick<ContentStore, "read">,
        { tables, editions }: Pick<DatabaseSnapshot, "tables" | "editions">,
        table: Table,
        environment: PageEnvironment,
        pages: readonly SnapshotPage[] = tables[table[TABLE].sqlName] ?? [],
    ): AsyncGenerator<JsonObject[]> {
        // skip a table that the snapshot lacks
        const { sqlName } = table[TABLE];
        if (pages.length === 0) {
            return;
        }

        // upgrade the rows of each page
        const edition = present(editions[sqlName], `the edition of '${sqlName}'`);
        for (const page of pages) {
            const rows = await SnapshotPage.encoded(store, page, environment);
            yield rows.map((row) => table[TABLE].upgrade(row, edition));
        }
    },

    /** Count the rows of a table by its SQL name, also of one that no database here has, or all. */
    async count(
        store: Pick<ContentStore, "read">,
        { tables }: DatabaseSnapshot,
        environment: PageEnvironment,
        name?: string,
    ): Promise<number> {
        // count the rows of each page
        const pages = name === undefined ? Object.values(tables).flat() : (tables[name] ?? []);
        let total = 0;
        for (const page of pages) {
            total += (await SnapshotPage.encoded(store, page, environment)).length;
        }

        return total;
    },

    /** Write the rows of some tables anew, and leave the other tables as they are. */
    async map(
        store: Pick<ContentStore, "read" | "fetch">,
        snapshot: DatabaseSnapshot,
        tables: readonly Table[],
        change: (table: Table, rows: AsyncIterable<Row[]>) => AsyncIterable<readonly Row[]>,
        environment: PageEnvironment,
    ): Promise<DatabaseSnapshot> {
        // split each table's rows again, as pages end by the keys they have
        const writer = new PageWriter(store, environment);
        const written = { ...snapshot.tables };
        const editions = { ...snapshot.editions };
        for (const table of tables) {
            const rows = DatabaseSnapshot.rows(store, snapshot, table, environment);
            const pages: SnapshotPage[] = [];
            for await (const page of SnapshotPage.split(table, change(table, rows))) {
                pages.push(await writer.write(page));
            }
            written[table[TABLE].sqlName] = pages;
            editions[table[TABLE].sqlName] = table[TABLE].edition;
        }
        await writer.flush();

        return { ...snapshot, tables: written, editions };
    },
});

/** Writes pages into a store, gathered into packs of those the store lacks. */
export class PageWriter {
    /** The store the pages go to. */
    readonly #store: Pick<ContentStore, "fetch">;
    /** The compression and digests. */
    readonly #environment: PageEnvironment;
    /** The pages that the store has, by the digest of their rows. */
    readonly #base: ReadonlyMap<Digest, SnapshotPage>;
    /** The bytes of the pages for the next pack, by digest. */
    readonly #gathered = new Map<Digest, Uint8Array<ArrayBuffer>>();
    /** How many bytes those pages have. */
    #size = 0;

    /** Write pages into a store, without those that a snapshot in it has. */
    constructor(
        store: Pick<ContentStore, "fetch">,
        environment: PageEnvironment,
        base?: Pick<DatabaseSnapshot, "tables">,
    ) {
        this.#store = store;
        this.#environment = environment;
        this.#base = new Map(
            Object.values(base?.tables ?? {}).flatMap((pages) =>
                pages.map((page) => [page.rows, page] as const),
            ),
        );
    }

    /** Write a page, which the store has once the writer is flushed. */
    async write(content: Pick<PageContent, "text">): Promise<SnapshotPage> {
        // reuse a page with the same rows
        if (this.#base.size > 0) {
            const rows = new TextEncoder().encode(content.text);
            const page = this.#base.get(await Digest.of(rows, this.#environment.crypto));
            if (page !== undefined) {
                return page;
            }
        }

        // gather the page
        const { page, bytes } = await SnapshotPage.compress(content, this.#environment);
        if (!this.#gathered.has(page.blob)) {
            this.#gathered.set(page.blob, bytes);
            this.#size += bytes.byteLength;
        }

        // store a full pack
        if (this.#size >= PACK_BYTES) {
            await this.flush();
        }

        return page;
    }

    /** Store the gathered pages. */
    async flush(): Promise<void> {
        // hand them over by digest
        const gathered = this.#gathered;
        await this.#store.fetch([...gathered.keys()], {
            batch: async function* (digests) {
                for (const digest of digests) {
                    const bytes = present(gathered.get(digest), `the page '${digest}'`);
                    yield { digest, size: bytes.byteLength, body: new Blob([bytes]).stream() };
                }
            },
        });

        // start the next pack
        gathered.clear();
        this.#size = 0;
    }
}

/** Read a table's rows in key order, in batches, each row rewritten if given. */
async function* rowsOf(
    database: DatabaseConnection,
    table: Table,
    options: { readonly where?: SQLWrapper | undefined; readonly rewrite?: RowRewrite },
): AsyncGenerator<Row[]> {
    const { where, rewrite } = options;
    let last: Row | undefined;
    do {
        // read the rows past the last row
        const rows: Row[] = await SnapshotPage.select(database, table, {
            where,
            ...(last === undefined ? {} : { after: last }),
        });
        last = rows.length === READ_ROWS ? rows.at(-1) : undefined;

        // rewrite them in order
        const rewritten: Row[] = [];
        for (const row of rows) {
            rewritten.push(rewrite === undefined ? row : await rewrite(table, row));
        }
        yield rewritten;
    } while (last !== undefined);
}

/** Copy a chunk's bytes out of shared memory, which a blob refuses. */
function copied(chunk: Uint8Array): Uint8Array<ArrayBuffer> {
    return new Uint8Array(chunk);
}

/** Hash text with FNV-1a over its UTF-16 code units. */
function fnv(text: string): number {
    let hash = FNV_OFFSET;
    for (let index = 0; index < text.length; index++) {
        hash = Math.imul(hash ^ text.charCodeAt(index), FNV_PRIME);
    }

    return hash >>> 0;
}

/** Report whether a parsed page is a list of objects, whose values are JSON. */
function isRows(value: unknown): value is JsonObject[] {
    return (
        Array.isArray(value) &&
        value.every(
            (row: unknown) => typeof row === "object" && row !== null && !Array.isArray(row),
        )
    );
}
