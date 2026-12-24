import type { DatabaseState, TableState } from "@destack/db";
import { DatabaseHandle } from "@destack/db/database";
import { Database } from "@destack/installation/object";
import { ResourceState } from "@destack/object";
import { ReleaseTypes, SpaceStorage } from "../space/index.ts";
import type { TestSpace } from "./space.ts";

/** A column of every object's table that the earlier engine lacks. */
export const ADDED_COLUMN = "manager_object";

/** Report whether a column, constraint or index exists in the earlier engine. */
function isEarlier(each: unknown): boolean {
    return !JSON.stringify(each).includes(ADDED_COLUMN);
}

/** Remove the added column from a table with its constraints and indexes. */
function earlier(state: TableState): TableState {
    return {
        ...state,
        table: {
            ...state.table,
            columns: state.table.columns.filter(isEarlier),
            constraints: state.table.constraints.filter(isEarlier),
            indexes: state.table.indexes.filter(isEarlier),
        },
    };
}

/** Remove the added column from one table of a state. */
function earlierState({ tables }: DatabaseState, name: string): DatabaseState {
    const list = (states: readonly TableState[]) =>
        states.map((state) => (state.table.name === name ? earlier(state) : state));

    return { tables: { sqlite: list(tables.sqlite), postgresql: list(tables.postgresql) } };
}

/** Stop a space and migrate its main database to the earlier engine's tables. */
export async function stageEarlierEngine(fixture: TestSpace, name: string): Promise<void> {
    // describe the applied states without the column
    const { database, id } = fixture;
    const { machine, volume } = await fixture.space;
    const { storage } = machine;
    const snapshot = database.snapshot();
    const main = await Database.main(snapshot, id);
    const digests = ResourceState.applied(await Database.states(snapshot, main)).toSorted();
    const states = await Promise.all(
        digests.map(async (digest) =>
            earlierState(
                SpaceStorage.describe(storage, await volume.blobs.readJson(digest, ReleaseTypes)),
                name,
            ),
        ),
    );
    await fixture.stop();

    // purge the column under the earlier engine's stamp
    const declared = SpaceStorage.tables(storage, states, database);
    const owners = declared.flat().filter((state) => state.table.name === name);
    const purged = owners.map((state) => state.package.id);
    const plan = await DatabaseHandle.plan(database, declared, main.id, purged);
    const stamp = await SpaceStorage.stamp(digests, async () => declared, machine.environment);
    await database.apply(plan, main.id, id, stamp);
}
