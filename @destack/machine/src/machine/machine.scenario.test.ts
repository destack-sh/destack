import { TEST_UNIVERSE } from "@destack/universe/test";
import { accessGrant, principal } from "@destack/access";
import { eq, Table } from "@destack/db";
import * as accountObject from "@destack/account/object";
import { WebSocketUpgrade } from "@destack/environment";
import { Failure } from "@destack/error";
import {
    deployment,
    installation,
    installationRevision,
    instance,
} from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { PackageMount, SpaceMount, tag } from "@destack/object";
import objectPackage from "@destack/object/package";
import { RequestId } from "@destack/sync";
import { MachineOrigin } from "@destack/account/address";
import accountPackage from "@destack/account/package";
import { ObjectCollection } from "@destack/object/client";
import { Identifier, present, schema } from "@destack/schema";
import { expect, test, vi } from "@destack/test";
import { TestComputer } from "../computer/test/index.ts";
import { DOCUMENT } from "../gateway/test/origin.ts";
import { DEFAULT_IDLE_MILLISECONDS } from "../space/pool.ts";
import { workload } from "../test/build.ts";
import { ids, NOTES_INSTANCE, TestRuntime, TestSpace } from "../test/index.ts";
import { TestWorld } from "../test/world.ts";

test("keep the origin on rename", async () => {
    // serve a computer routing its names through the region's relay
    const world = await TestWorld.open();
    const relay = await TestComputer.relay(world);
    const { computer } = await TestComputer.serve(world, world.owner.account, "work", {
        relay: { kind: "url", url: relay.url },
    });
    const universe = world.universe.storage.database;
    const published = async () => {
        const [row] = await universe
            .select({ url: accountObject.endpoint.table.url })
            .from(accountObject.endpoint.table)
            .where(eq(accountObject.endpoint.table.parentId, computer.machine.id));

        return row?.url;
    };
    const origin = TEST_UNIVERSE.url(
        MachineOrigin.format(computer.machine.id, TEST_UNIVERSE.domains.machine),
    );
    await computer.waitUntil(universe, async () => (await published()) === origin);

    // rename the machine as itself, and wait until the relay's machine has the name
    const { machine, device } = computer;
    const accounts = ObjectCollection.http(
        accountPackage,
        {
            url: PackageMount.url(world.universe.origin, accountPackage.id),
            fetch: machine.fetch(accountPackage.id),
        },
        device.environment,
    );
    await accounts.machine.rename({
        accountId: world.owner.account,
        id: machine.id,
        name: "renamed",
    });
    const { directory } = relay.computer.computer.machine;
    await computer.waitUntil(universe, async () => {
        const named = await directory.snapshot
            .read(accountObject.machine.table)
            .findFirst({ where: { id: machine.id } });

        return named?.name === "renamed";
    });

    // keep the origin, with no follower failing
    expect([await published(), computer.captured(), relay.computer.captured()]).toEqual([
        origin,
        [],
        [],
    ]);
});

test("serve spaces while the relay is closed", async () => {
    // serve a space on a computer whose relay never opens
    const world = await TestWorld.open();
    const { computer, space } = await TestComputer.serve(world, world.owner.account, "work", {
        relay: { kind: "region" },
    });
    await computer.ready(space);
    world.telemetry.take();

    // restart it, serve the space, and warn of the tunnel
    const restarted = await computer.restart();
    await restarted.ready(space);
    const warnings = () =>
        world.telemetry
            .records()
            .filter((record) => record.event === "destack.tunnel.failed")
            .map((record) => record.attributes["destack.tunnel.reason"]);
    await world.simulation.until(() => warnings().length > 0);
    expect([...new Set(warnings())]).toEqual([
        "dialing https://relay-eu.machine.test/tunnel failed: TypeError: fetch failed: nothing serves https://relay-eu.machine.test",
    ]);
});

