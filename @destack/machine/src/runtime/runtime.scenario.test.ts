import { installation } from "@destack/installation/object";
import { log, LogData } from "@destack/observability/object";
import { eq } from "@destack/db";
import { Identifier, present } from "@destack/schema";
import * as stackObject from "@destack/installation/object";
import { expect, test } from "@destack/test";
import boardPackage from "../../tests/fixture/board/src/package.ts";
import {
    TestComputer,
    type TestComputerOptions,
    TestDistribution,
} from "../computer/test/index.ts";
import { HOME, TestWorld } from "../test/world.ts";
import * as scenarios from "../scenario/home.ts";

/** Wait until a computer's space store serves an installed package's objects. */
async function storing(
    computer: TestComputer,
    space: Identifier<"space">,
    packageId: string,
): Promise<void> {
    const { database, instance } = await computer.machine.space(space);
    await computer.waitUntil(database, async () =>
        instance.packages.some((handle) => handle.id === packageId),
    );
}

/** Serve a board's space of a shared account on a computer in the home's world. */
async function openBoard(
    home: TestComputer,
    account: Identifier<"account">,
    options: TestComputerOptions = {},
) {
    // serve the board's space of the shared account on a computer enrolled in it
    const { world } = home;
    const served = await TestComputer.serve(world, account, "board", options);

    // read the space's database, where observability keeps the telemetry, installed with Home
    const { computer, login, space } = served;
    const database = (await computer.machine.space(space)).database;

    // publish the board as the platform's operator, and install it
    const build = await TestDistribution.fixture("board");
    await home.publish(TestDistribution.imageOf("board"));
    await computer.install(login.id, space, build, "board");
    await storing(computer, space, boardPackage.id);

    // wait until the board's sandboxed instance serves
    const board = await database
        .snapshot()
        .read(installation.table)
        .findFirst({ where: { scope: space, packageId: boardPackage.id } });
    const boardId = present(board, "the board's installation").id;
    await computer.waitUntil(
        database,
        async () => (await stackObject.Instance.endpoints(database, boardId)).length > 0,
    );

    return served;
}

test("stamp instance telemetry", async () => {
    // run the board sandboxed
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const { publisher } = world;
    const source = await openBoard(home, publisher);
    const { computer, space } = source;
    const sourced = (await computer.machine.space(space)).database;
    const [boards] = await sourced
        .snapshot()
        .read(installation.table)
        .findMany({ where: { scope: space, packageId: boardPackage.id } });
    const boardId = present(boards, "the board's installation").id;
    const [running] = await stackObject.Instance.endpoints(sourced, boardId);
    const [built] = await sourced
        .select({ image: stackObject.build.table.image })
        .from(stackObject.installation.table)
        .innerJoin(
            stackObject.installationRevision.table,
            eq(stackObject.installationRevision.table.id, stackObject.installation.table.desiredId),
        )
        .innerJoin(
            stackObject.build.table,
            eq(stackObject.build.table.id, stackObject.installationRevision.table.buildId),
        )
        .where(eq(stackObject.installation.table.id, boardId));
    const instance = present(running, "the board's instance").instanceId;
    const image = present(built?.image, "the board's build image");
    const { root } = await computer.machine.builds.image(image);

    // start the board with its first request
    const { runtimes } = computer.machine;
    const runtime = present(
        runtimes.find((each) => each.isRunning(instance)),
        "the board's runtime",
    );
    await runtime.fetch(instance, "/", new Request("https://board.test/"), undefined);

    // read the started records the board's runner exported to its machine
    const { events } = (await computer.machine.space(space)).volume;
    const started = async () =>
        (
            await events.query(
                log.eventKind(),
                { scopes: [space], where: { installation: { id: boardId } } },
                { limit: 10 },
            )
        ).events
            .filter((entry) => entry.keys.name === "destack.workload.started")
            .map((entry) => [
                entry.keys.installationId,
                LogData.parse(entry.data).instance,
                entry.keys.build,
            ]);

    // record it under the board's installation, its running instance and its image's root build
    await computer.waitUntil(sourced, async () => (await started()).length > 0);
    expect([await started(), computer.captured()]).toEqual([[[boardId, instance, root]], []]);
});
