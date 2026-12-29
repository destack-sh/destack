import { canonicalize, Digest, type JsonObject, present, schema } from "@destack/schema";
import { Pipe } from "@destack/environment";
import type { ContentStore } from "@destack/resource";
import { LogPosition } from "../log/position.ts";
import { TableState } from "../migration/state.ts";
import { Order } from "../query/order.ts";
import { and, sql, type SQLWrapper } from "../sql/index.ts";
import type { Row } from "../table/row.ts";
import { Column } from "../table/column.ts";
import { TABLE, Table } from "../table/table.ts";
import type { DatabaseConnection, DatabaseEnvironment } from "./connection.ts";

/** The rows one read of a snapshot takes: 128 rows of about 500 B are 64 kB, read in about 1 ms. */
const READ_ROWS = 128;

/**
 * The shift that leaves a row hash's high 7 bits, which end a page of 128 rows on average.
 *
 * A changed row writes its page again: 128 rows of about 500 B are 64 kB before compression.
 * A page takes about 200 B of the manifest, so a million rows add 7,800 pages, or 1.6 MB, to it.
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
type PageEnvironment = Pick<DatabaseEnvironment, "compression" | "crypto">;

/** The encoded rows of a page. */
const EncodedRows = schema.array(schema.jsonObject());

/** Rewrite a row of a table, such as wrapping its host-bound values for another host. */
export type RowRewrite = (table: Table, row: Row) => Promise<Row>;

/** The rows a page starts from: its rows in key order, and their canonical JSON. */
export interface PageContent {
    /** The rows, in key order. */
    readonly rows: readonly Row[];
    /** The rows as canonical JSON, which the page's digest covers. */
    readonly text: string;
    /** The key of the first row. */
    readonly first: JsonObject;
}

/** A page of a table's encoded rows. */
const pageSchema = schema.object({
    /** The digest of the rows as canonical JSON, by which two snapshots compare. */
    rows: Digest,
    /** The digest of the compressed rows, by which a store has them. */
    blob: Digest,
    /** The key of the first row, by which a key finds its page. */
    first: schema.jsonObject(),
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

    /** Split a table's rows in key order into pages that end where a row's hash breaks. */
    async *split(
        table: Table,
        batches: AsyncIterable<readonly Row[]>,
    ): AsyncGenerator<PageContent> {
        // end a page after a row that hashes to a break or at its most rows
        let page: { readonly rows: Row[]; readonly texts: string[] } = { rows: [], texts: [] };
        for await (const rows of batches) {
            for (const row of rows) {
                const text = canonicalize(table[TABLE].encode(row));
                page.rows.push(row);
                page.texts.push(text);
                if (fnv(text) >>> PAGE_BOUNDARY_SHIFT === 0 || page.rows.length === PAGE_MAX_ROWS) {
                    yield contentOf(table, page.rows, page.texts);
                    page = { rows: [], texts: [] };
                }
            }
        }

        // end the last page
        if (page.rows.length > 0) {
            yield contentOf(table, page.rows, page.texts);
        }
    },

    /** Compress a page's rows, answering the page and the bytes of its blob. */
    async compress(
        { text, first }: Pick<PageContent, "text" | "first">,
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
            first,
        };

        return { page, bytes };
    },

    /** Read a page's rows from a store. */
    async read(
        store: Pick<ContentStore, "read">,
        page: SnapshotPage,
        table: Table,
        environment: PageEnvironment,
    ): Promise<Row[]> {
        const rows = await SnapshotPage.encoded(store, page, environment);

        return rows.map((row) => Table.decode(table, row));
    },

    /** Read a page's encoded rows from a store. */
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

        return EncodedRows.parse(JSON.parse(text));
    },
});

/** A table of a snapshot: how it was applied, and its rows. */
const SnapshotTable = schema.object({
    /** The manager that applied the table. */
    manager: schema.string(),
    /** The applied state, which describes the encoded rows. */
    state: TableState,
    /** The pages of encoded rows in key order, none for a table that triggers fill. */
    pages: schema.array(pageSchema),
});
/** A table of a snapshot: how it was applied, and its rows. */
export type SnapshotTable = schema.Infer<typeof SnapshotTable>;

/** A snapshot of a database's rows at one moment. */
const manifestSchema = schema.object({
    /** The position of the database's log at the moment. */
    position: LogPosition,
    /** The tables by their SQL names. */
    tables: schema.record(schema.string(), SnapshotTable),
});
/** A snapshot of a database's rows at one moment. */
export type SnapshotManifest = schema.Infer<typeof manifestSchema>;

