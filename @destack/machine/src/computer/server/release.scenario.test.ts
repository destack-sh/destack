import { UNIVERSE_NODE } from "@destack/universe/test";
import { LASTING_FAILURE_MILLISECONDS } from "@destack/environment";
import { RequestId } from "@destack/sync";
import { AccessContext, Caller } from "@destack/access";
import * as accountObject from "@destack/account/object";
import { present, schema } from "@destack/schema";
import { tag } from "@destack/object";
import { RUNTIMES } from "@destack/package/runtime";
import { expect, refusal, test } from "@destack/test";
import { OWNER_EMAIL, TestComputer, TestDistribution } from "../test/index.ts";
import boardPackage from "../../../tests/fixture/board/src/package.ts";
import { testHost } from "@destack/test/host";
import { join } from "node:path";
import { Install, Release, Profile } from "@destack/update";
import { distribution } from "@destack/update/object";
import updatePackage from "@destack/update/package";
import { ReleaseRepository } from "@destack/update/publish";
import { createRootKey, TestUpdate } from "@destack/update/test";
import { installation, installationRevision } from "@destack/installation/object";
import { HOME, TestWorld } from "../../test/world.ts";
import * as scenarios from "../../scenario/home.ts";

/** The fixture stack package, used as a registered checkout. */
/** The node of the repository origin that finds nothing. */
const REFUSING_NODE = "refusing";

/** The loopback host of the refusing origin, which updates call without HTTPS. */
const REFUSING_HOST = "127.0.0.1";

/** How long a restarted computer may take to move an installation to its release. */
const MOVE_MILLISECONDS = 30_000;

/** The node of the tests' homes, over the host's files. */
const FILES_NODE = "files";

test("stage a distribution release", async () => {
    // follow a repository publishing 2026.9.1 while 2026.9.0 runs
    const compiled = await TestUpdate.compile();
    const keys = await Promise.all(
        Array.from({ length: 3 }, () => createRootKey(testHost().crypto)),
    );
    const world = await TestWorld.open();
    await using repository = await TestUpdate.open(compiled, keys, "2026.9.1", world.simulation);
    const { files } = world.simulation.environment(FILES_NODE);
    const home = await files.makeTemporaryDirectory("destack-distribution-");
    const activations: string[] = [];
    const installed = new Install({
        home,
        repository: repository.options.repository,
        root: ReleaseRepository.encode(repository.root).toString(),
        running: new Release("2026.9.0", repository.target),
        executable: join(home, "bin", "destack"),
        applications: join(home, "Applications"),
        profile: new Profile("release"),
        environment: repository.environment,
    });
    try {
        // let the controller record the distribution and stage the release
        const opened = await TestComputer.open({
            world,
            distribution: {
                distribution: installed,
                activate: () => activations.push("activate"),
            },
        });
        const { device } = opened;
        const { objects } = opened.computer;
        const isStaged = async () =>
            opened.captured().length > 0 ||
            (await objects.database.select().from(distribution.table)).some(
                (recorded) => recorded.status === "staged",
            );
        await opened.waitUntil(objects.database, isStaged);
        const client = opened.connect(updatePackage);
        const [row] = await client.distribution.findMany({ scope: device.id });

        // activate it as the owner
        const activated = await client.distribution.activate({
            deviceId: device.id,
            id: row?.id ?? "",
        });

        // expect the staged release recorded and its activation handed over once
        expect({
            reports: opened.captured(),
            staged: [row?.installed, row?.staged, row?.status],
            activated: [activated.staged, activated.status],
            activations,
        }).toEqual({
            reports: [],
            staged: ["2026.9.0", "2026.9.1", "staged"],
            activated: ["2026.9.1", "activating"],
            activations: ["activate"],
        });
    } finally {
        await files.remove(home, { recursive: true, force: true });
        await files.remove(compiled, { recursive: true, force: true });
    }
});

test("report a refused repository", async () => {
    // follow a repository whose origin finds nothing, in the computer's world
    const world = await TestWorld.open();
    const { files } = world.simulation.environment(FILES_NODE);
    const home = await files.makeTemporaryDirectory("destack-distribution-");
    const keys = await Promise.all(
        Array.from({ length: 3 }, () => createRootKey(testHost().crypto)),
    );
    await using fixture = await TestUpdate.create(home, keys, world.simulation);
    const refusing = fixture.simulation.network.server(REFUSING_NODE).http({
        hostname: REFUSING_HOST,
        fetch: () => new Response(null, { status: 404 }),
    });
    try {
        const installed = new Install({
            home,
            repository: new URL("stable/", refusing.url),
            root: fixture.options.root,
            running: new Release("2026.9.0", "x86_64-unknown-linux-gnu"),
            executable: join(home, "bin", "destack"),
            applications: join(home, "Applications"),
            profile: new Profile("release"),
            environment: fixture.environment,
        });

        // let the controller try to stage and read the failure it reports first
        const computer = await TestComputer.open({
            world,
            distribution: { distribution: installed, activate: () => {} },
        });
        const { device } = computer;
        const first = await computer.refused();
        const [recorded] = await device.database.select().from(distribution.table);
        const key = JSON.stringify({ id: recorded?.id });

        // expect the refused download captured once, with the controller and its distribution's key
        expect({
            captured: [
                first.attributes["tag.controller"],
                first.attributes["destack.key"],
                first.attributes["exception.message"],
            ],
            taken: world.telemetry.take().map((captured) => captured.message),
        }).toEqual({
            captured: [
                "destack.distribution.stage",
                key,
                "metadata not found: metadata request failed: HTTP 404",
            ],
            taken: ["metadata not found: metadata request failed: HTTP 404"],
        });
    } finally {
        await refusing.stop(true);
    }
});

