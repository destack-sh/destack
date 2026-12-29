import { BucketManifest } from "@destack/bucket/provider";
import { LogPosition, Order, type Row, TABLE, Table, TableState } from "@destack/db";
import { SnapshotManifest, SnapshotPage, type SnapshotTable } from "@destack/db/database";
import { type Environment, Pipe } from "@destack/environment";
import { Tarball, TarballEntry } from "@destack/package/archive";
import { bucket, database } from "@destack/installation/object";
import type { ContentStore } from "@destack/resource";
import { ResourceError } from "@destack/resource/error";
import { canonicalize, Digest, Format, found, type JsonObject, schema } from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";
import { MachineError } from "../error/index.ts";
import { SpaceManifest } from "./manifest.ts";

/** The format of a space's file, raised when its entries change. */
export const ARCHIVE_FORMAT = new Format("@destack/machine", "archive", { current: 1, oldest: 1 });

/** The path of the first entry. */
const HEADER_PATH = "space.json";

/** The start of the path of content by digest. */
const BLOB_PATH = "blob/";

/** How many blobs one read of the store lists, whose digests take 64 KiB. */
const BATCH_BLOBS = 1024;

/** What the first entry says. */
const ArchiveHeader = schema.object({
    /** The file's format. */
    format: ARCHIVE_FORMAT.field(),
    /** The space. */
    space: schema.identifier("space"),
    /** The moment of the rows, in UTC epoch milliseconds. */
    createdAt: schema.number().int(),
    /** The position of the database's log at the moment. */
    position: LogPosition,
    /** The tables by their SQL names, each with its manager and its applied state. */
    tables: schema.record(
        schema.string(),
        schema.object({
            /** The manager that applied the table. */
            manager: schema.string(),
            /** The applied state, which describes the rows. */
            state: TableState,
            /** How many rows it has. */
            count: schema.number().int().nonnegative(),
        }),
    ),
    /** The installations by name. */
    installations: SpaceManifest.shape.installations,
    /** The resources with content beside the database, each with the digest of its snapshot. */
    resources: SpaceManifest.shape.resources,
    /** What the rows and the resources leave out: values of a column, or whole rows. */
    omitted: schema.array(
        schema.object({
            /** The table's SQL name. */
            table: schema.string(),
            /** The column's property, absent for whole rows. */
            column: schema.string().exactOptional(),
            /** How many values or rows. */
            count: schema.number().int().positive(),
        }),
    ),
});
/** What the first entry says. */
type ArchiveHeader = schema.Infer<typeof ArchiveHeader>;

/** What an archive reads its content from and stores it in. */
type ArchiveStore = Pick<ContentStore, "read" | "write" | "batch" | "missing">;

/** What an archive runs with. */
type ArchiveEnvironment = Pick<Environment, "compression" | "crypto">;

/** What a table's rows take in the file. */
interface TableSize {
    /** The bytes of its lines. */
    readonly size: number;
    /** How many rows it has. */
    readonly count: number;
    /** The properties its lines leave out. */
    readonly properties: ReadonlySet<string>;
    /** The values left out, by column property. */
    readonly omitted: ReadonlyMap<string, number>;
}

/** The values left out of a table. */
interface TableOmission {
    /** The table's SQL name. */
    readonly table: string;
    /** How many rows are left out whole. */
    readonly rows?: number;
    /** How many values are left out, by column property. */
    readonly omitted: ReadonlyMap<string, number>;
}

/** Content written again without its sensitive values. */
interface Copy {
    /** The size in bytes. */
    readonly size: number;
    /** Give the bytes. */
    readonly read: () => AsyncIterable<Uint8Array<ArrayBuffer>>;
}

/** The content of a space's resources without its sensitive values. */
class ArchiveContent implements Pick<ContentStore, "read" | "missing"> {
    /** Where the content lies. */
    readonly #store: Pick<ArchiveStore, "read" | "batch" | "missing">;
    /** The compression and digests. */
    readonly #environment: ArchiveEnvironment;
    /** The content that replaces some of the store's, by its own digest. */
    readonly #copies = new Map<Digest, Copy>();
    /** The values left out so far. */
    readonly #omitted: TableOmission[] = [];

