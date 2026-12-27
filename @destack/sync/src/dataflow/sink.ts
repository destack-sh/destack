import { Key, TABLE, type Row, type Table, type Scalar, type LogPosition } from "@destack/db";
import { type JsonValue, nth, zip } from "@destack/schema";
import type { Node } from "../query/node.ts";
import type { Page, ResultChange, RowChange } from "../query/page.ts";
import type { Audience } from "../feed/audience.ts";
import type { RunCache } from "./cache.ts";
import type { Run, Presence } from "./run.ts";
import type { Result } from "./tally.ts";

/** The offset bases of the two FNV-1a passes a row's image digest combines. */
const FNV_OFFSETS = [2_166_136_261, 3_323_878_721] as const;

/** FNV-1a's 32-bit prime. */
const FNV_PRIME = 16_777_619;

/** The bits the second pass adds below the first's, keeping the digest within 53 exact bits. */
const LOW_BITS = 21;

/** What the subscriber has: each row with its table and count, and each shown group. */
export class Sink {
    /** Each row's table and how many members and chains retain it, by key. */
    readonly #rows: Map<string, { readonly table: Table; count: number }>;
    /** The aggregate groups the subscriber has, by query and group, with the nodes showing each. */
    readonly #groups: Map<string, ShownGroup>;

    /** Start empty. */
    constructor() {
        // start with empty state
        this.#rows = new Map<string, { readonly table: Table; count: number }>();
        this.#groups = new Map<string, ShownGroup>();
    }

    /** Decide whether the subscriber has a row. */
    has(key: string): boolean {
        return this.#rows.has(key);
    }

    /** Decide whether the subscriber is shown a group, by query and group. */
    shows(key: string): boolean {
        return this.#groups.has(key);
    }

