import { TEST_UNIVERSE } from "@destack/universe/test";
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

test("show a page load the space's start, and let a call wait for it", async () => {
    // serve a space, then have it start again until let through
    const world = await TestWorld.open();
    const { computer, space } = await TestComputer.serve(world, world.owner.account, "work");
    await computer.ready(space);
    const { machine } = computer;
    const started = await machine.space(space);
    const starting = Promise.withResolvers<typeof started>();
    vi.spyOn(machine, "space")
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

    // expect it asleep while the machine's process serves it, and ready once another does, as on Workers
    const own = await world.simulation.wait(wait());
    vi.spyOn(machine.storage, "isLocal").mockReturnValue(false);
    expect([own, await world.simulation.wait(wait())]).toEqual(["asleep", "ready"]);
});
