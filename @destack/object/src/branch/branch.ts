import { Change, TABLE, DatabaseError, type LogPosition } from "@destack/db";
import type { DatabaseConnection, Overlay, Snapshot } from "@destack/db/database";
import { ObjectReference, Subject } from "@destack/sync";
import { schema, Uuid } from "@destack/schema";
import * as sync from "@destack/sync";
import { revision } from "../history/revision.ts";
import { ObjectError } from "../error/error.ts";
import { MethodCall } from "../method/index.ts";

import { ObjectKey, type ObjectType } from "../object/index.ts";
import { BranchEntry } from "./entry.ts";
import { type BranchChange, BranchWrite } from "./write.ts";
import type { BranchType } from "./type.ts";

/** The columns of a stored branch entry: the call and its author's reference. */
const STORED_ENTRY = sync.Call.extend({
    author: ObjectReference,
    actors: schema.array(Subject),
}).loose();

/** The most changed calls that a branch reads for its own: past them a rebuild is cheaper. */
const READ_CHANGES = 1000;

/** The fields of a branch that its rows depend on. */
export interface BranchState {
    /** The log position the branch's rows were last built at, null after a restore. */
    readonly built: LogPosition | null;
    /** The SQL names of the tables the branch's calls read or write. */
    readonly tables: readonly string[];
}

/** One branch of a scope, opened on a database: its calls, and the rows they change. */
export class Branch {
    /** The scope type's branch types. */
    readonly types: BranchType;
    /** The reads of the branch's rows: a call's, or a snapshot of its database. */
    readonly reader: Pick<Snapshot, "read">;
    /** The branch's identifier. */
    readonly id: string;

    /** Open a branch over the reads of its rows. */
    constructor(types: BranchType, reader: Pick<Snapshot, "read">, id: string) {
        this.types = types;
        this.reader = reader;
        this.id = id;
    }

    /** Count the branch's entries. */
    async count(): Promise<number> {
        return (
            await this.reader
                .read(this.types.entry.table)
                .findMany({ where: { parent: { id: this.id } } })
        ).length;
    }

    /** Read the branch's entries in order by their positions, or those at some positions. */
    async entries(positions?: readonly number[]): Promise<ReadonlyMap<number, BranchEntry>> {
        const stored = (await this.#stored()).filter(
            (entry) => positions === undefined || positions.includes(entry.position),
        );

        return new Map(
            stored.map((entry) => [
                entry.position,
                {
                    type: entry.type,
                    method: entry.method,
                    input: entry.input,
                    release: entry.release,
                    edition: entry.edition,
                    author: entry.author,
                    actors: entry.actors,
                },
            ]),
        );
    }

    /** Read the rows the branch changes. */
    async rows(): Promise<BranchWrite[]> {
        const stored = await this.reader
            .read(this.types.change.table)
            .findMany({ where: { parent: { id: this.id } } });

        return stored.map((entry) => {
            const { id: _id, ...row } = BranchWrite.read(entry);

            return row;
        });
    }

    /** Read the changes the branch makes, one per object, with the written fields that differ. */
    async changes(objects: readonly ObjectType[]): Promise<BranchChange[]> {
        const byTable = new Map(objects.map((object) => [object.table[TABLE].sqlName, object]));

        return (await this.rows()).flatMap((entry) => {
            const object = byTable.get(entry.table);
            const change = object === undefined ? undefined : BranchWrite.change(entry, object);

            return change === undefined ? [] : [change];
        });
    }

    /** Remove the entries at some positions, refusing a position the branch does not have. */
    async remove(context: MethodCall, positions: readonly number[]): Promise<void> {
        // find each entry, refusing a missing one
        const stored = await this.#stored();
        const removed = stored.filter((entry) => positions.includes(entry.position));
        if (removed.length !== new Set(positions).size) {
            throw ObjectError.of(
                "ENTRY_INVALID",
                `branch positions are invalid: the branch has '${String(removed.length)}' of '${String(positions.length)}'`,
            );
        }

        // delete them, leaving the others at their positions
        for (const entry of removed) {
            await context.mutate(context.self, [this.types.entry.call("delete", { id: entry.id })]);
        }
    }

