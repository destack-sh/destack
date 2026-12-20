import { AccessContext, Caller, principal } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { space } from "@destack/account/object";
import { connectWasmSqlite, WasmClient } from "@destack/db/browser";
import { BlobStore } from "@destack/db/database";
import { SqliteDatabase } from "@destack/db/sqlite";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { DatabasePersonalKeyring, EventStore } from "@destack/event/store";
import { LocalKeyring } from "@destack/identity";
import { argument, plural, t } from "@destack/locale";
import {
    call,
    CallKey,
    defineObject,
    field,
    ObjectDescription,
    ObjectType,
    Package,
    shareable,
} from "@destack/object";
import { Subscription } from "@destack/object/client";
import { implementPackage, ObjectPackage, ObjectStore } from "@destack/object/server";
import objectPackage from "@destack/object/package";
import { PackageVersion } from "@destack/package";
import { MemoryBlobStorage } from "@destack/resource";
import { Identifier } from "@destack/schema";
import { RequestId, Scope, Subject } from "@destack/sync";
import { TelemetryScope } from "@destack/telemetry";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { PageDevice } from "../browser/device.ts";
import { ViewContext } from "../declare/context.ts";
import { acceptHostedDevices } from "./browser.ts";

/** The tasks package mounted inside the shell's worker. */
const tasksPackage = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000d1",
    name: "@example/tasks",
    version: "2026.12.0",
});

