import { expect, onTestFinished, refusal, test } from "@destack/test";
import { PackageId, PackageVersion } from "@destack/package";
import { none, Policy, principal, relation, self, through, union } from "@destack/access";
import { Package } from "../declare/package.ts";
import { TaskGroup, abortable } from "@destack/environment";
import { Identifier, nth, present } from "@destack/schema";
import { argument, plural, t } from "@destack/locale";
import { type Call, RequestId, Scope, SyncError } from "@destack/sync";
import { TestDatabase } from "@destack/db/test";
import { defineObject } from "../object/object.ts";
import { field } from "../field/index.ts";
import { defineServer, serveObject } from "../server/index.ts";
import type { ObjectRemote } from "../replica/remote.ts";
import { testSimulation, TestObjectStore } from "../test/index.ts";
import { deviceDatabase, deviceWorker, holdRemote } from "../../tests/fixture/browser.ts";
import { DeviceReplica } from "./replica.ts";
import { ElevatedError } from "../client/index.ts";
import { ChannelReplica } from "../client/browser.ts";
import { DeviceElection } from "../client/election.ts";
import { BrowserSimulation } from "@destack/environment/browser/simulation";

/** The package declaring the meters. */
const METERS = {
    package: PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000e1",
        name: "@example/meters",
        version: "2026.10.0",
    }),
};

/** The policy of meters, which another package than theirs declares. */
const meterPolicy = new Policy(principal.space.package, { name: "meter", permissions: {} });

/** Meters their owners add to, and reset after a recent sign-in. */
const meter = defineObject(
    {
        name: "meter",
        plural: "meters",
        title: t`${plural(argument("count"), { one: "meter", other: "meters" })}`,
        scope: [principal.space],
        fields: {
            owner: field.subject().caller(),
            title: field.string(),
            resets: field.integer().default(0),
        },
        access: {
            represents: meterPolicy,
            permissions: {
                read: relation("owner"),
                write: union(relation("owner"), through("scope", "manage")),
                reset: union(relation("owner"), through("scope", "manage")),
                delete: union(relation("owner"), through("scope", "manage")),
            },
            elevated: {
                reset: { assurance: 2, maxAge: 900_000 },
                delete: { assurance: 2, maxAge: 900_000 },
            },
        },
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
        reset: method.mutation({ title: t`Reset`, permission: "reset" }),
        delete: method.delete(),
    }),
    METERS,
);

/** Installations of a space, whose policy the engine declares. */
const installation = defineObject(
    {
        name: "installation",
        plural: "installations",
        title: t`${plural(argument("count"), { one: "installation", other: "installations" })}`,
        scope: [principal.space],
        fields: { packageId: field.string(PackageId) },
        access: {
            represents: principal.installation,
            permissions: { read: none(), replicate: self(), run: self() },
            reserved: ["replicate", "run"],
        },
    },
    () => ({}),
    METERS,
);

/** The package of the meters. */
const meters = Package.of(meter.package, { objects: [meter, installation] });

