import { eq, Key, TABLE } from "@destack/db";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { EVERYONE } from "../feed/audience.ts";
import { Feed } from "../feed/feed.ts";
import type { Query } from "../query/query.ts";
import { openReplica, project, START } from "../test/fixture.ts";
import { ReplicaSet } from "./set.ts";
import { replicaOrphan } from "./table.ts";

test("hide orphans from a list", async () => {
    // follow two projects
    const simulation = testSimulation({ seed: 1, start: START });
    const local = await openReplica({ simulation });
    await local.transaction(async (transaction) => {
        await transaction.insert(project).values([
            { id: "p1", scope: "inbox", name: "Plan" },
            { id: "p2", scope: "inbox", name: "Move" },
        ]);
    });

    // read the projects without orphans
    const feed = new Feed(local, [project, replicaOrphan]);
    const audience = new ReplicaSet(local).hideOrphans(EVERYONE);
    const query: Query = { table: project, scopes: ["inbox"], orderBy: { id: "asc" } };
    const idsOf = async () => {
        const rows = await feed.read({ projects: query }, audience, undefined, (dataflow) =>
            dataflow.read("projects"),
        );

        return rows.map(({ row }) => row["id"]);
    };

    // make a project an orphan, then adopt the project
    const orphan = {
        table: project[TABLE].sqlName,
        key: Key.name(project, { id: "p2" }),
        at: START,
    };
    const lists = [await idsOf()];
    await local.transaction(async (transaction) =>
        transaction.insert(replicaOrphan).values(orphan),
    );
    lists.push(await idsOf());
    await local.transaction(
        async (transaction) =>
            await transaction.delete(replicaOrphan).where(eq(replicaOrphan.key, orphan.key)),
    );
    lists.push(await idsOf());
    expect(lists).toEqual([["p1", "p2"], ["p1"], ["p1", "p2"]]);
});

test("delete only orphans among some keys", async () => {
    // make one of two projects an orphan
    const local = await openReplica({ simulation: testSimulation({ seed: 1, start: START }) });
    const key = Key.name(project, { id: "p2" });
    await local.transaction(async (transaction) => {
        await transaction.insert(project).values([
            { id: "p1", scope: "inbox", name: "Plan" },
            { id: "p2", scope: "inbox", name: "Move" },
        ]);
        const orphan = { table: project[TABLE].sqlName, key, at: START };
        await transaction.insert(replicaOrphan).values(orphan);
    });

    // delete the orphans among both keys
    const replicas = new ReplicaSet(local);
    await replicas.deleteOrphans(project, [Key.name(project, { id: "p1" }), key]);
    const ids = (await local.select({ id: project.id }).from(project)).map(({ id }) => id);
    expect({ ids, hasOrphans: await replicas.hasOrphans() }).toEqual({
        ids: ["p1"],
        hasOrphans: false,
    });
});