test("refuse a space not placed yet", async () => {
    // serve a space, then address one the directory has not placed
    const world = await TestWorld.open();
    const { computer, space } = await TestComputer.serve(world, world.owner.account, "work");
    await computer.ready(space);
    const unplaced = "space-01996ab0-0000-7000-8000-000000000003";
    const response = await computer.machine.serve(
        new Request(`${computer.endpoint}/spaces/${unplaced}/store/stream`),
    );

    // refuse it as unavailable, asking its caller to retry in a second
    const body = schema.looseObject({ message: schema.string() }).parse(await response.json());
    expect([response.status, response.headers.get("retry-after"), body.message]).toEqual([
        503,
        "1",
        `space '${unplaced}' is unavailable: cannot start: '${unplaced}' is unavailable: not placed yet`,
    ]);
});

test("refuse pages and sockets during a space's start", async () => {
    // serve a space, then have it start again until let through
    const world = await TestWorld.open();
    const { computer, space } = await TestComputer.serve(world, world.owner.account, "work");
    await computer.ready(space);
    const { machine } = computer;
    const started = await machine.space(space);
    const starting = Promise.withResolvers<typeof started>();
    vi.spyOn(machine, "open")
        .mockReturnValueOnce(starting.promise)
        .mockReturnValueOnce(starting.promise)
        .mockReturnValueOnce(starting.promise);

    // call it, and load a page and open a socket meanwhile
    const url = `${computer.endpoint}${SpaceMount.path(space)}/livez`;
    const calling = machine.serve(new Request(url));
    const page = await world.simulation.wait(
        machine.serve(new Request(url, { headers: DOCUMENT })),
    );
    const upgrade = WebSocketUpgrade.to(url, []);
    const socket = await world.simulation.wait(machine.serve(upgrade.request));
    const failure = await Failure.read(socket);
    const title = /<title>(.*?)<\/title>/u.exec(await page.text())?.[1];

    // refuse the page and the socket after a second, and answer the call once the space started
    starting.resolve(started);
    const called = await world.simulation.wait(calling);
    expect({
        page: [page.status, page.headers.get("retry-after"), title],
        socket: [failure.code, failure.reason, failure.retryAfter],
        called: called.status,
    }).toEqual({
        page: [503, "1", "Starting"],
        socket: ["SERVICE_UNAVAILABLE", "SPACE_UNAVAILABLE", 1000],
        called: 200,
    });
});

test("follow a space another object of the machine serves without waiting for its start", async () => {
    // serve a space, then evict it
    const world = await TestWorld.open();
    const { computer, space } = await TestComputer.serve(world, world.owner.account, "work");
    const { machine } = computer;
    await computer.ready(space);
    await world.simulation.idle();
    await machine.pool.evict(space);
    const position = { log: "work", epoch: "first", sequence: 1 };
    const resumed = {
        name: "stack",
        publication: "stack",
        scope: space,
        target: world.owner.home,
        parameters: {},
        revision: position,
        after: position,
    };
    const wait = async () => {
        // resume a follow, reporting whether it is ready within a second
        const { signal } = new AbortController();
        const publisher = machine.publisher(space);
        const ready = present(publisher.wait, "the publisher's wait")(resumed, signal);

        return await Promise.race([
            ready.then(() => "ready"),
            world.simulation.clock.sleep(1000).then(() => "asleep"),
        ]);
    };

    // expect it asleep while the machine's process serves it, and ready once another does
    const own = await world.simulation.wait(wait());
    vi.spyOn(machine, "isLocal").mockReturnValue(false);
    expect([own, await world.simulation.wait(wait())]).toEqual(["asleep", "ready"]);
});

test("wake a due space after restart and after drain then resume without a caller", async () => {
    // open a real on-demand machine, schedule a due alarm, stop the machine and jump past dueAt
    const fixture = await TestSpace.open();
    const dueAt = fixture.machine.clock.now() + 5_000;
    await fixture.machine.alarm.alarm(ids.space).setAlarm(dueAt);
    await fixture.stop();
    await fixture.simulation.jump(dueAt + 1_000);

    // start the machine again without calling the space: the alarm wakes it once up
    await fixture.start({});
    await fixture.simulation.idle();
    const isAwakeAfterRestart = fixture.machine.pool.get(ids.space) !== undefined;

    // drain the machine, schedule another alarm due while drained, then resume without calling the space
    await fixture.machine.drain();
    const afterDrain = fixture.machine.clock.now() + 5_000;
    await fixture.machine.alarm.alarm(ids.space).setAlarm(afterDrain);
    await fixture.simulation.jump(afterDrain + 1_000);
    const isAsleepWhileDrained = fixture.machine.pool.get(ids.space) === undefined;

    await fixture.machine.resume();
    await fixture.simulation.idle();
    const isAwakeAfterResume = fixture.machine.pool.get(ids.space) !== undefined;

    expect({ isAwakeAfterRestart, isAsleepWhileDrained, isAwakeAfterResume }).toEqual({
        isAwakeAfterRestart: true,
        isAsleepWhileDrained: true,
        isAwakeAfterResume: true,
    });
});