/** Serve a meter in a space, with a device of its owner over a remote the test controls. */
async function serveMeter() {
    // serve the meters
    const simulation = testSimulation({ skew: { offset: 0, drift: 0 } });
    const world = simulation.environment("space");
    const owner = principal.user.reference(Scope.universe.id, Identifier.create("user", world));
    const spaceId = Identifier.create("space", world);
    const served = await TestObjectStore.open({
        scope: principal.space.reference(Scope.universe.id, spaceId),
        packages: [
            serveObject(),
            defineServer(meters, {
                objects: {
                    meter: {
                        methods: {
                            reset: (call) => call.update({ resets: call.target.resets + 1 }),
                        },
                    },
                },
            }),
        ],
        simulation,
        node: "space",
        owners: [owner],
    });
    onTestFinished(() => served[Symbol.asyncDispose]());
    const home = served.as(owner).stepUp().connect(meters);
    const { id } = await served
        .as(owner)
        .client(meters)
        .meter.create({ scope: spaceId, title: "Visits" });

    // read what the home ran
    const read = async () => {
        const { title, resets } = await served
            .as(owner)
            .client(meters)
            .meter.get({ id, scope: spaceId });

        return { title, resets };
    };

    // open the owner's device over one database, running until it closes
    const environment = simulation.environment("device");
    const objects = { meter };
    const storage = await TestDatabase.create(DeviceReplica.tables(objects), {
        environment,
        dialect: "sqlite",
    });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, objects);
    const open = async (push: ObjectRemote["push"]) => {
        const client = await DeviceReplica.open({
            environment,
            database: storage.database,
            objects,
            scope: spaceId,
            caller: owner,
            remote: { ...holdRemote(home, Promise.resolve(), new Set()), push },
        });
        const rows = client.meter.findMany().subscribe();
        const tasks = new TaskGroup();
        void tasks.run((signal) => client.$run(signal));
        await rows.ready;

        return {
            client,
            close: async () => {
                void rows.close();
                await tasks.close();
                await client.$close();
            },
        };
    };

    // name a reset, and lose a push as a stalled network does
    const reset = { type: meter.typeReference, method: "reset", input: { id, scope: spaceId } };
    const lose = async (): Promise<never> => {
        await environment.clock.sleep(20_000);
        throw SyncError.of("CONNECTION_UNAVAILABLE", "connection is unavailable: no answer");
    };

    // push one call to the home at once or from a queue, reading how it went
    const push = async (call: Call, mutation: string, isQueued: boolean) => {
        const input = { scope: spaceId, mutations: [{ id: mutation, calls: [call] }], isQueued };
        const { outcome } = nth((await home.store.push(input)).outcomes, 0);

        return "error" in outcome ? [outcome.error.reason, outcome.error.message] : "ran";
    };

    return {
        served,
        owner,
        simulation,
        environment,
        home,
        storage,
        spaceId,
        id,
        read,
        open,
        reset,
        lose,
        push,
    };
}

test("refuse elevated calls from a queue", async () => {
    // push a reset at once and from a queue, then the first one again
    const { served, read, reset, push } = await serveMeter();
    const call = meter.call("reset", reset.input);
    const first = RequestId.create(served.environment);
    const outcomes = [
        await push(call, first, false),
        await push(call, RequestId.create(served.environment), true),
        await push(call, first, false),
    ];

    expect({ outcomes, meter: await read() }).toEqual({
        outcomes: [
            "ran",
            ["QUEUE_BLOCKED", "cannot 'reset' meter: the call waited in a queue"],
            "ran",
        ],
        meter: { title: "Visits", resets: 1 },
    });
});

test("end an elevated call without an answer", async () => {
    // reset over a network that passes nothing on, then close the device
    const { simulation, storage, home, id, read, open, lose } = await serveMeter();
    const pushed: string[] = [];
    const lost = await open((_home, { mutations }) => {
        pushed.push(...mutations.map((each) => each.id));

        return lose();
    });
    const refused = await simulation.wait(refusal(lost.client.meter.reset({ id })));
    const stored = await lost.client.$prediction.inspect(storage.database);
    await lost.close();

    // open it again with a connection
    const later: string[] = [];
    const found = await open((to, push, signal) => {
        later.push(...push.mutations.map((each) => each.id));

        return home.push(to, push, signal);
    });
    await simulation.sleep(60_000);
    await found.close();

    expect({
        refused: refused.slice(0, 2),
        identifiers: new Set(pushed).size,
        stored,
        later,
        meter: await read(),
    }).toEqual({
        refused: ["BAD_GATEWAY", "OUTCOME_UNREACHABLE"],
        identifiers: 1,
        stored: { pending: [], executed: 0, rejected: 0 },
        later: [],
        meter: { title: "Visits", resets: 0 },
    });
});

test("end an elevated call after a sleep", async () => {
    // lose the push of a reset while the computer sleeps for an hour
    const { simulation, environment, home, id, read, open } = await serveMeter();
    let pushes = 0;
    const device = await open(async (to, push, signal) => {
        pushes += 1;
        if (pushes > 1) {
            return await home.push(to, push, signal);
        }
        await environment.clock.sleep(3000);
        simulation.bump("device", 3_600_000);
        simulation.bump("space", 3_600_000);
        throw SyncError.of("CONNECTION_UNAVAILABLE", "connection is unavailable: the socket ended");
    });
    const refused = await simulation.wait(refusal(device.client.meter.reset({ id })));
    await device.close();

    expect({ pushes, refused: refused.slice(0, 2), meter: await read() }).toEqual({
        pushes: 1,
        refused: ["BAD_GATEWAY", "OUTCOME_UNREACHABLE"],
        meter: { title: "Visits", resets: 0 },
    });
});