    /** List the groups the subscriber is shown. */
    groups(): readonly ShownGroup[] {
        return [...this.#groups.values()];
    }

    /** Note a row's presence before a run and its row now. */
    touch(run: Run, table: Table, key: string, row: Row | null): void {
        const presence = run.presences.get(key);
        if (presence === undefined) {
            run.presences.set(key, { table, row, wasPresent: this.#rows.has(key) });
        } else if (row !== null) {
            presence.row = row;
        }
    }

    /** Count up or down how many members and chains retain a row. */
    retain(run: Run, table: Table, key: string, row: Row | null, step: 1 | -1): void {
        this.touch(run, table, key, row);
        const existing = this.#rows.get(key);
        if (existing === undefined) {
            this.#rows.set(key, { table, count: step });
        } else {
            existing.count += step;
            if (existing.count === 0) {
                this.#rows.delete(key);
            }
        }
    }

    /** List the rows the subscriber has, each key with its table. */
    rows(): Map<string, Table> {
        return new Map([...this.#rows].map(([key, { table }]) => [key, table]));
    }

    /** Record a shown group's values while it has rows, or its leaving. */
    result(
        run: Run,
        node: Node,
        group: Readonly<Record<string, Scalar>>,
        tally: Result | undefined,
        isShown = true,
    ): void {
        // show a group while any of the nodes sharing its name shows it
        const key = `${node.name}${JSON.stringify(group)}`;
        const shown = this.#groups.get(key);
        if (tally !== undefined && !tally.isEmpty && isShown) {
            this.#groups.set(key, {
                node,
                group: { ...group },
                nodes: (shown?.nodes ?? new Set<Node>()).add(node),
            });
            run.patch.result(node, group, tally, shown === undefined);
        }
        // let the group go once the last node stops showing it
        else if (shown?.nodes.delete(node) === true && shown.nodes.size === 0) {
            this.#groups.delete(key);
            run.patch.result(node, group, undefined);
        }
    }

    /** Send the rows a run moved into, out of or within the subscriber's set. */
    async emit(run: Run): Promise<void> {
        // read the present rows no member or chain passed at the run's position
        const unread = new Map<Table, [string, Presence][]>();
        for (const entry of run.presences) {
            const [key, presence] = entry;
            if (presence.row === null && this.#rows.has(key)) {
                let list = unread.get(presence.table);
                if (list === undefined) {
                    list = [];
                    unread.set(presence.table, list);
                }
                list.push(entry);
            }
        }
        for (const [table, entries] of unread) {
            const rows = await run.keyed(
                table,
                entries.map(([key]) => Key.parse(table, key)),
            );
            for (const [[key, presence], row] of zip(entries, rows)) {
                // refuse a present row missing at the position
                if (row === null) {
                    throw new TypeError(
                        `subscriber has row '${key}', but it is missing at ${run.position.sequence}`,
                    );
                }
                presence.row = row;
            }
        }

        // decide each touched row's move
        for (const [key, presence] of run.presences) {
            const isPresent = this.#rows.has(key);
            const table = presence.table;
            // send a row entering the set
            if (isPresent && !presence.wasPresent) {
                run.patch.rows.set(key, {
                    table,
                    row: Sink.#rowOf(key, presence),
                    operation: "insert",
                });
            }
            // send the key of a row leaving it
            else if (!isPresent && presence.wasPresent) {
                run.patch.rows.set(key, {
                    table,
                    row: Key.parse(table, key),
                    operation: "delete",
                });
            }
            // send a present row the run changed
            else if (isPresent && run.changed.has(key)) {
                run.patch.rows.set(key, {
                    table,
                    row: Sink.#rowOf(key, presence),
                    operation: "update",
                });
            }
        }
        run.presences.clear();
    }

    /** Forget everything the subscriber has. */
    forget(): void {
        this.#rows.clear();
        this.#groups.clear();
    }

    /** Read a presence's row at the run's position. */
    static #rowOf(key: string, presence: Presence): Row {
        if (presence.row === null) {
            throw new TypeError(`cannot send present row '${key}' before reading it`);
        }

        return presence.row;
    }
}

/** An aggregate group the subscriber is shown, with the nodes showing it. */
export interface ShownGroup {
    /** A node showing the group, which names it. */
    readonly node: Node;
    /** The group's values of the grouping columns. */
    readonly group: Readonly<Record<string, Scalar>>;
    /** Every node showing the group, each of the queries sharing its name. */
    readonly nodes: Set<Node>;
}

/** The row and group decisions of a page. */
export class Patch {
    /** The row decisions, by row key. */
    readonly rows: Map<string, Decision>;
    /** The group results, by query and group. */
    readonly results: Map<string, ResultChange>;
    /** The groups the page shows first. */
    readonly #entered: Set<string>;

    /** Start empty. */
    constructor() {
        // start with empty state
        this.rows = new Map<string, Decision>();
        this.results = new Map<string, ResultChange>();
        this.#entered = new Set<string>();
    }

    /** The decisions of the patch. */
    get size(): number {
        return this.rows.size + this.results.size;
    }

    /** Record a group's new values, or its leaving. */
    result(
        node: Node,
        group: Readonly<Record<string, Scalar>>,
        tally: Result | undefined,
        isNew = false,
    ): void {
        // take a group the page showed first out again
        const key = `${node.name}${JSON.stringify(group)}`;
        const isPresent = tally !== undefined && !tally.isEmpty;
        if (!isPresent && this.#entered.delete(key)) {
            this.results.delete(key);
            return;
        } else if (isNew) {
            this.#entered.add(key);
        }

        // record the values or the leaving
        const averages = isPresent ? tally.averages() : {};
        this.results.set(key, {
            query: node.name,
            group: { ...group },
            values: isPresent ? tally.values() : null,
            ...(isPresent ? { rows: tally.rows } : {}),
            ...(Object.keys(averages).length === 0 ? {} : { averages }),
        });
    }

    /** Forget the decisions a page sent. */
    drain(): void {
        this.rows.clear();
        this.results.clear();
        this.#entered.clear();
    }

    /** Record that the subscriber lets go of every group of a query. */
    clear(node: Node): void {
        this.results.set(node.name, { query: node.name, group: null, values: null });
    }

    /** Encode the patch into a page without concealed columns or rows held as they are. */
    async page(
        position: LogPosition,
        audience: Audience,
        cache: RunCache,
        record: ViewRecord,
        flags: { readonly reset: boolean; readonly complete: boolean },
    ): Promise<Page> {
        // start over on a reset, which replaces everything the subscriber holds
        if (flags.reset) {
            record.clear();
        }

        // group the decisions by table
        const byTable = new Map<Table, [string, Decision][]>();
        for (const [key, decision] of this.rows) {
            const decisions = byTable.get(decision.table) ?? [];
            decisions.push([key, decision]);
            byTable.set(decision.table, decisions);
        }

        // encode each table's rows
        const changes: RowChange[] = [];
        for (const [table, decisions] of byTable) {
            const present = decisions.filter(([, decision]) => decision.operation !== "delete");
            const hidden = await audience.conceals(
                table,
                present.map(([, decision]) => decision.row),
                position,
            );
            let index = 0;
            for (const [key, decision] of decisions) {
                // let go of a deleted row
                if (decision.operation === "delete") {
                    record.forget(key);
                    changes.push({
                        table: table[TABLE].sqlName,
                        operation: "delete",
                        row: Patch.#encodeKey(table, decision.row),
                    });
                    continue;
                }

                // send a row whose image differs from the one the subscriber holds
                const encoded = Patch.#encode(
                    table,
                    key,
                    decision,
                    nth(hidden, index++),
                    position,
                    cache,
                );
                if (record.update(key, encoded.image)) {
                    changes.push(encoded.change);
                }
            }
        }

        // send the access that decided the rows
        const access = await audience.digest?.();

        return {
            ...flags,
            changes,
            ...(this.results.size === 0 ? {} : { results: [...this.results.values()] }),
            ...(access === undefined ? {} : { access }),
            position,
        };
    }

    /** Build the patch from the rows a subscriber has to a collection at one position. */
    static difference(
        before: ReadonlyMap<string, Table>,
        after: Patch,
        nodes: readonly Node[],
        isResent: (table: Table, key: string) => boolean,
    ): Patch {
        // send what only the new collection has or may read differently
        const patch = new Patch();
        for (const [key, decision] of after.rows) {
            if (!before.has(key)) {
                patch.rows.set(key, decision);
            } else if (isResent(decision.table, key)) {
                patch.rows.set(key, { ...decision, operation: "update" });
            }
        }

        // let go of what only the subscriber had
        for (const [key, table] of before) {
            if (!after.rows.has(key)) {
                patch.rows.set(key, { table, row: Key.parse(table, key), operation: "delete" });
            }
        }

        // replace every group
        for (const node of nodes) {
            if (node.aggregate !== undefined) {
                patch.clear(node);
            }
        }
        for (const [key, result] of after.results) {
            patch.results.set(key, result);
        }

        return patch;
    }

    /** Encode a selected row's logged columns without concealed ones, and its image. */
    static #encode(
        table: Table,
        key: string,
        decision: Decision,
        concealed: readonly string[],
        position: LogPosition,
        cache: RunCache,
    ): Encoding {
        return cache.encodings.take(
            position.sequence,
            `encoded:${key}:${decision.operation}:${concealed.join(",")}`,
            () => {
                // encode the row once for every subscriber, digesting the image they hold
                const row = table[TABLE].encodeLogged(decision.row, concealed);
                const change: RowChange = {
                    table: table[TABLE].sqlName,
                    operation: decision.operation,
                    row,
                    ...(concealed.length === 0 ? {} : { concealed: [...concealed] }),
                };

                return { change, image: ViewRecord.digest(row, concealed) };
            },
        );
    }