test("evict an idle space and wake it at its alarm", async () => {
    // open a real on-demand machine with an idle window and schedule an alarm past it
    const fixture = await TestSpace.open({
        activation: { kind: "on-demand", idleMilliseconds: DEFAULT_IDLE_MILLISECONDS },
    });
    const start = fixture.machine.clock.now();
    const dueAt = start + DEFAULT_IDLE_MILLISECONDS * 3;
    await fixture.machine.alarm.alarm(ids.space).setAlarm(dueAt);
    const isAwakeInitially = fixture.machine.pool.get(ids.space) !== undefined;

    // jump past the idle window without touching the space: the idle sweep evicts it
    await fixture.simulation.jump(start + DEFAULT_IDLE_MILLISECONDS * 2);
    await fixture.simulation.idle();
    const isEvictedWhenIdle = fixture.machine.pool.get(ids.space) === undefined;

    // jump past the alarm's due time without a caller: MachineAlarm wakes the space again
    await fixture.simulation.jump(dueAt + 1_000);
    await fixture.simulation.idle();
    const isAwakeAfterAlarm = fixture.machine.pool.get(ids.space) !== undefined;

    expect({ isAwakeInitially, isEvictedWhenIdle, isAwakeAfterAlarm }).toEqual({
        isAwakeInitially: true,
        isEvictedWhenIdle: true,
        isAwakeAfterAlarm: true,
    });
});

test("stop with a hanging sandbox check", async () => {
    // open a public-only machine whose runtime sandbox check never resolves
    const fixture = await TestSpace.empty();
    await fixture.stop();

    // restart with a hanging check so readiness reports starting before the timeout
    await fixture.start({
        isPublicOnly: true,
        runtime: (context) => {
            const inner = new TestRuntime(context);

            return Object.assign(inner, {
                probe: () => new Promise<void>(() => {}),
            });
        },
    });
    await fixture.simulation.idle();
    const beforeTimeout = await fixture.machine.probe(new Request("http://127.0.0.1/readyz"));
    const beforeBody = beforeTimeout === undefined ? undefined : await beforeTimeout.text();

    // advance past the check timeout and verify readiness reports down and stop finishes
    await fixture.simulation.sleep(16_000);
    await fixture.simulation.idle();
    const afterTimeout = await fixture.machine.probe(new Request("http://127.0.0.1/readyz"));
    const afterBody = afterTimeout === undefined ? undefined : await afterTimeout.text();

    await fixture.stop();
    const captured = fixture.telemetry.take().map(({ message }) => message);

    expect({
        beforeStatus: beforeTimeout?.status,
        beforeBody,
        afterStatus: afterTimeout?.status,
        afterBody,
        captured,
    }).toEqual({
        beforeStatus: 503,
        beforeBody: "starting: it checks the sandbox\n",
        afterStatus: 503,
        afterBody: "down: sandbox check timed out\n",
        captured: ["sandbox check timed out"],
    });
});