test("read the outcome of a lost answer", async () => {
    // lose the first answer of a reset the home ran
    const { simulation, home, id, read, open, lose } = await serveMeter();
    let pushes = 0;
    const device = await open(async (to, push, signal) => {
        pushes += 1;
        const answer = await home.push(to, push, signal);

        return pushes === 1 ? await lose() : answer;
    });
    const { resets } = await simulation.wait(device.client.meter.reset({ id }));
    await device.close();

    expect({ pushes, resets, meter: await read() }).toEqual({
        pushes: 2,
        resets: 1,
        meter: { title: "Visits", resets: 1 },
    });
});

test("wait for a slow home", async () => {
    // answer a reset after the time limit over a live connection
    const { simulation, environment, home, id, read, open } = await serveMeter();
    let pushes = 0;
    const device = await open(async (to, push, signal) => {
        pushes += 1;
        const answer = await home.push(to, push, signal);
        await environment.clock.sleep(45_000);

        return answer;
    });
    const { resets } = await simulation.wait(device.client.meter.reset({ id }));
    await device.close();

    expect({ pushes, resets, meter: await read() }).toEqual({
        pushes: 1,
        resets: 1,
        meter: { title: "Visits", resets: 1 },
    });
});

test("send elevated calls after queued changes", async () => {
    // rename the meter and reset it at once
    const { simulation, home, id, read, open } = await serveMeter();
    const methods: string[] = [];
    const device = await open((to, push, signal) => {
        methods.push(
            ...push.mutations.flatMap(({ calls: sent }) => sent.map((call) => call.method)),
        );

        return home.push(to, push, signal);
    });
    await device.client.meter.update({ id, title: "Visitors" }).predicted;
    await simulation.wait(device.client.meter.reset({ id }));
    await device.close();

    expect({ methods, meter: await read() }).toEqual({
        methods: ["update", "reset"],
        meter: { title: "Visitors", resets: 1 },
    });
});

test("refuse an elevated undo from a queue", async () => {
    // create a meter, and push its undo from a queue, then at once
    const { served, spaceId, push } = await serveMeter();
    const id = Identifier.create("meter", served.environment);
    const request = RequestId.create(served.environment);
    const create = meter.call("create", { id, scope: spaceId, title: "Visitors" });
    const undo = { ...create, method: "undo", input: { id, scope: spaceId, request } };
    const outcomes = [
        await push(create, request, true),
        await push(undo, RequestId.create(served.environment), true),
        await push(undo, RequestId.create(served.environment), false),
    ];

    expect(outcomes).toEqual([
        "ran",
        ["QUEUE_BLOCKED", "cannot 'undo' meter: the call waited in a queue"],
        "ran",
    ]);
});

test("undo a creation after a lost connection", async () => {
    // create a meter, then undo it over a network that passes nothing on
    const { simulation, storage, home, open, lose } = await serveMeter();
    let isLost = false;
    const { client, close } = await open(async (to, push, signal) =>
        isLost ? await lose() : await home.push(to, push, signal),
    );
    const titles = async () => (await client.meter.findMany()).map(({ title }) => title).toSorted();
    await simulation.wait(client.meter.create({ title: "Visitors" }));
    isLost = true;
    const refused = await simulation.wait(refusal(client.$undoStack.undo()));
    const stored = await client.$prediction.inspect(storage.database);

    // connect again, and undo it once more
    isLost = false;
    await simulation.sleep(60_000);
    const before = await titles();
    const isUndone = await simulation.wait(client.$undoStack.undo());
    await simulation.sleep(1_000);
    const after = await titles();
    await close();

    expect({ refused: refused.slice(0, 2), stored, before, isUndone, after }).toEqual({
        refused: ["BAD_GATEWAY", "OUTCOME_UNREACHABLE"],
        stored: { pending: [], executed: 0, rejected: 0 },
        before: ["Visitors", "Visits"],
        isUndone: true,
        after: ["Visits"],
    });
});