    /** Encode a row's key columns directly as JSON. */
    static #encodeKey(table: Table, row: Row): Record<string, JsonValue> {
        // encode each key column through its definition
        const definition = table[TABLE];
        const encoded: Record<string, JsonValue> = {};
        for (const property of definition.key) {
            const value = Key.value(table, row, property);
            const column = definition.columns[property];
            encoded[property] =
                value === null || column === undefined ? null : column.definition.toJson(value);
        }

        return encoded;
    }
}

/** A row's change as a page sends it, with the digest of the image it shows. */
export interface Encoding {
    /** The change. */
    readonly change: RowChange;
    /** The digest of the row's image: its logged columns and what they conceal. */
    readonly image: number;
}

/** One row decision of a page. */
export interface Decision {
    /** The row's table. */
    readonly table: Table;
    /** The row, or its key once let go. */
    readonly row: Row;
    /** Whether the row enters, changes or leaves. */
    readonly operation: RowChange["operation"];
}

/** The images of the rows a subscriber holds, by key, as digests: a client view record. */
export class ViewRecord {
    /** The digest of each held row's image, by key. */
    readonly #images = new Map<string, number>();

    /** Record a row's image, reporting whether it differs from the one held. */
    update(key: string, image: number): boolean {
        // compare the image's digest with the held one
        if (this.#images.get(key) === image) {
            return false;
        }
        this.#images.set(key, image);

        return true;
    }

    /** Forget a row the subscriber let go of. */
    forget(key: string): void {
        this.#images.delete(key);
    }

    /** Forget every row, as a reset replaces them. */
    clear(): void {
        this.#images.clear();
    }

    /** Digest a row image and its concealed columns in 53 bits via two 32-bit FNV-1a passes. */
    static digest(row: Record<string, JsonValue>, concealed: readonly string[]): number {
        // fold each structural tag, key and value into both passes without serialising JSON
        let high: number = FNV_OFFSETS[0];
        let low: number = FNV_OFFSETS[1];
        const feed = (unit: number): void => {
            high = Math.imul(high ^ unit, FNV_PRIME);
            low = Math.imul(low ^ unit, FNV_PRIME);
        };
        const feedString = (text: string): void => {
            feed(text.length);
            for (let index = 0; index < text.length; index += 1) {
                feed(text.charCodeAt(index));
            }
        };
        const feedValue = (value: JsonValue): void => {
            // null
            if (value === null) {
                feed(0);
            }
            // boolean
            else if (typeof value === "boolean") {
                feed(1);
                feed(value ? 1 : 0);
            }
            // number
            else if (typeof value === "number") {
                feed(2);
                feedString(String(value));
            }
            // string
            else if (typeof value === "string") {
                feed(3);
                feedString(value);
            }
            // array
            else if (isJsonArray(value)) {
                feed(4);
                feed(value.length);
                for (const element of value) {
                    feedValue(element);
                }
            }
            // object
            else {
                feed(5);
                for (const [key, member] of Object.entries(value)) {
                    if (member !== undefined) {
                        feedString(key);
                        feedValue(member);
                    }
                }
                feed(6);
            }
        };

        // digest the row and its concealed column names
        feedValue(row);
        feed(7);
        feed(concealed.length);
        for (const column of concealed) {
            feedString(column);
        }

        return (high >>> 0) * 2 ** LOW_BITS + ((low >>> 0) >>> (32 - LOW_BITS));
    }
}

/** Narrow a JSON value to a readonly JSON array. */
function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
    return Array.isArray(value);
}