test("keep machine readiness up when one app instance fails", async () => {
    // open a serving space and record one failed app instance
    const fixture = await TestSpace.open();
    const [revision] = await fixture.database.select().from(installationRevision.table).limit(1);
    const existing = present(revision, "an installation revision");
    const [installedRow] = await fixture.database
        .select()
        .from(installation.table)
        .where(eq(installation.table.id, existing.installationId))
        .limit(1);
    const installed = present(installedRow, "an installation");
    const now = fixture.machine.clock.now();
    const record = { scope: ids.space, createdAt: now, updatedAt: now };
    const deploymentId = schema
        .identifier("deployment")
        .parse("deployment-01996ab0-0000-7000-8000-0000000000e4");
    await fixture.database.transaction(async (transaction) => {
        await transaction.insert(deployment.table).values({
            ...record,
            id: deploymentId,
            installationId: existing.installationId,
            packageId: installed.packageId,
            installationRevisionId: existing.id,
            output: "server",
            workload: "main",
            runtime: "bun",
            release: "2026.9.0",
            description: workload,
            activatedAt: now,
        });
        await transaction.insert(instance.table).values({
            ...record,
            id: NOTES_INSTANCE,
            deploymentId,
            machineScope: "universe",
            machineId: fixture.machine.id,
            status: "failed",
            message: "app crashed",
            observedAt: now,
            startedAt: now,
            stoppedAt: now,
        });
    });

    // verify machine readiness stays up even with a failed app instance
    const machineProbe = await fixture.machine.probe(new Request("http://127.0.0.1/readyz"));

    expect({
        status: machineProbe?.status,
        body: machineProbe === undefined ? undefined : await machineProbe.text(),
    }).toEqual({
        status: 200,
        body: "ok\n",
    });
});

test("park a socket across idle sleep and release on alarm wake", async () => {
    // open an on-demand space with an active WebSocket connection and a future alarm
    const fixture = await TestSpace.open({
        activation: { kind: "on-demand", idleMilliseconds: DEFAULT_IDLE_MILLISECONDS },
    });
    const connection = fixture.as(fixture.owner.subject).connect(installationPackage);
    await connection.store.describe({});
    const socketsBeforeSleep = (await fixture.machine.sockets.instance(ids.space).list()).length;
    const start = fixture.machine.clock.now();
    const dueAt = start + DEFAULT_IDLE_MILLISECONDS * 3;
    await fixture.machine.alarm.alarm(ids.space).setAlarm(dueAt);

    // jump past the idle window: the space sleeps while keeping the socket parked
    await fixture.simulation.jump(start + DEFAULT_IDLE_MILLISECONDS * 2);
    await fixture.simulation.idle();
    const isAsleep = fixture.machine.pool.get(ids.space) === undefined;
    const socketsWhileAsleep = (await fixture.machine.sockets.instance(ids.space).list()).length;

    // jump past the alarm: the space wakes, releases the parked socket, and serves calls again
    await fixture.simulation.jump(dueAt + 1_000);
    await fixture.simulation.idle();
    const isAwakeAfterAlarm = fixture.machine.pool.get(ids.space) !== undefined;
    const described = await connection.store.describe({});

    // jump past a second idle window: the space parks again
    const secondStart = fixture.machine.clock.now();
    await fixture.simulation.jump(secondStart + DEFAULT_IDLE_MILLISECONDS * 2);
    await fixture.simulation.idle();
    const isAsleepAgain = fixture.machine.pool.get(ids.space) === undefined;
    const socketsWhileAsleepAgain = (await fixture.machine.sockets.instance(ids.space).list())
        .length;

    // send a call on the parked socket: it reconnects, wakes the space, and succeeds with no error
    const afterParkedCall = await connection.store.describe({});
    const isAwakeAfterParkedCall = fixture.machine.pool.get(ids.space) !== undefined;

    expect({
        socketsBeforeSleep,
        isAsleep,
        socketsWhileAsleep,
        isAwakeAfterAlarm,
        describedKind: described.kind,
        isAsleepAgain,
        socketsWhileAsleepAgain,
        afterParkedCallKind: afterParkedCall.kind,
        isAwakeAfterParkedCall,
    }).toEqual({
        socketsBeforeSleep: 1,
        isAsleep: true,
        socketsWhileAsleep: 1,
        isAwakeAfterAlarm: true,
        describedKind: "changed",
        isAsleepAgain: true,
        socketsWhileAsleepAgain: 1,
        afterParkedCallKind: "changed",
        isAwakeAfterParkedCall: true,
    });
});