    /** Read the content of a store. */
    constructor(
        store: Pick<ArchiveStore, "read" | "batch" | "missing">,
        environment: ArchiveEnvironment,
    ) {
        this.#store = store;
        this.#environment = environment;
    }

    /** The values left out so far. */
    get omitted(): readonly TableOmission[] {
        return this.#omitted;
    }

    /** Find a resource's snapshot without sensitive values: its own where it has none. */
    async snapshot({ resource, snapshot }: SpaceManifest["resources"][number]): Promise<Digest> {
        const type = ObjectTypeReference.key(resource);
        // copy a database's rows
        if (type === ObjectTypeReference.key(database.typeReference)) {
            return await this.#rows(snapshot);
        }
        // copy the rows of a bucket's catalogue
        else if (type === ObjectTypeReference.key(bucket.typeReference)) {
            const manifest = await BucketManifest.read(this.#store, snapshot);
            const catalogue = await this.#rows(manifest.catalogue);

            return catalogue === manifest.catalogue
                ? snapshot
                : await BucketManifest.write(this.#copying(), { ...manifest, catalogue });
        }
        // take any other as it is
        else {
            return snapshot;
        }
    }

    /** Read content, a copy or the store's. */
    read(digest: Digest): AsyncIterable<Uint8Array> {
        return this.#copies.get(digest)?.read() ?? this.#store.read(digest);
    }

    /** List the digests of neither a copy nor the store. */
    async missing(digests: readonly Digest[]): Promise<readonly Digest[]> {
        return await this.#store.missing(digests.filter((digest) => !this.#copies.has(digest)));
    }

    /** Give content as entries of a file. */
    async *entries(digests: AsyncIterable<Digest>): AsyncGenerator<TarballEntry> {
        // give each copy, and the store's in batches
        let batch: Digest[] = [];
        for await (const digest of digests) {
            const copy = this.#copies.get(digest);
            if (copy === undefined) {
                batch.push(digest);
            } else {
                yield { path: `${BLOB_PATH}${digest}`, size: copy.size, body: copy.read() };
            }
            if (batch.length === BATCH_BLOBS) {
                yield* this.#batch(batch);
                batch = [];
            }
        }

        // give the last batch
        yield* this.#batch(batch);
    }

    /** Give some of the store's content as entries. */
    async *#batch(digests: readonly Digest[]): AsyncGenerator<TarballEntry> {
        for await (const { digest, size, body } of this.#store.batch(digests)) {
            yield { path: `${BLOB_PATH}${digest}`, size, body };
        }
    }

    /** List a snapshot's tables apart from those whose rows stay in the space, which it counts. */
    async tables(digest: Digest): Promise<SnapshotManifest["tables"]> {
        // sort the tables by where their rows may go
        const { tables } = await SnapshotManifest.read(this.#store, digest);
        const included: SnapshotManifest["tables"] = {};
        for (const [name, table] of Object.entries(tables)) {
            // take the table
            if (table.state.snapshot !== "space") {
                included[name] = table;
                continue;
            }

            // count the rows that stay
            let rows = 0;
            for (const page of table.pages) {
                rows += (await SnapshotPage.encoded(this.#store, page, this.#environment)).length;
            }
            this.#omitted.push({ table: name, rows, omitted: new Map() });
        }

        return included;
    }

    /** Store a snapshot of some of its tables as a copy. */
    async database(digest: Digest, tables: SnapshotManifest["tables"]): Promise<Digest> {
        const { position } = await SnapshotManifest.read(this.#store, digest);

        return await SnapshotManifest.write(this.#copying(), { position, tables });
    }

    /** Copy a snapshot of rows with values to leave out, answering its own digest without any. */
    async #rows(digest: Digest): Promise<Digest> {
        // copy the pages with values to leave out
        const manifest = await SnapshotManifest.read(this.#store, digest);
        const included = await this.tables(digest);
        const tables: Record<string, SnapshotTable> = {};
        let total = Object.keys(manifest.tables).length - Object.keys(included).length;
        for (const [name, table] of Object.entries(included)) {
            const sensitive = omittedOf(table.state, manifest.tables);
            const omitted = new Map<string, number>();
            const pages: SnapshotPage[] = [];
            for (const page of sensitive.size === 0 ? [] : table.pages) {
                const rows = await SnapshotPage.encoded(this.#store, page, this.#environment);
                const count = countValues(rows, sensitive, omitted);
                pages.push(count === 0 ? page : await this.#page(page, sensitive));
                total += count;
            }
            tables[name] = sensitive.size === 0 ? table : { ...table, pages };
            this.#omitted.push({ table: name, omitted });
        }

        return total === 0
            ? digest
            : await SnapshotManifest.write(this.#copying(), { ...manifest, tables });
    }

    /** Copy a page without sensitive values, to be written again at each read. */
    async #page(page: SnapshotPage, sensitive: ReadonlySet<string>): Promise<SnapshotPage> {
        const { copy, bytes } = await this.#written(page, sensitive);
        this.#copies.set(copy.blob, {
            size: bytes.byteLength,
            read: () => this.#bytes(page, sensitive),
        });

        return copy;
    }

    /** Give the bytes of a page's copy. */
    async *#bytes(
        page: SnapshotPage,
        sensitive: ReadonlySet<string>,
    ): AsyncGenerator<Uint8Array<ArrayBuffer>> {
        yield (await this.#written(page, sensitive)).bytes;
    }

    /** Write a page's rows without sensitive values. */
    async #written(
        page: SnapshotPage,
        sensitive: ReadonlySet<string>,
    ): Promise<{ readonly copy: SnapshotPage; readonly bytes: Uint8Array<ArrayBuffer> }> {
        // write the rows as a snapshot does
        const rows = await SnapshotPage.encoded(this.#store, page, this.#environment);
        const text = `[${rows.map((row) => canonicalize(without(row, sensitive))).join(",")}]`;
        let bytes = new Uint8Array(0);
        const store = {
            write: async (body: AsyncIterable<Uint8Array>) => {
                bytes = await bytesOf(body);

                return await Digest.of(bytes, this.#environment.crypto);
            },
        };
        const copy = await SnapshotPage.write(
            store,
            { text, first: page.first },
            this.#environment,
        );

        return { copy, bytes };
    }

    /** Write manifests as copies. */
    #copying(): Pick<ContentStore, "write"> {
        return {
            write: async (body) => {
                // store the bytes under their digest
                const bytes = await bytesOf(body);
                const digest = await Digest.of(bytes, this.#environment.crypto);
                this.#copies.set(digest, {
                    size: bytes.byteLength,
                    read: async function* () {
                        yield bytes;
                    },
                });

                return digest;
            },
        };
    }
}

/** The file of a space at one moment: its rows as lines of JSON, and its content by digest. */
export class Archive {
    /** Where the snapshots lie. */
    readonly #store: ArchiveStore;
    /** The compression and digests. */
    readonly #environment: ArchiveEnvironment;

    /** Write and read files of the snapshots in a store. */
    constructor(store: ArchiveStore, environment: ArchiveEnvironment) {
        this.#store = store;
        this.#environment = environment;
    }

    /** Write a space's snapshot as a file, without its sensitive values. */
    async write(
        digest: Digest,
        createdAt: number,
    ): Promise<ReadableStream<Uint8Array<ArrayBuffer>>> {
        // measure each table's lines, as an entry starts with its size
        const manifest = await SpaceManifest.read(this.#store, digest);
        const { space, database: rows } = manifest;
        const { position, tables: all } = await SnapshotManifest.read(this.#store, rows);
        const content = new ArchiveContent(this.#store, this.#environment);
        const tables = await content.tables(rows);
        const sizes = new Map<string, TableSize>();
        for (const [name, table] of Object.entries(tables)) {
            sizes.set(name, await this.#measure(table, omittedOf(table.state, all)));
        }

        // take the resources without the values to leave out
        const resources: SpaceManifest["resources"] = [];
        for (const each of manifest.resources) {
            resources.push({ ...each, snapshot: await content.snapshot(each) });
        }

        // describe the file
        const header: ArchiveHeader = {
            format: ARCHIVE_FORMAT.tag,
            space,
            createdAt,
            position,
            tables: Object.fromEntries(
                Object.entries(tables).map(([name, { manager, state }]) => {
                    const { count } = found(sizes, name);

                    return [name, { manager, state, count }];
                }),
            ),
            installations: manifest.installations,
            resources,
            omitted: omissionsOf([
                ...Array.from(sizes, ([table, { omitted }]) => ({ table, omitted })),
                ...content.omitted,
            ]),
        };

        // give the rows, then the content of the rows and the resources
        const included = await content.database(rows, tables);
        const blobs = this.#blobs({ ...manifest, database: included, resources }, content);
        const entries = this.#entries(header, tables, sizes, content.entries(blobs));

        return Tarball.gzip(entries, this.#environment.compression);
    }

    /** Store a file's snapshot, answering its digest once the whole file is read. */
    async read(file: AsyncIterable<Uint8Array>): Promise<Digest> {
        // read the header
        const bytes = Pipe.through(file, this.#environment.compression.decompress("gzip"));
        const entries = Tarball.read(refusing(bytes))[Symbol.asyncIterator]();
        const first = await entries.next();
        if (first.done === true || first.value.path !== HEADER_PATH) {
            throw invalid(`starts without '${HEADER_PATH}'`);
        }
        const header = ArchiveHeader.parse(JSON.parse(await TarballEntry.text(first.value)));

        // store each table's rows in pages
        const names = new Map(
            Object.entries(header.tables).map(([name, { state }]) => [pathOf(state), name]),
        );
        const pages = new Map<string, readonly SnapshotPage[]>();
        const stored = new Set<Digest>();
        for (let next = await entries.next(); next.done !== true; next = await entries.next()) {
            const { path } = next.value;
            const name = names.get(path);
            const table = name === undefined ? undefined : header.tables[name];
            const blob = path.startsWith(BLOB_PATH)
                ? Digest.safeParse(path.slice(BLOB_PATH.length)).data
                : undefined;
            // store the rows of a table
            if (name !== undefined && table !== undefined && !pages.has(name)) {
                pages.set(name, await this.#pages(next.value, table));
            }
            // store content under its digest
            else if (blob !== undefined && !stored.has(blob)) {
                await this.#blob(next.value, blob);
                stored.add(blob);
            }
            // refuse any other entry
            else {
                throw invalid(`has an unexpected entry '${path}'`);
            }
        }

        // require every table with rows
        for (const [name, { state, count }] of Object.entries(header.tables)) {
            if (count > 0 && !pages.has(name)) {
                throw invalid(`lacks '${pathOf(state)}'`);
            }
        }

        // store the snapshot
        const snapshot: SnapshotManifest = {
            position: header.position,
            tables: Object.fromEntries(
                Object.entries(header.tables).map(([name, { manager, state }]) => [
                    name,
                    { manager, state, pages: [...(pages.get(name) ?? [])] },
                ]),
            ),
        };
        const rows = await SnapshotManifest.write(this.#store, snapshot);
        const { space, installations, resources } = header;
        const manifest = { space, installations, database: rows, resources };

        // require all content of the rows and the resources
        const read = new Set([rows, ...SnapshotManifest.pages(snapshot), ...stored]);
        const contents: Pick<ContentStore, "read" | "missing"> = {
            read: (digest) => this.#store.read(requireBlob(digest, read)),
            missing: async (digests) => digests.filter((digest) => !read.has(digest)),
        };
        for await (const digest of this.#blobs(manifest, contents)) {
            requireBlob(digest, read);
        }

        return await SpaceManifest.write(this.#store, manifest);
    }

    /** List the content of a space's rows and resources by digest, each once. */
    async *#blobs(
        { database: rows, resources }: SpaceManifest,
        store: Pick<ContentStore, "read" | "missing">,
    ): AsyncGenerator<Digest> {
        // list the rows' content, then each resource's
        const listed = new Set<Digest>();
        const sources = [
            SnapshotManifest.blobs(store, rows, this.#environment),
            ...resources.map((each) => SpaceManifest.resourceBlobs(store, each, this.#environment)),
        ];

        // pass over content an earlier source listed
        for (const source of sources) {
            for await (const digest of source) {
                if (!listed.has(digest)) {
                    listed.add(digest);
                    yield digest;
                }
            }
        }
    }

    /** Store an entry's content, refusing another than its digest's. */
    async #blob(entry: TarballEntry, digest: Digest): Promise<void> {
        try {
            await this.#store.write(entry.body, digest);
        } catch (cause) {
            throw ResourceError.is(cause, "DIGEST_INVALID")
                ? invalid(`'${entry.path}' has other content than its digest`, { cause })
                : cause;
        }
    }

    /** Give the header, the lines of each table with rows, then the content by digest. */
    async *#entries(
        header: ArchiveHeader,
        tables: SnapshotManifest["tables"],
        sizes: ReadonlyMap<string, TableSize>,
        blobs: AsyncIterable<TarballEntry>,
    ): AsyncGenerator<TarballEntry> {
        // give the header
        const text = `${JSON.stringify(header, undefined, 2)}\n`;
        yield TarballEntry.of(HEADER_PATH, new TextEncoder().encode(text));

        // give the rows, then the content
        for (const [name, table] of Object.entries(tables)) {
            const { size, properties } = found(sizes, name);
            if (size > 0) {
                yield { path: pathOf(table.state), size, body: this.#lines(table, properties) };
            }
        }
        yield* blobs;
    }

    /** Count the bytes of a table's lines, and the values they leave out. */
    async #measure(table: SnapshotTable, properties: ReadonlySet<string>): Promise<TableSize> {
        // count the values to leave out, then the bytes without them
        const omitted = new Map<string, number>();
        let size = 0;
        let total = 0;
        for (const page of table.pages) {
            const rows = await SnapshotPage.encoded(this.#store, page, this.#environment);
            countValues(rows, properties, omitted);
            size += linesOf(rows, properties).byteLength;
            total += rows.length;
        }

        return { size, count: total, properties, omitted };
    }

    /** Give a table's rows as lines of canonical JSON, a page at a time. */
    async *#lines(
        { pages }: SnapshotTable,
        properties: ReadonlySet<string>,
    ): AsyncGenerator<Uint8Array<ArrayBuffer>> {
        for (const page of pages) {
            const rows = await SnapshotPage.encoded(this.#store, page, this.#environment);
            yield linesOf(rows, properties);
        }
    }

    /** Store an entry's rows in the pages a snapshot of them has, refusing another count. */
    async #pages(
        entry: TarballEntry,
        { state, count }: ArchiveHeader["tables"][string],
    ): Promise<SnapshotPage[]> {
        // store the pages
        const table = Table.describe(state);
        const pages: SnapshotPage[] = [];
        let total = 0;
        for await (const page of SnapshotPage.split(table, rowsOf(entry, table))) {
            pages.push(await SnapshotPage.write(this.#store, page, this.#environment));
            total += page.rows.length;
        }

        // require every row
        if (total !== count) {
            throw invalid(`'${entry.path}' has ${total} of ${count} rows`);
        }

        return pages;
    }
}

/** Read the rows of an entry's lines, a chunk at a time, refusing another order than the keys'. */
async function* rowsOf(entry: TarballEntry, table: Table): AsyncGenerator<Row[]> {
    // read each whole line of a chunk
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const compare = Order.comparator(Order.complete([], table), table);
    let rest = "";
    let line = 0;
    let last: Row | undefined;
    for await (const chunk of entry.body) {
        const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
        rest = lines.pop() ?? "";
        const rows: Row[] = [];
        for (const text of lines) {
            // refuse a row that does not follow the last one
            line += 1;
            const row = Table.decode(table, rowOf(text, entry.path, line));
            const difference = last === undefined ? -1 : compare(last, row);
            if (difference >= 0) {
                const key = JSON.stringify(table[TABLE].key.map((property) => row[property]));
                const fault = difference === 0 ? "repeats the key" : "is out of order at the key";
                throw invalid(`line ${line} of '${entry.path}' ${fault} ${key}`);
            }
            rows.push(row);
            last = row;
        }
        yield rows;
    }

    // require the end of the last line
    if (rest !== "") {
        throw invalid(`'${entry.path}' ends within line ${line + 1}`);
    }
}

/** Read a line as an encoded row. */
function rowOf(text: string, path: string, line: number): JsonObject {
    try {
        return schema.jsonObject().parse(JSON.parse(text));
    } catch (cause) {
        throw invalid(`line ${line} of '${path}' is no row`, { cause });
    }
}

/** Write rows as lines of canonical JSON, without some properties that have a value. */
function linesOf(
    rows: readonly JsonObject[],
    omitted: ReadonlySet<string>,
): Uint8Array<ArrayBuffer> {
    const lines = rows.map((row) => `${canonicalize(without(row, omitted))}\n`);

    return new TextEncoder().encode(lines.join(""));
}

/** Leave some properties that have a value out of a row. */
function without(row: JsonObject, omitted: ReadonlySet<string>): JsonObject {
    return Object.fromEntries(
        Object.entries(row).filter(([property, value]) => value === null || !omitted.has(property)),
    );
}

/** Add the values some properties of rows have to their counts, answering how many there are. */
function countValues(
    rows: readonly JsonObject[],
    properties: ReadonlySet<string>,
    counts: Map<string, number>,
): number {
    let total = 0;
    for (const property of properties) {
        const count = rows.filter((row) => (row[property] ?? null) !== null).length;
        if (count > 0) {
            counts.set(property, (counts.get(property) ?? 0) + count);
            total += count;
        }
    }

    return total;
}

/** Sum the rows and the values left out of tables by table and column. */
function omissionsOf(tables: readonly TableOmission[]): ArchiveHeader["omitted"] {
    const sums = new Map<string, Map<string | undefined, number>>();
    for (const { table, rows = 0, omitted } of tables) {
        const columns = sums.get(table) ?? new Map<string | undefined, number>();
        if (rows > 0) {
            columns.set(undefined, (columns.get(undefined) ?? 0) + rows);
        }
        for (const [column, count] of omitted) {
            columns.set(column, (columns.get(column) ?? 0) + count);
        }
        sums.set(table, columns);
    }

    return [...sums].flatMap(([table, columns]) =>
        Array.from(columns, ([column, count]) => ({
            table,
            ...(column === undefined ? {} : { column }),
            count,
        })),
    );
}

/** Require content among a file's digests. */
function requireBlob(digest: Digest, digests: ReadonlySet<Digest>): Digest {
    if (!digests.has(digest)) {
        throw invalid(`lacks '${BLOB_PATH}${digest}'`);
    }

    return digest;
}

/** List the properties a file leaves out: sensitive values, and links to rows that stay. */
function omittedOf(
    { table, properties }: TableState,
    tables: SnapshotManifest["tables"],
): Set<string> {
    // find the columns that link to a table whose rows stay in the space
    const links = new Set(
        table.constraints.flatMap((constraint) =>
            constraint.kind === "foreignKey" && tables[constraint.table]?.state.snapshot === "space"
                ? constraint.columns
                : [],
        ),
    );

    return new Set(
        table.columns
            .filter(
                ({ name, nullable, classification }) =>
                    classification === "sensitive" || (nullable && links.has(name)),
            )
            .map(({ name }) => properties[name] ?? name),
    );
}

/** Read the path of a table's rows: its package, then its name without the package's namespace. */
function pathOf(state: TableState): string {
    const name = state.table.name.split("__").slice(2).join("__");

    return `object/${state.package.name}/${name}.jsonl`;
}

/** Read a file's bytes, refusing the ones that do not decompress. */
async function* refusing(bytes: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
    try {
        yield* bytes;
    } catch (cause) {
        throw invalid("is cut or damaged", { cause });
    }
}

/** Read content's whole bytes. */
async function bytesOf(body: AsyncIterable<Uint8Array>): Promise<Uint8Array<ArrayBuffer>> {
    const chunks = await Array.fromAsync(body, (chunk) => new Uint8Array(chunk));

    return await new Blob(chunks).bytes();
}

/** Refuse a file. */
function invalid(detail: string, options?: ErrorOptions): Error {
    return MachineError.of("ARCHIVE_INVALID", `file is invalid: ${detail}`, options);
}
