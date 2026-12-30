import { TEST_UNIVERSE, UNIVERSE_NODE } from "@destack/universe/test";
import { eq } from "@destack/db";
import * as accountObject from "@destack/account/object";
import { PackageMount, SpaceMount } from "@destack/object";
import { MachineOrigin } from "@destack/account/address";
import accountPackage from "@destack/account/package";
import { ObjectCollection } from "@destack/object/client";
import { present, schema } from "@destack/schema";
import { expect, test, vi } from "@destack/test";
import { TestComputer } from "../computer/test/index.ts";
import { DOCUMENT } from "../gateway/test/origin.ts";
import { ids, TestSpace } from "../test/index.ts";
import { HOME, TestWorld } from "../test/world.ts";
import * as scenarios from "../scenario/home.ts";
import { OWNER_EMAIL } from "@destack/machine/computer/test";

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

test("show a page load the space's start, and let a call wait for it", async () => {
    // serve a space, then have it start again until let through
    const world = await TestWorld.open();
    const { computer, space } = await TestComputer.serve(world, world.owner.account, "work");
    await computer.ready(space);
    const { machine } = computer;
    const started = await machine.space(space);
    const starting = Promise.withResolvers<typeof started>();
    vi.spyOn(machine, "open")
        .mockReturnValueOnce(starting.promise)
        .mockReturnValueOnce(starting.promise);

    // load a page of it and call it meanwhile
    const url = `${computer.endpoint}${SpaceMount.path(space)}/livez`;
    const calling = machine.serve(new Request(url));
    const page = await world.simulation.wait(
        machine.serve(new Request(url, { headers: DOCUMENT })),
    );
    const title = /<title>(.*?)<\/title>/u.exec(await page.text())?.[1];

    // refuse the page after a second, and answer the call once the space started
    starting.resolve(started);
    const called = await world.simulation.wait(calling);
    expect({
        page: [page.status, page.headers.get("retry-after"), title],
        called: called.status,
    }).toEqual({ page: [503, "1", "Starting"], called: 200 });
});

test("follow a space another object of the machine serves without waiting for its start", async () => {
    // serve a space, then evict it
    const world = await TestWorld.open();
    const { computer, space } = await TestComputer.serve(world, world.owner.account, "work");
    const { machine } = computer;
    await computer.ready(space);
    await world.simulation.idle();
    await machine.partitions.evict(space);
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
    const isAwakeAfterRestart = fixture.machine.partitions.get(ids.space) !== undefined;

    // drain the machine, schedule another alarm due while drained, then resume without calling the space
    await fixture.machine.drain();
    const afterDrain = fixture.machine.clock.now() + 5_000;
    await fixture.machine.alarm.alarm(ids.space).setAlarm(afterDrain);
    await fixture.simulation.jump(afterDrain + 1_000);
    const isAsleepWhileDrained = fixture.machine.partitions.get(ids.space) === undefined;

    await fixture.machine.resume();
    await fixture.simulation.idle();
    const isAwakeAfterResume = fixture.machine.partitions.get(ids.space) !== undefined;

    expect({ isAwakeAfterRestart, isAsleepWhileDrained, isAwakeAfterResume }).toEqual({
        isAwakeAfterRestart: true,
        isAsleepWhileDrained: true,
        isAwakeAfterResume: true,
    });
});

test("wake an evicted space when its alarm comes due", async () => {
    // open a real on-demand machine and schedule an alarm
    const fixture = await TestSpace.open();
    const dueAt = fixture.machine.clock.now() + 60_000;
    await fixture.machine.alarm.alarm(ids.space).setAlarm(dueAt);
    const isAwakeInitially = fixture.machine.partitions.get(ids.space) !== undefined;

    // evict the space
    await fixture.simulation.wait(fixture.machine.partitions.evict(ids.space));
    const isEvicted = fixture.machine.partitions.get(ids.space) === undefined;

    // jump past the alarm's due time without a caller: MachineAlarm wakes the space again
    await fixture.simulation.jump(dueAt + 1_000);
    await fixture.simulation.idle();
    const isAwakeAfterAlarm = fixture.machine.partitions.get(ids.space) !== undefined;

    expect({ isAwakeInitially, isEvicted, isAwakeAfterAlarm }).toEqual({
        isAwakeInitially: true,
        isEvicted: true,
        isAwakeAfterAlarm: true,
    });
});

/** Open a computer with several spaces, counting its reports of a lost universe. */
async function openReporting() {
    // open two team spaces beside the owner's own
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const { simulation } = world;
    const login = await home.signIn(OWNER_EMAIL);
    const spaces = [
        world.owner.home,
        await home.space(login.id, world.owner.account, "first"),
        await home.space(login.id, world.owner.account, "second"),
    ];

    // call every space each half minute for some minutes, then count the machine's reports
    const pass = async (minutes: number) => {
        for (let call = 0; call < minutes * 2; call += 1) {
            await simulation.wait(Promise.all(spaces.map((space) => home.machine.space(space))));
            await simulation.sleep(30_000);
        }
        world.telemetry.take();

        return simulation.telemetry.logs.filter(
            ({ eventName, instrumentationScope, attributes }) =>
                eventName === "exception" &&
                instrumentationScope.name === "@destack/machine" &&
                attributes["destack.error.reason"] === "CONNECTION_UNAVAILABLE",
        ).length;
    };

    return { home, network: simulation.network, pass };
}

test("report a lost universe once for all spaces", async () => {
    // lose the universe for two minutes, twice
    const { network, pass } = await openReporting();
    network.isolate(UNIVERSE_NODE);
    const first = await pass(2);
    network.rejoin(UNIVERSE_NODE);
    const between = await pass(1);
    network.isolate(UNIVERSE_NODE);

    // expect one report of each outage
    expect([first, between, await pass(2)]).toEqual([1, 1, 2]);
});

test("report a lost universe after the network returns", async () => {
    // lose the network, and the universe with it
    const { home, network, pass } = await openReporting();
    network.isolate(home.node);
    network.isolate(UNIVERSE_NODE);
    const offline = await pass(2);

    // bring back the network alone
    network.rejoin(home.node);

    // expect a report only then
    expect([offline, await pass(2)]).toEqual([0, 1]);
});