test("retry concurrent calls and a mutation on a parked socket", async () => {
    // open an on-demand space with an active WebSocket connection
    const fixture = await TestSpace.open({
        activation: { kind: "on-demand", idleMilliseconds: DEFAULT_IDLE_MILLISECONDS },
    });
    const connection = fixture.as(fixture.owner.subject).connect(objectPackage);
    await connection.store.describe({});

    // sleep and send two calls at once on the parked socket: both succeed with no error
    const start = fixture.machine.clock.now();
    await fixture.simulation.jump(start + DEFAULT_IDLE_MILLISECONDS * 2);
    await fixture.simulation.idle();
    const isAsleepBeforeConcurrent = fixture.machine.pool.get(ids.space) === undefined;
    const [concurrentFirst, concurrentSecond] = await Promise.all([
        connection.store.describe({}),
        connection.store.describe({}),
    ]);

    // sleep again and push a mutation on the parked socket: it wakes and commits once
    const secondStart = fixture.machine.clock.now();
    await fixture.simulation.jump(secondStart + DEFAULT_IDLE_MILLISECONDS * 2);
    await fixture.simulation.idle();
    await fixture.simulation.jump(fixture.machine.clock.now() + DEFAULT_IDLE_MILLISECONDS);
    await fixture.simulation.idle();
    const isAsleepBeforePush = fixture.machine.pool.get(ids.space) === undefined;
    const pushed = await connection.store.push({
        scope: ids.space,
        isQueued: false,
        mutations: [
            {
                id: RequestId.create(fixture.machine.environment),
                calls: [
                    {
                        type: tag.typeReference,
                        method: "create",
                        release: tag.package.version,
                        edition: 1,
                        input: { scope: ids.space, name: "parked-tag" },
                    },
                ],
            },
        ],
    });
    const reopened = await fixture.machine.space(ids.space);
    const createdTags = await reopened.database
        .select({ name: tag.table.name })
        .from(tag.table)
        .where(eq(tag.table.name, "parked-tag"));

    expect({
        isAsleepBeforeConcurrent,
        concurrentKinds: [concurrentFirst.kind, concurrentSecond.kind],
        isAsleepBeforePush,
        pushedHasValue: pushed.outcomes[0] !== undefined && "value" in pushed.outcomes[0].outcome,
        createdTagCount: createdTags.length,
    }).toEqual({
        isAsleepBeforeConcurrent: true,
        concurrentKinds: ["changed", "changed"],
        isAsleepBeforePush: true,
        pushedHasValue: true,
        createdTagCount: 1,
    });
});

test("release a parked socket when placement moves while asleep", async () => {
    // open an on-demand space with an active WebSocket
    const fixture = await TestSpace.open({
        activation: { kind: "on-demand", idleMilliseconds: DEFAULT_IDLE_MILLISECONDS },
    });
    const connection = fixture.as(fixture.owner.subject).connect(installationPackage);
    await connection.store.describe({});

    // jump past idle window: space sleeps and keeps the socket parked
    const start = fixture.machine.clock.now();
    await fixture.simulation.jump(start + DEFAULT_IDLE_MILLISECONDS * 2);
    await fixture.simulation.idle();
    const isAsleepBeforeMove = fixture.machine.pool.get(ids.space) === undefined;
    const socketsBeforeMove = (await fixture.machine.sockets.instance(ids.space).list()).length;

    // update placement in the machine database while asleep: parked socket closes at once
    const otherMachine = Identifier.create("machine", fixture.machine.environment);
    await fixture.machine.database.transaction(async (transaction) => {
        await transaction
            .update(accountObject.placement.table)
            .set({ targetId: otherMachine })
            .where(eq(accountObject.placement.table.spaceId, ids.space));
    });
    await fixture.simulation.idle();
    const isAsleepAfterMove = fixture.machine.pool.get(ids.space) === undefined;
    const socketsAfterMove = (await fixture.machine.sockets.instance(ids.space).list()).length;

    expect({
        isAsleepBeforeMove,
        socketsBeforeMove,
        isAsleepAfterMove,
        socketsAfterMove,
    }).toEqual({
        isAsleepBeforeMove: true,
        socketsBeforeMove: 1,
        isAsleepAfterMove: true,
        socketsAfterMove: 0,
    });
});