    /** Append calls after the branch's last one as the invoking caller's, returning them. */
    async append(context: MethodCall, calls: readonly sync.Call[]): Promise<BranchEntry[]> {
        // number the calls after the last one, past any removed between
        const last = Math.max(0, ...(await this.#stored()).map(({ position }) => position));
        const { subject: author, actors } = context.caller;
        for (const [index, entry] of calls.entries()) {
            // record the call as the branch's code, the caller and its actors recorded as its author
            await context.mutate(context.self, [
                this.types.entry.call("create", {
                    id: `${this.types.entry.identity}-${Uuid.v7(context.environment)}`,
                    parent: { id: this.id },
                    position: last + index + 1,
                    type: entry.type,
                    method: entry.method,
                    input: entry.input,
                    release: entry.release,
                    edition: entry.edition,
                    author: Subject.object(author),
                    actors: [...actors],
                }),
            ]);
        }

        return calls.map((entry) => ({ ...entry, author, actors: [...actors] }));
    }

    /** Replay calls over rows and store the rows they change. */
    async build(
        context: MethodCall,
        state: BranchState,
        calls: readonly BranchEntry[],
        over: readonly BranchWrite[],
    ): Promise<{ readonly tables: string[]; readonly built: LogPosition }> {
        const replayed = await this.#replay(context, calls, over);
        await this.store(context, replayed.rows);

        return {
            tables: [...new Set([...state.tables, ...replayed.tables])].toSorted(),
            built: context.base,
        };
    }

    /** Replace the branch's stored rows with some rows, writing only those that changed. */
    async store(context: MethodCall, replaced: readonly BranchWrite[]): Promise<void> {
        // match the stored rows by table and key
        const stored = await this.reader
            .read(this.types.change.table)
            .findMany({ where: { parent: { id: this.id } } });
        const byName = new Map(
            stored
                .map((entry) => BranchWrite.read(entry))
                .map((entry) => [Branch.#named(entry), entry]),
        );

        // update or create each row and delete the rows no longer changed
        for (const entry of replaced) {
            const existing = byName.get(Branch.#named(entry));
            byName.delete(Branch.#named(entry));
            if (existing !== undefined) {
                await context.mutate(context.self, [
                    this.types.change.call("update", {
                        id: existing.id,
                        after: entry.after,
                        before: entry.before,
                    }),
                ]);
            } else {
                await context.mutate(context.self, [
                    this.types.change.call("create", {
                        id: `${this.types.change.identity}-${Uuid.v7(context.environment)}`,
                        parent: { id: this.id },
                        table: entry.table,
                        key: entry.key,
                        ...(entry.after === null ? {} : { after: entry.after }),
                        ...(entry.before === null ? {} : { before: entry.before }),
                    }),
                ]);
            }
        }
        for (const entry of byName.values()) {
            await context.mutate(context.self, [
                this.types.change.call("delete", { id: entry.id }),
            ]);
        }
    }

    /** Report whether the calls or a table they touch changed since the branch was built. */
    async isStale(
        database: DatabaseConnection,
        objects: readonly ObjectType[],
        state: BranchState,
    ): Promise<boolean> {
        // read the touched tables, and require the same log epoch
        const tables = [...this.types.tables(objects).values()].filter((table) =>
            state.tables.includes(table[TABLE].sqlName),
        );

        // leave a branch with rows of an app that is not there, until it is
        const isServed = tables.length === state.tables.length;
        if (tables.length === 0 || !isServed) {
            return false;
        } else if (
            state.built === null ||
            (await database.log.position()).epoch !== state.built.epoch
        ) {
            return true;
        }

        // look for a change after the build, rebuilding when the log no longer has them
        const { entry } = this.types;
        try {
            const { sequence: after } = state.built;
            const main = await database.log.read({
                tables: tables.filter(
                    (table) => table[TABLE].sqlName !== revision.table[TABLE].sqlName,
                ),
                after,
                limit: 1,
            });
            if (main.changes.length > 0) {
                return true;
            }
            const { changes } = await database.log.read({
                tables: [entry.table],
                after,
                limit: READ_CHANGES,
            });

            return (
                changes.length === READ_CHANGES ||
                changes.some((change) => {
                    const { parent } = entry.table[TABLE].record(Change.image(change));

                    return ObjectKey.parse(parent).id === this.id;
                })
            );
        } catch (error) {
            if (DatabaseError.is(error, "CHANGES_NOT_FOUND")) {
                return true;
            }
            throw error;
        }
    }

    /** Read the rows the branch puts over the main line as a snapshot shows them, for reads. */
    async overlay(snapshot: Snapshot, objects: readonly ObjectType[]): Promise<Overlay> {
        const stored = await snapshot
            .read(this.types.change.table)
            .findMany({ where: { parent: { id: this.id } } });
        const rows = stored.map((entry) => BranchWrite.read(entry));

        return BranchWrite.overlay(rows, this.types.tables(objects));
    }

    /** Write the branch's rows over the database's, as a client's prediction shows them. */
    async apply(database: DatabaseConnection, objects: readonly ObjectType[]): Promise<void> {
        await BranchWrite.write(database, this.types.tables(objects), await this.rows());
    }

    /** Replay calls as their authors over rows, returning the rows they leave changed. */
    async #replay(
        context: MethodCall,
        calls: readonly BranchEntry[],
        over: readonly BranchWrite[],
    ): Promise<{ readonly rows: BranchWrite[]; readonly tables: string[] }> {
        // resolve each call in the branch's scope, leaving out calls doing external work
        const touched = new Set(over.map((row) => row.table));
        const replayed = calls.flatMap((entry) => {
            // resolve the call and note the table it touches
            const resolved = this.types.resolve(context.objects, entry, context.scope);
            const method = resolved.object.method(resolved.name);
            touched.add(resolved.object.table[TABLE].sqlName);

            // record the call as its author's unless it does external work
            return method.prepare === undefined
                ? [
                      {
                          ...resolved.object.call(resolved.name, resolved.input),
                          author: entry.author,
                          actors: entry.actors,
                      },
                  ]
                : [];
        });

        // rehearse them over the rows, taking the rows of the branch's tables they leave changed
        const changed = await context.rehearse(over, replayed);
        const names = new Set(this.types.tables(context.objects).keys());
        const rows = changed.filter((row) => names.has(row.table));

        return {
            rows,
            tables: [...new Set([...touched, ...rows.map((row) => row.table)])].toSorted(),
        };
    }

    /** Read the stored entries in position order, with their identifiers and positions. */
    async #stored() {
        const stored = await this.reader
            .read(this.types.entry.table)
            .findMany({ where: { parent: { id: this.id } } });

        return stored
            .map((entry) => STORED_ENTRY.parse(entry))
            .map((entry) => ({
                ...entry,
                id: String(entry["id"]),
                position: Number(entry["position"]),
            }))
            .toSorted((left, right) => left.position - right.position);
    }

    /** Build the key of a branch row from its table and key. */
    static #named(entry: { readonly table: string; readonly key: unknown }): string {
        return JSON.stringify([entry.table, entry.key]);
    }
}
