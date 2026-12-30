import { expect, test } from "@destack/test";
import { eq, TABLE } from "@destack/db";
import { testSimulation } from "@destack/test/world";
import { Feed } from "../feed/feed.ts";
import { label, open, openReplica, project, START, task } from "../test/fixture.ts";
import { Replica } from "./replica.ts";
import { replica, replicaKey, replicaPosition, replicaTables } from "./table.ts";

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
        {
            isHome: () => false,
            network: simulation.network.of("replica"),
            synced: () => synced.resolve(),
        },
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

test("snapshot past the keys of an undeclared table", async () => {
    const simulation = testSimulation({ seed: 1, start: START });
    const tables = [label, project, task, ...replicaTables];
    const source = await open({ simulation, tables });
    const local = await openReplica({ simulation, tables: [label, project, ...replicaTables] });
    const feed = new Feed(source, [label, project, task, replicaPosition]);
    await source.transaction(
        async (transaction) =>
            await transaction.insert(project).values({ id: "p1", scope: "inbox", name: "Plan" }),
    );
    const follow = async (replicated: Replica) => {
        const controller = new AbortController();
        const synced = Promise.withResolvers<void>();
        const following = replicated.follow(
            local,
            (from, signal) => feed.subscribe(replicated.queries, from.after, signal),
            controller.signal,
            {
                isHome: () => false,
                network: simulation.network.of("replica"),
                synced: () => synced.resolve(),
            },
        );
        await simulation.wait(synced.promise);
        controller.abort();
        await simulation.wait(following);
    };

    // follow projects, then keep a task key of a session that declared tasks
    await follow(new Replica({ name: "work", scope: "inbox", tables: [project] }));
    await local.transaction(
        async (transaction) =>
            await transaction.insert(replicaKey).values({
                name: "work",
                scope: "inbox",
                table: task[TABLE].sqlName,
                key: "t1",
                concealed: [],
            }),
    );

    // snapshot again over labels too, as a device does once it declares another type
    await source.transaction(
        async (transaction) =>
            await transaction.insert(label).values({ id: "l1", scope: "inbox", name: "red" }),
    );
    await follow(new Replica({ name: "work", scope: "inbox", tables: [label, project] }));

    // replicate both tables, keeping the task key until tasks are declared again
    expect({
        labels: await local.select({ id: label.id }).from(label),
        projects: await local.select({ id: project.id }).from(project),
        keys: await local
            .select({ key: replicaKey.key })
            .from(replicaKey)
            .where(eq(replicaKey.table, task[TABLE].sqlName)),
    }).toEqual({ labels: [{ id: "l1" }], projects: [{ id: "p1" }], keys: [{ key: "t1" }] });
});
