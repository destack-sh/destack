import type { ColumnValue, Row } from "@destack/db";
import { nth } from "@destack/schema";

/** The most entries one window chunk has before it splits: an insert moves 512 pointers. */
const CHUNK_ENTRIES = 512;

/** One partition of a limited node with its first rows in order up to its limit. */
export class Window {
    /** The complete row order, ending with the key. */
    readonly #compare: (left: Row, right: Row) => number;
    /** The most rows the window has. */
    readonly #limit: number;
    /** The known rows in order, in chunks, the present ones first. */
    readonly #chunks: Entry[][];
    /** The row each known key sorts as. */
    readonly #rows: Map<string, Row>;
    /** The partition's join value, absent for a root. */
    readonly value: ColumnValue;
    /** Whether the window retains every candidate. */
    readonly isArranged: boolean;
    /** Whether no candidate follows the last known row. */
    #isExhaustive: boolean;

    /** Order the rows of a partition and retain the first up to a limit. */
    constructor(
        compare: (left: Row, right: Row) => number,
        limit: number,
        value: ColumnValue,
        entries: readonly Entry[],
        isArranged: boolean,
    ) {
        // start with empty state
        this.#chunks = [];
        this.#rows = new Map<string, Row>();

        // store the order, limit and exhaustion
        this.#compare = compare;
        this.#limit = limit;
        this.value = value;
        this.isArranged = isArranged;
        this.#isExhaustive = isArranged || entries.length < limit;

        // chunk the entries in their order
        const sorted = entries.toSorted((left, right) => compare(left.row, right.row));
        for (let start = 0; start < sorted.length; start += CHUNK_ENTRIES) {
            this.#chunks.push(sorted.slice(start, start + CHUNK_ENTRIES));
        }
        for (const entry of sorted) {
            this.#rows.set(entry.key, entry.row);
        }
    }

    /** Whether the window has a row. */
    has(key: string): boolean {
        // check membership in O(1) when all known rows fit within the limit
        const row = this.#rows.get(key);
        if (row === undefined) {
            return false;
        }
        if (this.#rows.size <= this.#limit) {
            return true;
        }

        // compare once against the last present entry when arranged past the limit
        const cutoff = this.#at(this.#limit - 1);

        return cutoff === undefined || this.#compare(row, cutoff.row) <= 0;
    }

    /** The keys of the present rows, in order. */
    keys(): string[] {
        // walk the chunks up to the limit
        const keys: string[] = [];
        for (const chunk of this.#chunks) {
            for (const entry of chunk) {
                if (keys.length === this.#limit) {
                    return keys;
                }
                keys.push(entry.key);
            }
        }

        return keys;
    }

    /** The keys of the rows the window knows. */
    known(): IterableIterator<string> {
        return this.#rows.keys();
    }

    /** The rows the window knows. */
    get size(): number {
        return this.#rows.size;
    }

    /** Whether the window has its limit of rows. */
    get isFull(): boolean {
        return this.#rows.size >= this.#limit;
    }

    /** Whether no candidate follows the last known row. */
    get isExhaustive(): boolean {
        return this.#isExhaustive;
    }

    /** The last known row. */
    get last(): Row | undefined {
        return this.#chunks.at(-1)?.at(-1)?.row;
    }

    /** Place a row in order, returning whether it is present and the key it evicted. */
    place(key: string, row: Row): { readonly isPresent: boolean; readonly evicted?: string } {
        // take the row out and leave rows beyond a bounded window to a refill
        const edge = this.last;
        const wasPresent = this.remove(key);
        const isBeyond = edge === undefined ? !this.#isExhaustive : this.#compare(row, edge) > 0;
        if (!this.isArranged && isBeyond && (!this.#isExhaustive || this.isFull)) {
            this.#isExhaustive &&= !this.isFull;

            return { isPresent: false };
        }

        // insert the row in order
        const [chunk, index] = this.#locate(row);
        const isPresent = this.#isPresentAt(chunk, index);
        this.#insert(chunk, index, { key, row });

        // evict the row after the present ones when the row entered
        if (!isPresent || wasPresent || this.#rows.size <= this.#limit) {
            return { isPresent };
        }
        const evicted = this.#at(this.#limit);
        if (evicted === undefined) {
            throw new RangeError(
                `a window over its limit of ${this.#limit} is missing the evicted row`,
            );
        }
        if (!this.isArranged) {
            this.remove(evicted.key);
            this.#isExhaustive = false;
        }

        return { isPresent, evicted: evicted.key };
    }

    /** Append a refill's rows after the last row. */
    extend(entries: readonly Entry[], requested: number): void {
        for (const entry of entries) {
            if (!this.#rows.has(entry.key)) {
                const [chunk, index] = this.#locate(entry.row);
                this.#insert(chunk, index, entry);
            }
        }
        this.#isExhaustive = entries.length < requested;
    }

    /** Take a row out, returning whether the window had it. */
    remove(key: string): boolean {
        // find the row by its sort values
        const row = this.#rows.get(key);
        if (row === undefined) {
            return false;
        }
        const [chunk, index] = this.#locate(row);
        const wasPresent = this.#isPresentAt(chunk, index);

        // take it out, dropping an emptied chunk
        const entries = nth(this.#chunks, chunk);
        entries.splice(index, 1);
        if (entries.length === 0) {
            this.#chunks.splice(chunk, 1);
        }
        this.#rows.delete(key);

        return wasPresent;
    }

    /** Find the chunk and index where a row sorts. */
    #locate(row: Row): [number, number] {
        // find the first chunk whose last entry does not sort before the row
        let low = 0;
        let high = this.#chunks.length - 1;
        while (low < high) {
            const middle = (low + high) >>> 1;
            const chunk = nth(this.#chunks, middle);
            if (this.#compare(nth(chunk, -1).row, row) < 0) {
                low = middle + 1;
            } else {
                high = middle;
            }
        }

        // find the row's index within it
        const entries = this.#chunks[low] ?? [];
        let start = 0;
        let end = entries.length;
        while (start < end) {
            const middle = (start + end) >>> 1;
            if (this.#compare(nth(entries, middle).row, row) < 0) {
                start = middle + 1;
            } else {
                end = middle;
            }
        }

        return [low, start];
    }

    /** Insert an entry, splitting a full chunk. */
    #insert(chunk: number, index: number, entry: Entry): void {
        // start the first chunk, or insert into the found one
        this.#rows.set(entry.key, entry.row);
        const entries = this.#chunks[chunk];
        if (entries === undefined) {
            this.#chunks.push([entry]);

            return;
        }
        entries.splice(index, 0, entry);

        // split a full chunk in halves
        if (entries.length > CHUNK_ENTRIES) {
            this.#chunks.splice(chunk + 1, 0, entries.splice(entries.length >>> 1));
        }
    }

    /** Whether the entry at a chunk's index is among the present rows. */
    #isPresentAt(chunk: number, index: number): boolean {
        let position = index;
        for (let before = 0; before < chunk && position < this.#limit; before += 1) {
            position += nth(this.#chunks, before).length;
        }

        return position < this.#limit;
    }

    /** Read the entry at a position in the order. */
    #at(position: number): Entry | undefined {
        let rest = position;
        for (const chunk of this.#chunks) {
            if (rest < chunk.length) {
                return chunk[rest];
            }
            rest -= chunk.length;
        }

        return undefined;
    }
}

/** A row a window orders. */
interface Entry {
    /** The row's key. */
    readonly key: string;
    /** The row with its computed values, or its sort values in an arrangement. */
    readonly row: Row;
}