/** Serve a meter to the tabs of one browser over a remote. */
async function serveTabs(
    { simulation, owner, spaceId }: Awaited<ReturnType<typeof serveMeter>>,
    remote: (scope: string) => ObjectRemote,
) {
    // open the device in the tab that leads
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { meter };
    const worker = deviceWorker({
        database: await deviceDatabase(objects, environment),
        objects,
        caller: owner,
        device: principal.device.reference("universe", Identifier.create("device", environment)),
        remote,
        environment,
        scope: spaceId,
    });

    // open a tab, which leads until it closes
    const open = async () => {
        const election = DeviceElection.start("notes", "build-1", worker, environment);
        onTestFinished(() => election.close());
        const tab = ChannelReplica.open({
            package: meter.package.id,
            actor: undefined,
            environment,
            name: "notes",
            objects: { meter, installation },
            scope: spaceId,
            caller: owner,
            election,
        });
        onTestFinished(() => tab.$close());
        const rows = tab.meter.findMany().subscribe();
        onTestFinished(() => rows.close());
        await simulation.wait(rows.ready);

        return { tab, election };
    };

    return { environment, open };
}

test("repeat a call once across tabs", async () => {
    // open two tabs over one device whose sign-in is not recent, until the person confirms it
    const fixture = await serveMeter();
    const { simulation, served, owner, home, id, read } = fixture;
    const signedIn = served.as(owner).connect(meters);
    let isConfirmed = false;
    const { environment, open } = await serveTabs(fixture, (scope) => {
        const [before, after] = [signedIn.at(scope), home.at(scope)];

        return {
            ...holdRemote(before, Promise.resolve(), new Set()),
            push: (to, push, signal) => (isConfirmed ? after : before).push(to, push, signal),
        };
    });
    const [{ tab: first }, { tab: second }] = [await open(), await open()];

    // reset it from the first tab in one call and in two, which retains each refused mutation alone
    const refuse = async (submission: PromiseLike<unknown>) => {
        const refused = await simulation.wait(
            Promise.resolve(submission).then(
                () => undefined,
                (error: unknown) => error,
            ),
        );

        return present(ElevatedError.mutation(refused), "the refused mutation");
    };
    const denied = await refuse(first.meter.reset({ id }));
    const several = await refuse(
        first.$mutation(async (mutation) => {
            await mutation.call(meter, "reset", { id });
            await mutation.call(meter, "reset", { id });
        }),
    );
    const { refusals: stored } = first.$sync.value.push;

    // send it from both tabs under one identifier
    isConfirmed = true;
    const request = RequestId.create(environment);
    const repeat = (tab: typeof first) =>
        tab.$mutation(async (mutation) => {
            for (const { method, input } of denied.calls) {
                await mutation.call(meter, method, input);
            }
        }, request);
    await simulation.wait(Promise.all([repeat(first), repeat(second)]));

    const call = { ...meter.call("reset", { id, scope: fixture.spaceId }), input: { id } };
    expect({ denied, several, stored, meter: await read() }).toEqual({
        denied: { scope: fixture.spaceId, calls: [call] },
        several: { scope: fixture.spaceId, calls: [call, call] },
        stored: [],
        meter: { title: "Visits", resets: 1 },
    });
});

test("read a type the device lacks", async () => {
    // read installations in a tab over a device that knows meters alone
    const fixture = await serveMeter();
    const { open } = await serveTabs(fixture, (scope) => fixture.home.at(scope));
    const { tab } = await open();

    expect(await fixture.simulation.wait(tab.installation.findMany())).toEqual([]);
});

test("repeat an elevated call at a later node", async () => {
    // reset from a second tab while the first one's push has no answer
    const fixture = await serveMeter();
    const { simulation, home, id, read } = fixture;
    let pushes = 0;
    const { open } = await serveTabs(fixture, (scope) => {
        const connection = home.at(scope);

        return {
            ...holdRemote(connection, Promise.resolve(), new Set()),
            push: async (to, push, signal) => {
                pushes += 1;

                return pushes === 1
                    ? await abortable(new Promise<never>(() => {}), present(signal, "a signal"))
                    : await connection.push(to, push, signal);
            },
        };
    });
    const [leading, waiting] = [await open(), await open()];
    const reset = Promise.resolve(waiting.tab.meter.reset({ id }));

    // close the first tab past the limit
    await simulation.sleep(40_000);
    const before = pushes;
    void leading.tab.$close();
    await simulation.wait(leading.election.close());
    const { resets } = await simulation.wait(reset);

    expect({ before, pushes, resets, meter: await read() }).toEqual({
        before: 1,
        pushes: 2,
        resets: 1,
        meter: { title: "Visits", resets: 1 },
    });
});
