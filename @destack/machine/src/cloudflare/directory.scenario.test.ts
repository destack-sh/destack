import { Region, space } from "@destack/account/object";
import accountPackage from "@destack/account/package";
import { connectBunSqlite } from "@destack/db/bun";
import { MemoryBlobStorage } from "@destack/resource";
import { ResourceContext } from "@destack/resource/context";
import { CallKey, PackageMount } from "@destack/object";
import { ObjectConnection } from "@destack/object/client";
import { WorkloadInstance } from "@destack/object/workload";
import { testSimulation } from "@destack/test/world";
import { expect, onTestFinished, test } from "@destack/test";
import { TestUniverse } from "@destack/universe/test";
import { directoryConfiguration, directoryWorkload } from "./directory.ts";
import { CloudflareMachine } from "./machine.ts";

/** How long the directory may take to start a space or to stop: 5 seconds. */
const START_MILLISECONDS = 5_000;

test("start the spaces of a new account", async () => {
    // open a universe and a region's managed machine
    const simulation = testSimulation();
    const universe = await TestUniverse.open({
        regions: [
            {
                code: "eu",
                name: "Europe",
                relay: "https://relay-eu.machine.test",
                countries: ["DE"],
            },
            {
                code: "us",
                name: "United States",
                relay: "https://relay-us.machine.test",
                countries: ["US"],
            },
        ],
        simulation,
    });
    onTestFinished(() => universe[Symbol.asyncDispose]());
    const host = await universe.machine("us");
    onTestFinished(() => host[Symbol.asyncDispose]());

    // follow the directory as the machine, in a database of its own
    const environment = simulation.environment("directory");
    const { tables } = CloudflareMachine.database;
    const database = await connectBunSqlite(":memory:", tables, { environment });
    await database.migrate(tables, { scope: host.id });
    const started: string[] = [];
    const instance = await WorkloadInstance.start(directoryWorkload, {
        environment,
        resources: new ResourceContext().bind(directoryConfiguration, {
            database,
            blobs: new MemoryBlobStorage(environment.crypto),
            machine: host.identity,
            publisher: ObjectConnection.open({
                url: ObjectConnection.url(
                    PackageMount.url(host.universe.origin, accountPackage.id),
                ),
                authorize: host.authorize(accountPackage.id),
                environment,
            }),
            start: async (id) => {
                started.push(id);
            },
        }),
        callKey: () => CallKey.of(host.keyring, environment.crypto),
        serverOptions: () => ({
            environment,
            authenticate: () => Promise.reject(new Error("the directory serves no call")),
            authorizeMachine: () => Promise.reject(new Error("the directory serves no call")),
            drainTimeout: START_MILLISECONDS,
        }),
    });
    onTestFinished(() => instance.close());

    // create an account in the region
    const owner = await universe.signIn("owner@example.test");
    const created = await owner.client(accountPackage).account.create({
        scope: owner.id,
        handle: "example",
        name: "Example",
        kind: "shared",
        region: Region.reference("us"),
    });
    const placed = await universe.storage.database
        .snapshot()
        .read(space.table)
        .findMany({ where: { scope: created.id } });

    // start each of its spaces, none of them asked for by a request
    await simulation.until(
        () => placed.every(({ id }) => started.includes(id)),
        START_MILLISECONDS,
    );
    expect(placed.map(({ name }) => name)).toEqual(["home"]);
});
