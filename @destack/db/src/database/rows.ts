import { canonicalize, type Digest, present } from "@destack/schema";
import { Key } from "../query/key.ts";
import { Order } from "../query/order.ts";
import type { Row } from "../table/row.ts";
import { TABLE, Table } from "../table/table.ts";
import type { SnapshotPage } from "./page.ts";

/** The pages whose keys stay in memory: 8 pages of up to 1024 keys of 100 B are 800 kB. */
const KEY_PAGES = 8;

/** Some rows in key order, with the digest a snapshot gives them. */
export interface RowPage {
    /** The digest of the rows as canonical JSON. */
    readonly digest: Digest;
    /** Read the rows. */
    readonly read: () => Promise<readonly Row[]>;
}

/** Rows of a table that differ from a snapshot, read when required. */
export interface RowDifference {
    /** Whether both have the row with other values, or only the snapshot or the table has it. */
    readonly kind: "changed" | "missing" | "gone";
    /** Read the rows: the snapshot's, or the table's for gone ones. */
    readonly read: () => Promise<readonly Row[]>;
}

/** A table's rows in a snapshot, in key order. */
export class SnapshotRows {
    /** The table the rows decode as. */
    readonly #table: Table;
    /** The pages in key order. */
    readonly #pages: readonly SnapshotPage[];
    /** Read a page's rows. */
    readonly #read: (page: SnapshotPage) => Promise<readonly Row[]>;
    /** The key of each page's first row. */
    readonly #firsts: readonly Row[];
    /** The position of each page by the digest of its rows. */
    readonly #positions: ReadonlyMap<Digest, number>;
    /** Compare two rows by key, as the pages order them. */
    readonly #compare: (left: Row, right: Row) => number;
    /** The key names of the last pages searched, by position. */
    readonly #keys = new Map<number, ReadonlySet<string>>();

    /** Order a table's pages, whose rows a function reads. */
    constructor(
        table: Table,
        pages: readonly SnapshotPage[],
        read: (page: SnapshotPage) => Promise<readonly Row[]>,
    ) {
        // store the pages, and index them by first key and by digest
        this.#table = table;
        this.#pages = pages;
        this.#read = read;
        this.#firsts = pages.map((page) => Table.decode(table, page.first));
        this.#positions = new Map(pages.map((page, position) => [page.rows, position]));
        this.#compare = Order.comparator(Order.complete([], table), table);
    }

    /** Check whether the snapshot has a row's key. */
    async has(row: Row): Promise<boolean> {
        // find the last page that starts at the key or before it
        let position = 0;
        let end = this.#firsts.length;
        while (position < end) {
            const middle = (position + end) >>> 1;
            if (this.#compare(this.#first(middle), row) <= 0) {
                position = middle + 1;
            } else {
                end = middle;
            }
        }
        if (position === 0) {
            return false;
        }

        return (await this.#keysOf(position - 1)).has(Key.name(this.#table, row));
    }

    /** Walk a table's rows beside the snapshot's, with one page of each in memory. */
    async *differences(pages: AsyncIterable<RowPage>): AsyncGenerator<RowDifference> {
        // start at the first page, whose rows are read once a key falls among them
        let position = 0;
        let rows: readonly Row[] | undefined;
        let next = 0;
        for await (const page of pages) {
            // skip a page both have, past the snapshot's rows before it
            const same = this.#positions.get(page.digest);
            if (same !== undefined) {
                yield* this.#missing(position, same, rows?.slice(next));
                position = same + 1;
                rows = undefined;
                next = 0;
                continue;
            }

            for (const row of await page.read()) {
                // pass the pages that end before the row
                let end = position;
                while (
                    end + 1 < this.#pages.length &&
                    this.#compare(this.#first(end + 1), row) <= 0
                ) {
                    end += 1;
                }
                if (end > position) {
                    yield* this.#missing(position, end, rows?.slice(next));
                    position = end;
                    rows = undefined;
                    next = 0;
                }

                // read the page once the row falls into it
                const isInside =
                    position < this.#pages.length && this.#compare(this.#first(position), row) <= 0;
                if (isInside) {
                    rows ??= await this.#read(this.#page(position));
                }

                // pass the page's rows before the row
                const passed = rows === undefined ? [] : this.#before(rows, next, row);
                next += passed.length;
                if (passed.length > 0) {
                    yield { kind: "missing", read: async () => passed };
                }

                // compare the row with the snapshot's of its key
                const stored = rows?.[next];
                if (stored === undefined || this.#compare(stored, row) !== 0) {
                    yield { kind: "gone", read: async () => [row] };
                } else {
                    next += 1;
                    if (encoded(this.#table, stored) !== encoded(this.#table, row)) {
                        yield { kind: "changed", read: async () => [stored] };
                    }
                }
            }
        }

        // end with the snapshot's rows after the last one
        yield* this.#missing(position, this.#pages.length, rows?.slice(next));
    }

    /** List the rows of some pages as missing, the first page's from its remaining rows. */
    *#missing(
        start: number,
        end: number,
        remaining: readonly Row[] | undefined,
    ): Generator<RowDifference> {
        for (let position = start; position < end; position++) {
            const page = this.#page(position);
            const rows = position === start ? remaining : undefined;
            if (rows === undefined || rows.length > 0) {
                yield { kind: "missing", read: async () => rows ?? (await this.#read(page)) };
            }
        }
    }

    /** Read the key names of a page, retaining those of the last pages. */
    async #keysOf(position: number): Promise<ReadonlySet<string>> {
        // read them, or take them to the end of the retained ones
        const keys =
            this.#keys.get(position) ??
            new Set(
                (await this.#read(this.#page(position))).map((row) => Key.name(this.#table, row)),
            );
        this.#keys.delete(position);
        this.#keys.set(position, keys);

        // drop the page searched longest ago
        const [oldest] = this.#keys.keys();
        if (this.#keys.size > KEY_PAGES && oldest !== undefined) {
            this.#keys.delete(oldest);
        }

        return keys;
    }

    /** Take the rows from a position on that sort before a row. */
    #before(rows: readonly Row[], start: number, row: Row): readonly Row[] {
        let end = start;
        while (end < rows.length && this.#compare(present(rows[end], `the row ${end}`), row) < 0) {
            end += 1;
        }

        return rows.slice(start, end);
    }

    /** Read a page by position. */
    #page(position: number): SnapshotPage {
        return present(this.#pages[position], `the page ${position}`);
    }

    /** Read the first key of a page by position. */
    #first(position: number): Row {
        return present(this.#firsts[position], `the first key of page ${position}`);
    }
}

/** Write a row's values as text. */
function encoded(table: Table, row: Row): string {
    return canonicalize(table[TABLE].encode(row));
}
