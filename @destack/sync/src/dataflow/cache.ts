import type { Row, Table } from "@destack/db";
import type { DatabaseConnection, Log } from "@destack/db/database";
import type { Clock } from "@destack/environment";
import type { Encoding } from "./sink.ts";

/** Values computed once per log sequence and key, stored for a few recent sequences. */
export class Memo<Value> {
    /** The most sequences stored. */
    readonly #sequences: number;
    /** The values by sequence and key. */
    readonly #values: Map<number, Map<string, Value>>;

    /** Store the values of some recent sequences. */
    constructor(sequences: number) {
        // start with empty state
        this.#values = new Map<number, Map<string, Value>>();

        this.#sequences = sequences;
    }

    /** Compute a value once per sequence and key, forgetting a failed read. */
    share(sequence: number, key: string, compute: () => Value): Value {
        // reuse the value of the same sequence and key
        let values = this.#values.get(sequence);
        const known = values?.get(key);
        if (known !== undefined) {
            return known;
        }

        // start the sequence's values and drop the oldest beyond the stored number
        if (values === undefined) {
            values = new Map<string, Value>();
            this.#values.set(sequence, values);
            if (this.#values.size > this.#sequences) {
                this.#values.delete(Math.min(...this.#values.keys()));
            }
        }

        // compute and forget a failed read
        const value = compute();
        values.set(key, value);
        if (value instanceof Promise) {
            const shared = values;
            value.catch(() => {
                if (shared.get(key) === value) {
                    shared.delete(key);
                }
            });
        }

        return value;
    }

    /** Forget the value of a sequence and key. */
    forget(sequence: number, key: string): void {
        this.#values.get(sequence)?.delete(key);
    }

    /** Decide whether a value for a sequence and key is shared. */
    has(sequence: number, key: string): boolean {
        return this.#values.get(sequence)?.has(key) === true;
    }

    /** Forget every value. */
    clear(): void {
        this.#values.clear();
    }
}

/** The shared reads and row images of runs. */
export interface Cache {
    /** The shared reads of rows by lookup. */
    readonly rows: Memo<Promise<readonly Row[]>>;
    /** The shared ordered windows, with the moment their decisions expire. */
    readonly windows: Memo<Promise<Window>>;
    /** The clock deciding when windows expire. */
    readonly clock: Clock;
    /** The shared reads of single rows by compound key. */
    readonly row: Memo<Promise<Row | null>>;
    /** The shared encodings of selected rows. */
    readonly encodings: Memo<Encoding>;
    /** Read a table's row images before their first change between two sequences, by key. */
    readonly images: (
        table: Table,
        after: number,
        upto: number,
        reader: DatabaseConnection,
    ) => Promise<ReadonlyMap<string, Row | null>>;
}

/** One partition's ordered rows as an audience decided them, until a moment. */
export interface Window {
    /** The rows. */
    readonly rows: readonly Row[];
    /** The time the audience's decisions change by themselves, absent if never. */
    readonly until: number | undefined;
}

/** The shared reads of runs, with images from the log. */
export class LogCache implements Cache {
    /** The shared reads of rows. */
    readonly rows: Memo<Promise<readonly Row[]>>;
    /** The shared ordered windows. */
    readonly windows: Memo<Promise<Window>>;
    /** The database's clock deciding when windows expire. */
    readonly clock: Clock;
    /** The shared reads of single rows. */
    readonly row: Memo<Promise<Row | null>>;
    /** The shared encodings. */
    readonly encodings: Memo<Encoding>;
    /** The images of the log's changes, read once. */
    readonly #images: Log["images"];

    /** Share the reads of a database's runs. */
    constructor(database: DatabaseConnection) {
        // start with empty state
        this.rows = new Memo<Promise<readonly Row[]>>(1);
        this.windows = new Memo<Promise<Window>>(1);
        this.clock = database.state.clock;
        this.row = new Memo<Promise<Row | null>>(1);
        this.encodings = new Memo<Encoding>(1);

        // read images through the log
        this.#images = database.log.memoize();
    }

    /** Read images from the log. */
    images(table: Table, after: number, upto: number): Promise<ReadonlyMap<string, Row | null>> {
        return this.#images(table, after, upto);
    }
}