test("release a parked socket when a grant expires while asleep", async () => {
    // open an on-demand space with a time-bounded grant and an active WebSocket
    const fixture = await TestSpace.open({
        activation: { kind: "on-demand", idleMilliseconds: DEFAULT_IDLE_MILLISECONDS },
    });
    const start = fixture.machine.clock.now();
    const expiresAt = start + DEFAULT_IDLE_MILLISECONDS * 4;
    await fixture.database.transaction(async (transaction) => {
        await transaction.insert(accessGrant).values(
            Table.completeRow(
                accessGrant,
                Table.values(accessGrant, {
                    id: Identifier.create("grant", fixture.machine.environment),
                    scope: ids.space,
                    delegator: principal.user.reference("universe", fixture.owner.id),
                    delegate: principal.space.reference("universe", ids.space),
                    permissions: [{ scope: ids.space, action: "read" }],
                    expiresAt,
                    createdAt: start,
                }),
            ),
        );
    });
    const connection = fixture.as(fixture.owner.subject).connect(installationPackage);
    await connection.store.describe({});

    // jump past idle window: space sleeps and keeps the socket parked
    await fixture.simulation.jump(start + DEFAULT_IDLE_MILLISECONDS * 2);
    await fixture.simulation.idle();
    const isAsleepBeforeExpiry = fixture.machine.pool.get(ids.space) === undefined;
    const socketsBeforeExpiry = (await fixture.machine.sockets.instance(ids.space).list()).length;

    // jump past the grant's expiry: Machine.park releases the parked socket on time
    await fixture.simulation.jump(expiresAt + 1_000);
    await fixture.simulation.idle();
    const socketsAfterExpiry = (await fixture.machine.sockets.instance(ids.space).list()).length;

    expect({
        isAsleepBeforeExpiry,
        socketsBeforeExpiry,
        socketsAfterExpiry,
    }).toEqual({
        isAsleepBeforeExpiry: true,
        socketsBeforeExpiry: 1,
        socketsAfterExpiry: 0,
    });
});

test("keep a space open while a socket mutation is in flight", async () => {
    // open an on-demand space with maxActive 0 so evictOverflow tries to evict it immediately
    const fixture = await TestSpace.open({
        activation: {
            kind: "on-demand",
            idleMilliseconds: DEFAULT_IDLE_MILLISECONDS,
            maxActive: 0,
        },
    });
    const connection = fixture.as(fixture.owner.subject).connect(objectPackage);
    await connection.store.describe({});

    // hold Space.receive in flight via space.start while evictOverflow runs
    const space = await fixture.machine.space(ids.space);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const originalStart = space.start.bind(space);
    let isHolding = true;
    vi.spyOn(space, "start").mockImplementation(async () => {
        if (isHolding) {
            isHolding = false;
            entered.resolve();
            await release.promise;
        }

        return await originalStart();
    });
    let evictedDuringCall = -1;
    let isIdleDuringCall = true;

    // start the socket mutation and attempt maxActive eviction while it is in flight
    const pushing = connection.store.push({
        scope: ids.space,
        isQueued: false,
        mutations: [
            {
                id: RequestId.create(fixture.machine.environment),
                calls: [
                    {
                        type: tag.typeReference,
                        method: "create",
                        release: tag.package.version,
                        edition: 1,
                        input: { scope: ids.space, name: "in-flight-tag" },
                    },
                ],
            },
        ],
    });
    await entered.promise;
    isIdleDuringCall = await space.isIdle();
    evictedDuringCall = await fixture.machine.pool.evictOverflow();
    release.resolve();
    const pushed = await pushing;
    const createdTags = await space.database
        .select({ name: tag.table.name })
        .from(tag.table)
        .where(eq(tag.table.name, "in-flight-tag"));

    expect({
        isIdleDuringCall,
        evictedDuringCall,
        pushedHasValue: pushed.outcomes[0] !== undefined && "value" in pushed.outcomes[0].outcome,
        createdTagCount: createdTags.length,
    }).toEqual({
        isIdleDuringCall: false,
        evictedDuringCall: 0,
        pushedHasValue: true,
        createdTagCount: 1,
    });
});