/** A snapshot of a database's rows at one moment. */
export const SnapshotManifest = Object.assign(manifestSchema, {
    /** Store a manifest. */
    write(store: Pick<ContentStore, "write">, manifest: SnapshotManifest): Promise<Digest> {
        return store.write(new Blob([canonicalize(manifest)]).stream());
    },

    /** Read a manifest from a store. */
    async read(store: Pick<ContentStore, "read">, digest: Digest): Promise<SnapshotManifest> {
        const text = await new Blob(await Array.fromAsync(store.read(digest), copied)).text();

        return manifestSchema.parse(JSON.parse(text));
    },

    /** List the blobs of a snapshot's pages. */
    pages(manifest: SnapshotManifest): Digest[] {
        return Object.values(manifest.tables).flatMap(({ pages }) =>
            pages.map((page) => page.blob),
        );
    },

    /**
     * List the blobs a snapshot's rows reference, each once.
     *
     * Leaves out a blob the store lacks where its column keeps blobs only under a condition.
     */
    async *blobs(
        store: Pick<ContentStore, "read" | "missing">,
        digest: Digest,
        environment: PageEnvironment,
    ): AsyncGenerator<Digest> {
        const listed = new Set<Digest>();
        const { tables } = await SnapshotManifest.read(store, digest);
        for (const { state, pages } of Object.values(tables)) {
            // find the columns with digests, passing over a table without any
            const columns = state.table.columns.flatMap(({ name, blob }) =>
                blob === undefined
                    ? []
                    : [
                          {
                              property: present(
                                  state.properties[name],
                                  `the property of '${name}'`,
                              ),
                              blob,
                          },
                      ],
            );
            if (columns.length === 0) {
                continue;
            }

            for (const page of pages) {
                const rows = await SnapshotPage.encoded(store, page, environment);
                for (const { property, blob } of columns) {
                    // read the digests listed by no earlier row
                    const found = new Set(
                        rows.flatMap((row) => Column.digestsAt(row[property], blob.path)),
                    ).difference(listed);

                    // leave out those a condition let go
                    const missing =
                        blob.isConditional === true ? await store.missing([...found]) : [];
                    for (const each of found.difference(new Set(missing))) {
                        listed.add(each);
                        yield each;
                    }
                }
            }
        }
    },

    /** Fetch the pages a base lacks through a store that retains what it reads, in batches. */
    async fetch(
        store: Pick<ContentStore, "read" | "batch">,
        digest: Digest,
        base?: Digest,
    ): Promise<void> {
        // list the pages of the snapshot, then leave out the base's
        const blobs = new Set(SnapshotManifest.pages(await SnapshotManifest.read(store, digest)));
        const earlier =
            base === undefined
                ? []
                : SnapshotManifest.pages(await SnapshotManifest.read(store, base));
        for (const blob of earlier) {
            blobs.delete(blob);
        }

        // read them once
        for await (const { body } of store.batch([...blobs])) {
            await Array.fromAsync(body);
        }
    },
});

/** Writes pages into a store, gathered into packs of those the store lacks. */
export class PageWriter {
    /** The store the pages go to. */
    readonly #store: Pick<ContentStore, "fetch">;
    /** The compression and digests. */
    readonly #environment: PageEnvironment;
    /** The bytes of the pages for the next pack, by digest. */
    readonly #gathered = new Map<Digest, Uint8Array<ArrayBuffer>>();
    /** How many bytes those pages have. */
    #size = 0;

    /** Write pages into a store. */
    constructor(store: Pick<ContentStore, "fetch">, environment: PageEnvironment) {
        this.#store = store;
        this.#environment = environment;
    }

    /** Write a page, which the store has once the writer is flushed. */
    async write(content: Pick<PageContent, "text" | "first">): Promise<SnapshotPage> {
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

/** Join a page's rows and their texts, with the key of the first row. */
function contentOf(table: Table, rows: readonly Row[], texts: readonly string[]): PageContent {
    // encode the first row's key
    const definition = table[TABLE];
    const encoded = definition.encode(present(rows[0], "the first row of a page"));
    const first = Object.fromEntries(
        definition.key.map((property) => [
            property,
            present(encoded[property], `the key value '${property}'`),
        ]),
    );

    return { rows, text: `[${texts.join(",")}]`, first };
}

/** Copy a chunk's bytes, as a blob takes no shared memory. */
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