/** A task object declared only by the mounted child app. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: space,
        fields: { title: field.string() },
        traits: [shareable({})],
    },
    (method) => ({
        create: method.create({ permission: "manage" }),
        update: method.update({ permission: "manage" }),
    }),
    { package: tasksPackage },
);

test("host a mounted app's device in the user worker so ready and rows answer", async () => {
    // set up a shared browser simulation with a page and a running user worker
    await using simulation = testSimulation();
    const browser = new BrowserSimulation(simulation);
    const page = browser.environment("page");
    const worker = browser.environment("worker");
    const userId = Identifier.create("user", page);
    const spaceId = Identifier.create("space", page);
    const installationId = Identifier.create("installation", page);
    const user = principal.user.reference(Scope.universe.id, userId);
    const caller = Caller.of(user);

    // open an in-memory remote store for the space, grant ownership to the user and seed one task
    const declaredPackage = Package.of(tasksPackage, { objects: [task] });
    const declared = ObjectStore.declare([declaredPackage], [space.table], []);
    const homeClient = await WasmClient.memory(worker);
    const homeDatabase = new SqliteDatabase(homeClient, declared, "embedded", "writer", {
        environment: worker,
        name: "home",
    });
    await homeDatabase.migrate(declared.tables, { scope: spaceId });
    const storage = new MemoryBlobStorage(worker.crypto);
    const blobs = new BlobStore({ storage, database: homeDatabase, environment: worker });
    const keyring = await LocalKeyring.read(LocalKeyring.generate(worker), worker);
    const events = new EventStore({
        blobs,
        kinds: [call.eventKind()],
        personal: new DatabasePersonalKeyring(homeDatabase, keyring, worker),
        environment: worker,
    });
    const spaceReference = space.reference(Scope.universe.id, spaceId);
    const home = await ObjectStore.memory(spaceReference, {
        servers: [
            {
                kind: "builtin",
                implementation: implementPackage(declaredPackage, {}),
                build: await ObjectPackage.build(declaredPackage, worker.crypto),
                dependencies: async () => [],
            },
        ],
        policies: [space],
        chain: async () => undefined,
        principal: Subject.parse(spaceReference),
        origin: { package: PackageVersion.of(objectPackage) },
        events,
        callKey: (crypto) => CallKey.of(keyring, crypto),
        environment: worker,
    });
    const access = new TestAccess(home.database, worker);
    await access.replicateScope(spaceReference, space.policy);
    await access.replicateOwner(spaceReference, user, 0);
    const [created] = await home.mutate(AccessContext.of(caller, worker.clock.now()), {
        id: RequestId.create(worker),
        calls: [task.call("create", { spaceId, title: "Ship hosted device fix" })],
    });

    // accept hosted devices in the worker with none of the child app's types preloaded
    let isRemoteClosed = false;
    let isDatabaseClosed = false;
    const instruments = TelemetryScope.of(import.meta.destack.package, worker.telemetry);
    let stopHosted = acceptHostedDevices(user.id, [space], worker, instruments, {
        database: async (name, tables) => {
            const client = await WasmClient.memory(worker);
            const database = connectWasmSqlite(client, tables, {
                name,
                log: "session",
                environment: worker,
            });

            return {
                database,
                close: async () => {
                    isDatabaseClosed = true;
                    await client.close();
                },
            };
        },
        remote: () => {
            const served = home.asRemote(caller);

            return {
                remote: served,
                publisher: () => served,
                close: () => {
                    isRemoteClosed = true;
                },
            };
        },
    });

    // host the child app's device from the page and open the space scope
    const accountId = Identifier.create("account", page);
    const context = ViewContext.parse({
        installation: { id: installationId, name: "tasks" },
        space: spaceId,
        account: accountId,
        address: "@florian",
        view: "tasks",
        build: "0".repeat(64),
        base: "/tasks",
        root: "",
        locale: "en-US",
        timeZone: "UTC",
        universe: "https://destack.test",
        catalogs: [],
        user,
    });
    const device = PageDevice.host(
        context,
        { root: "https://tasks--home--florian.space.test", session: "grant-token" },
        Promise.resolve(undefined),
        [task.typeReference],
        [ObjectDescription.of(task)],
        page,
    );
    try {
        // wait for readiness and read the seeded row through the hosted device's live rows stream
        const { replica } = device.open(spaceId, ObjectType.keyed([task]), undefined, page);
        await simulation.wait(replica.$ready);
        const rows = await simulation.wait(
            Subscription.read(replica.$collection(task).findMany().subscribe()),
        );

        // expect the hosted device to sync access and answer with the seeded task
        expect(rows).toEqual([
            expect.objectContaining({ id: created.id, title: "Ship hosted device fix" }),
        ]);

        // send a stale stop with an old id and verify the active hosted device stays serving
        const control = page.broadcast.open(`destack:${user.id}:host`);
        control.send({ kind: "stop", name: device.name, id: "stale-host-id" });
        control.close();

        // write an edit through the hosted device and expect it to sync to the remote store
        await simulation.wait(
            replica.$call(task, "update", { id: created.id, title: "Synced from hosted device" }),
        );
        const remoteRows = await home.database.select().from(task.table);
        expect(remoteRows).toEqual([
            expect.objectContaining({ id: created.id, title: "Synced from hosted device" }),
        ]);

        // restart the user worker (simulating tab handoff) and verify the hosted device re-registers on host-ready
        await stopHosted();
        const rehosted = Promise.withResolvers<void>();
        const observer = page.broadcast.open(`destack:${user.id}:host`);
        const observed = observer.on((message) => {
            if (
                typeof message === "object" &&
                message !== null &&
                "kind" in message &&
                message.kind === "host-serving"
            ) {
                rehosted.resolve();
            }
        });
        stopHosted = acceptHostedDevices(user.id, [space], worker, instruments, {
            database: async (name, tables) => {
                const client = await WasmClient.memory(worker);
                const database = connectWasmSqlite(client, tables, {
                    name,
                    log: "session",
                    environment: worker,
                });

                return {
                    database,
                    close: async () => {
                        isDatabaseClosed = true;
                        await client.close();
                    },
                };
            },
            remote: () => {
                const served = home.asRemote(caller);

                return {
                    remote: served,
                    publisher: () => served,
                    close: () => {
                        isRemoteClosed = true;
                    },
                };
            },
        });
        await simulation.wait(rehosted.promise);
        observed[Symbol.dispose]();
        observer.close();
        const { replica: restarted } = device.open(
            spaceId,
            ObjectType.keyed([task]),
            undefined,
            page,
        );
        await simulation.wait(restarted.$ready);
        const rowsAfterRestart = await simulation.wait(
            Subscription.read(restarted.$collection(task).findMany().subscribe()),
        );
        expect(rowsAfterRestart).toEqual([
            expect.objectContaining({ id: created.id, title: "Synced from hosted device" }),
        ]);
        await simulation.wait(
            restarted.$call(task, "update", {
                id: created.id,
                title: "Synced after worker restart",
            }),
        );
        const restartedRows = await home.database.select().from(task.table);
        expect(restartedRows).toEqual([
            expect.objectContaining({ id: created.id, title: "Synced after worker restart" }),
        ]);
    } finally {
        await device.close();
        await stopHosted();
        await homeClient.close();
    }

    expect({ isRemoteClosed, isDatabaseClosed }).toEqual({
        isRemoteClosed: true,
        isDatabaseClosed: true,
    });
});
