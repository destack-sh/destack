import { and, eq, Key, TABLE } from "@destack/db";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { EVERYONE } from "../feed/audience.ts";
import { Feed } from "../feed/feed.ts";
import type { Query } from "../query/query.ts";
import { openReplica, project, START, tag } from "../test/fixture.ts";
import { ReplicaSet } from "./set.ts";
import { StoredRows } from "./stored.ts";
import { replicaKey } from "./table.ts";

/** Key a row under a replica's name. */
function keyOf(name: string, table: typeof project | typeof tag, id: string) {
    return {
        name,
        scope: "inbox",
        table: table[TABLE].sqlName,
        key: Key.name(table, { id }),
        concealed: [],
    };
}

test("hide stored rows from a kept list", async () => {
    // follow two projects
    const simulation = testSimulation({ seed: 1, start: START });
    const local = await openReplica({ simulation });
    await local.transaction(async (transaction) => {
        await transaction.insert(project).values([
            { id: "p1", scope: "inbox", name: "Plan" },
            { id: "p2", scope: "inbox", name: "Move" },
        ]);
        await transaction
            .insert(replicaKey)
            .values([keyOf("work", project, "p1"), keyOf("work", project, "p2")]);
    });

    // read the projects without stored rows
    const feed = new Feed(local, [project, replicaKey]);
    const audience = new StoredRows(local).exclude(EVERYONE);
    const query: Query = { table: project, scopes: ["inbox"], orderBy: { id: "asc" } };
    const idsOf = async () => {
        const rows = await feed.read({ projects: query }, audience, undefined, (dataflow) =>
            dataflow.read("projects"),
        );

        return rows.map(({ row }) => row["id"]);
    };

    // move the row of a project between its replica and the stored rows
    const stored = ReplicaSet.storedName(START);
    const move = async (from: string, to: string) =>
        local.transaction(async (transaction) => {
            const row = keyOf(from, project, "p2");
            await transaction
                .delete(replicaKey)
                .where(and(eq(replicaKey.name, from), eq(replicaKey.key, row.key)));
            await transaction.insert(replicaKey).values({ ...row, name: to });
        });

    // store a project, then follow the project again
    const lists = [await idsOf()];
    await move("work", stored);
    lists.push(await idsOf());
    await move(stored, "work");
    lists.push(await idsOf());
    expect(lists).toEqual([["p1", "p2"], ["p1"], ["p1", "p2"]]);
});