test("follow the distribution on restart without a plan", async () => {
    // find an installation of the home that follows the distribution
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const spaceId = home.world.owner.home;
    await home.ready(spaceId);
    const read = async (computer: TestComputer) =>
        (await computer.machine.space(spaceId)).database
            .snapshot()
            .read(installation.table)
            .findMany({ where: { scope: spaceId, deletedAt: { isNull: true } } });
    const following = present(
        (await read(home)).find(
            (row) =>
                row.source.kind === "distribution" && row.name === accountObject.HOME_INSTALLATION,
        ),
        "an installation following the distribution",
    );

    // restart the computer on a distribution with a newer release of its package, without the current image
    const bundle = await home.world.distribution.with(following.packageId, "2099.1.0");
    const restarted = await home.restart({ bundle });
    await restarted.ready(spaceId);

    // wait until it serves the newer release
    const { database } = await restarted.machine.space(spaceId);
    const release = async () => {
        const row = present(
            await database
                .snapshot()
                .read(installation.table)
                .findFirst({ where: { id: following.id } }),
            "the installation after the restart",
        );
        const served =
            row.current === null
                ? undefined
                : await database
                      .snapshot()
                      .read(installationRevision.table)
                      .findFirst({ where: { id: row.current.id } });

        return served?.release;
    };
    await restarted.world.simulation.wait(
        database.log.waitUntil(
            async () => (await release()) === "2099.1.0",
            restarted.clock.timeout(MOVE_MILLISECONDS),
        ),
    );
    const held = (await read(restarted)).filter((row) => row.plan !== null);
    expect([await release(), held.map((row) => row.name)]).toEqual(["2099.1.0", []]);
});

test("serve a pinned release after a platform update drops its image, pulling it from the forge", async () => {
    // publish the board from a forge whose computer ships it, as a platform publish does
    const world = await TestWorld.open(scenarios.home);
    const image = TestDistribution.imageOf("board");
    const shipping = await world.distribution.shipping(image);
    const home = await (await world.computer(HOME)).restart({ bundle: shipping });
    await home.ready(world.owner.home);
    await home.publish(image);

    // install it on a computer shipping it too, pinned to its release
    const build = await TestDistribution.fixture("board");
    const served = await TestComputer.serve(world, world.publisher, "board", { bundle: shipping });
    const { computer, login, space } = served;
    await computer.install(login.id, space, build, "board");
    await computer.update(login.id, space, "board", build);

    // update both onto the world's distribution, which lacks the board's image
    await home.restart({ bundle: world.distribution });
    const updated = await computer.restart({ bundle: world.distribution });
    await updated.ready(space);

    // serve the board from the image the updated computer pulled from the forge
    const { builds } = updated.machine;
    const { instance } = await updated.machine.space(space);
    expect({
        isLayered: builds.layer.image(image) !== undefined,
        isLoadable: await builds.isLoadable({ kind: "image", digest: image }, RUNTIMES),
        isServed: instance.packages.some((each) => each.id === boardPackage.id),
    }).toEqual({ isLayered: false, isLoadable: true, isServed: true });
});

test("open a release in its forge's space while another space pulls it", async () => {
    // publish the board from the owner's home, beside a team space
    const world = await TestWorld.open(scenarios.home);
    const image = TestDistribution.imageOf("board");
    const shipping = await world.distribution.shipping(image);
    const home = await (await world.computer(HOME)).restart({ bundle: shipping });
    await home.ready(world.owner.home);
    await home.publish(image);
    const login = await home.signIn(OWNER_EMAIL);
    const teamId = await home.space(login.id, world.owner.account, "team");

    // update the computer onto the world's distribution, which lacks the board's image
    const updated = await home.restart({ bundle: world.distribution });
    await updated.ready(world.owner.home);
    await updated.ready(teamId);
    const team = await updated.machine.space(teamId);
    const forge = await updated.machine.space(world.owner.home);

    // pause the team space's pull as it reads the image
    const { network } = world.simulation;
    const paused = network.pause(updated.node, updated.node, (target) =>
        target.includes(`${image}/read`),
    );
    const pulling = team.root(boardPackage.id, image);
    await world.simulation.wait(paused.waiting);

    // open the image in the forge's space meanwhile, which waits for the pull it answers itself
    const opening = forge.root(boardPackage.id, image);
    const { builds } = updated.machine;
    const isEarly = await builds.isLoadable({ kind: "image", digest: image }, RUNTIMES);
    paused.resume();
    const [opened, pulled] = await world.simulation.wait(Promise.all([opening, pulling]));

    // expect no image before the read answers, then both spaces to open it
    expect(isEarly).toBe(false);
    expect([opened, pulled].map((reader) => reader.manifest.package.name)).toEqual([
        boardPackage.name,
        boardPackage.name,
    ]);
});

