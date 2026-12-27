import type { LogPosition, Row } from "@destack/db";
import type { DatabaseConnection, Snapshot } from "@destack/db/database";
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
    take(sequence: number, key: string, compute: () => Value): Value {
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

/** The shared reads of runs. */
export interface RunCache {
    /** The shared ordered windows, with the moment their decisions expire. */
    readonly windows: Memo<Promise<Window>>;
    /** The clock deciding when windows expire. */
    readonly clock: Clock;
    /** The shared encodings of selected rows. */
    readonly encodings: Memo<Encoding>;
    /** Read the database as of a position. */
    readonly at: (position: LogPosition) => Snapshot;
}

/** One partition's ordered rows as an audience decided them, until a moment. */
export interface Window {
    /** The rows. */
    readonly rows: readonly Row[];
    /** The time the audience's decisions change by themselves, absent if never. */
    readonly until: number | undefined;
}

/** The shared reads of the runs over a database. */
export class LogCache implements RunCache {
    /** The database. */
    readonly #database: DatabaseConnection;
    /** The shared ordered windows. */
    readonly windows = new Memo<Promise<Window>>(1);
    /** The database's clock deciding when windows expire. */
    readonly clock: Clock;
    /** The shared encodings. */
    readonly encodings = new Memo<Encoding>(1);

    /** Share the reads of a database's runs. */
    constructor(database: DatabaseConnection) {
        this.#database = database;
        this.clock = database.state.clock;
    }

    /** Read the database as of a position. */
    at(position: LogPosition): Snapshot {
        return this.#database.log.at(position);
    }
}
