import { expect, test } from "@destack/test";
import { eq, TABLE } from "@destack/db";
import { testSimulation } from "@destack/test/world";
import { Feed } from "../feed/feed.ts";
import { open, openReplica, project, START, task } from "../test/fixture.ts";
import { Replica } from "./replica.ts";
import { replica, replicaPosition, replicaTables } from "./table.ts";

test("follow a replica whose record names an undeclared table", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const source = await open({ simulation });
    const local = await openReplica({ simulation, tables: [project, ...replicaTables] });
    const feed = new Feed(source, [project, task, replicaPosition]);
    const projects = new Replica({ name: "work", scope: "inbox", tables: [project] });
    await source.transaction(
        async (transaction) =>
            await transaction.insert(project).values({ id: "p1", scope: "inbox", name: "Plan" }),
    );

    // record the replica over tasks too, as a device does before it declares them again
    await local.transaction(
        async (transaction) =>
            await transaction.insert(replica).values({
                name: "work",
                scope: "inbox",
                tables: [project[TABLE].sqlName, task[TABLE].sqlName],
            }),
    );

    // follow projects alone until synced
    const controller = new AbortController();
    const synced = Promise.withResolvers<void>();
    const following = projects.follow(
        local,
        (from, signal) => feed.subscribe(projects.queries, from.after, signal),
        controller.signal,
        { network: simulation.network.of("replica"), synced: () => synced.resolve() },
    );
    await simulation.wait(synced.promise);
    controller.abort();
    await simulation.wait(following);

    // replicate the projects, and record projects alone
    expect({
        projects: await local.select({ id: project.id }).from(project),
        tables: await local
            .select({ tables: replica.tables })
            .from(replica)
            .where(eq(replica.name, "work")),
    }).toEqual({
        projects: [{ id: "p1" }],
        tables: [{ tables: [project[TABLE].sqlName] }],
    });
});