test("open a published package's latest release for a person's account", async () => {
    // publish the board from a computer shipping it, unknown to the universe's distribution
    const world = await TestWorld.open(scenarios.home);
    const image = TestDistribution.imageOf("board");
    const shipping = await world.distribution.shipping(image);
    const home = await (await world.computer(HOME)).restart({ bundle: shipping });
    await home.ready(world.owner.home);
    await home.publish(image);

    // open it for the account, whose scope installs no package
    const { store } = world.universe.universe;
    const open = present(store.release, "the universe's releases");
    const view = store.database.snapshot();
    const opened = await world.simulation.wait(open(view, world.owner.account, boardPackage.id));
    const { manifest } = await TestDistribution.fixture("board");
    expect(opened?.manifest.package).toEqual(manifest.package);
});

test("refuse mutations past a stale access replica lag", async () => {
    // open the owner's home store
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const { owner } = home.world;
    await home.ready(owner.home);
    const store = await (await home.machine.space(owner.home)).store();
    const { lag } = store.authorizer.schema;
    const { simulation } = world;
    const create = (name: string) =>
        store.mutate(AccessContext.of(Caller.of(owner.subject), store.clock.now()), {
            id: RequestId.create(store.environment),
            calls: [tag.call("create", { scope: owner.home, name })],
        });
    const waiting = () =>
        simulation.until(() =>
            simulation.telemetry
                .running()
                .some(({ span }) => span.name === "destack.access.replica.wait"),
        );

    // isolate the universe until the replicas go stale, then rejoin it during a waiting mutate
    simulation.network.isolate(UNIVERSE_NODE);
    await simulation.jump(simulation.clock.now() + lag);
    const waited = create("Waited");
    await waiting();
    simulation.network.rejoin(UNIVERSE_NODE);
    const [created] = await simulation.wait(waited);

    // isolate it again, and refuse a mutate after a lag
    simulation.network.isolate(UNIVERSE_NODE);
    await simulation.run(simulation.clock.now() + lag);
    const refused = refusal(create("Refused"));
    await waiting();
    await simulation.run(simulation.clock.now() + lag);
    const rejected = await simulation.wait(refused);

    // keep it isolated until the outage lasts
    await simulation.run(simulation.clock.now() + LASTING_FAILURE_MILLISECONDS);
    const captured = world.telemetry.take().map((each) => each.message);

    // expect the waited create to succeed, the second to fail past the lag, and the outage to be reported
    expect({
        created: schema.looseObject({ name: schema.string() }).parse(created).name,
        refused: rejected,
        captured,
    }).toEqual({
        created: "Waited",
        refused: [
            "SERVICE_UNAVAILABLE",
            "REPLICA_UNAVAILABLE",
            `access replica 'chain/${owner.home}' of '${owner.account}' is unavailable: its last page is older than ${lag} ms`,
        ],
        captured: [
            "connection is unavailable: the credential for 'wss://universe.test/package-01a0c80b-614c-76c1-90c6-f83bdcd72b32/store/connect' did not arrive: fetch failed: home cannot reach universe",
        ],
    });
});

test("stop a restart's apply pass waiting for a stale access replica", async () => {
    // find a home installation that follows the distribution
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const spaceId = home.world.owner.home;
    await home.ready(spaceId);
    const space = await home.machine.space(spaceId);
    const rows = await space.database
        .snapshot()
        .read(installation.table)
        .findMany({ where: { scope: spaceId, deletedAt: { isNull: true } } });
    const following = present(
        rows.find(
            (row) =>
                row.source.kind === "distribution" && row.name === accountObject.HOME_INSTALLATION,
        ),
        "an installation following the distribution",
    );
    const { lag } = (await space.store()).authorizer.schema;

    // restart on a newer release with the universe isolated and the replicas stale, then wake the space
    const bundle = await world.distribution.with(following.packageId, "2099.1.0");
    const { simulation } = world;
    simulation.network.isolate(UNIVERSE_NODE);
    await simulation.jump(simulation.clock.now() + lag);
    const restarted = await home.restart({ bundle });
    await simulation.wait(
        restarted.machine.health.waitUp(restarted.clock.timeout(MOVE_MILLISECONDS)),
    );
    await restarted.machine.space(spaceId);

    // close the computer while the follow waits for the replicas
    await simulation.until(() =>
        simulation.telemetry
            .running()
            .some(({ span }) => span.name === "destack.access.replica.wait"),
    );
    const before = simulation.clock.now();
    await simulation.wait(restarted.close());
    expect(simulation.clock.now() - before).toBeLessThan(lag);
});
