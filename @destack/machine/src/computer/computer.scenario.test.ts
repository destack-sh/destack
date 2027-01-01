import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MachineKey } from "@destack/account/client";
import { CLIENT_KEYS, SESSIONS } from "@destack/account/native";
import { endpoint } from "@destack/account/object";
import accountPackage from "@destack/account/package";
import { PrintTransport } from "@destack/email/print";
import { mailConnector } from "@destack/email/transport";
import type { Clock, Environment } from "@destack/environment";
import type { Simulation } from "@destack/environment/simulation";
import { MemoryKeychain } from "@destack/identity";
import { Identifier, nth, present, schema } from "@destack/schema";
import { expect, inject, onTestFinished, refusal, test, vi } from "@destack/test";
import { testHost, testTls } from "@destack/test/host";
import {
    DISTRIBUTION_LAYER,
    DISTRIBUTION_MANIFEST,
    DistributionPlatform,
    OriginPath,
    type PackageId,
} from "@destack/package";
import { TelemetryScope } from "@destack/telemetry";
import { OtlpExporter, OtlpLogsRequest, OtlpTracesRequest } from "@destack/telemetry/otlp";
import { TEST_UNIVERSE } from "@destack/universe/test";
import machinePackage from "../package.ts";
import { Computer, ROOT_KEYS } from "./computer.ts";
import { MACHINE_KEYS } from "./device/device.ts";
import { ENDPOINT_FILE, LoopbackEndpoint } from "./process/index.ts";
import { OWNER_EMAIL, TestComputer, TestDistribution } from "./test/index.ts";
import { installation } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { ObjectCollection } from "@destack/object/client";
import { Refusal } from "../test/refusal.ts";
import { PackageMount, SpaceMount } from "@destack/object";
import { LOOPBACK_DOMAIN, UniverseOrigin } from "@destack/account/address";
import { journalHome } from "../scenario/index.ts";
import { HOME, TestWorld } from "../test/world.ts";
import * as scenarios from "../scenario/home.ts";
import { Recording } from "@destack/test/scenario";
import boardPackage from "../../tests/fixture/board/src/package.ts";

/** The fixture stack package, used as a registered checkout. */
const startFixture = fileURLToPath(new URL("../../tests/fixture/start/", import.meta.url));

/** Another machine's entry in the system's keychains, which erasing leaves. */
const OTHER_MACHINE = "machine-01a10f00-0000-7000-8000-000000000003";

/** Another person's entry in the system's keychains, which erasing leaves. */
const OTHER_PERSON = "user-01a10f00-0000-7000-8000-000000000002@https://universe.test";

/** Another client's entry in the system's keychains, which erasing leaves. */
const OTHER_CLIENT = "client-01a10f00-0000-7000-8000-000000000005";

/** How long each span runs, in milliseconds. */
const DURATIONS: ReadonlyMap<string, number> = new Map([
    ["destack.test.short", 1],
    ["destack.test.slow", 2000],
]);

test("erase a stopped machine", async () => {
    // sign the owner in beside other machines', people's and clients' keychain entries
    const computer = await TestComputer.open();
    const { directory } = computer;
    await computer.signIn(OWNER_EMAIL);
    await computer.keychain(SESSIONS).save(OTHER_PERSON, "other");
    await computer.keychain(CLIENT_KEYS).save(OTHER_CLIENT, "other");
    for (const service of [MACHINE_KEYS, ROOT_KEYS]) {
        await computer.keychain(service).save(OTHER_MACHINE, "other");
    }

    // stop the computer and erase its state
    await computer.close();
    await Computer.erase(directory, (service) => computer.keychain(service), computer.environment);

    // leave only the other entries
    const remaining = [SESSIONS, CLIENT_KEYS, MACHINE_KEYS, ROOT_KEYS].map((service) => [
        service,
        [...computer.keychain(service).secrets.keys()],
    ]);
    expect({ remaining, isRetained: await computer.environment.files.exists(directory) }).toEqual({
        remaining: [
            [SESSIONS, [OTHER_PERSON]],
            [CLIENT_KEYS, [OTHER_CLIENT]],
            [MACHINE_KEYS, [OTHER_MACHINE]],
            [ROOT_KEYS, [OTHER_MACHINE]],
        ],
        isRetained: false,
    });
});

test("restart as the machine its database belongs to", async () => {
    // start a machine, then drop its device's files
    const first = await TestComputer.open();
    const { directory, environment, world } = first;
    const machineId = first.machine.id;
    await first.close();
    for (const name of ["device.db", "device.db-wal", "device.db-shm"]) {
        await environment.files.remove(join(directory, name), { force: true });
    }

    // start it again in the same directory
    const second = await TestComputer.open({ directory, world });

    // expect the machine the database belongs to
    expect(second.machine.id).toEqual(machineId);
});

test("sync each commit of a computer to the device", async () => {
    // start a computer, and list the databases in its directory
    const computer = await TestComputer.open();
    const { world, directory, environment } = computer;
    const entries = await environment.files.readDirectory(directory, { recursive: true });
    const files = new Set(entries.map(({ name }) => basename(name)));

    // read how each of them opened
    const { spans } = await Recording.read(world.simulation.telemetry);
    const opened = spans
        .filter(({ name }) => name === "destack.database.configure")
        .map(({ attributes }) => attributes)
        .filter((each) => files.has(String(each["db.namespace"])))
        .map((each) => [each["db.namespace"], each["destack.database.synchronous"]].join(" "));

    expect([...new Set(opened)].toSorted()).toEqual(["device.db full", "machine.db full"]);
});

test("refuse a device record of another machine", async () => {
    // start two machines, then copy the second's database beside the first's device
    const first = await TestComputer.open();
    const { directory, environment, world } = first;
    const machineId = first.machine.id;
    await first.close();
    const second = await TestComputer.open({ world });
    const otherId = second.machine.id;
    await second.close();
    for (const name of ["machine.db", "machine.db-wal", "machine.db-shm"]) {
        await environment.files.remove(join(directory, name), { force: true });
        if (await environment.files.exists(join(second.directory, name))) {
            await environment.files.copyFile(join(second.directory, name), join(directory, name));
        }
    }

    // expect the start in the first directory refused
    expect(await refusal(TestComputer.open({ directory, world }))).toEqual([
        "INTERNAL_SERVER_ERROR",
        "CONFIGURATION_BROKEN",
        `cannot start the machine: the device records '${machineId}', but its database belongs to '${otherId}'`,
    ]);
});

test("answer at loopback or relay", async () => {
    // enroll a computer without a relay, and one through the region's relay
    const world = await TestWorld.open();
    const relay = await TestComputer.relay(world);
    const [local, relayed] = [
        await TestComputer.open({ world }),
        await TestComputer.open({ world, relay: { kind: "url", url: relay.url } }),
    ];
    for (const computer of [local, relayed]) {
        await computer.enroll(await computer.signIn(OWNER_EMAIL), world.owner.account);
    }

    // wait until the relay publishes the relayed computer's tunnel, at the name it told the computer
    const universe = world.universe.storage.database;
    const published = async () =>
        await universe
            .snapshot()
            .read(endpoint.table)
            .findFirst({ where: { parent: { id: relayed.machine.id } } });
    await relayed.waitUntil(universe, async () => (await published())?.relay !== undefined);
    const tunnel = await published();
    expect([local.machine.origin, relayed.machine.origin, tunnel?.relay]).toEqual([
        local.endpoint,
        tunnel?.url,
        new URL(relay.url).origin,
    ]);
});

test("list checkouts across computers", async () => {
    // enroll a computer tunnelled through the region's relay, and register a checkout as its local owner
    const world = await TestWorld.open();
    const relay = await TestComputer.relay(world);
    const relayed = await TestComputer.open({ world, relay: { kind: "url", url: relay.url } });
    await relayed.enroll(await relayed.signIn(OWNER_EMAIL), world.owner.account);
    const registered = await relayed.connect(machinePackage).checkout.create({
        machineId: relayed.machine.id,
        directory: startFixture,
        source: { kind: "existing" },
    });

    // wait until the relay publishes the relayed computer's tunnel
    const universe = world.universe.storage.database;
    await relayed.waitUntil(universe, async () => {
        const published = await universe
            .snapshot()
            .read(endpoint.table)
            .findFirst({ where: { parent: { id: relayed.machine.id } } });

        return published?.relay !== undefined;
    });

    // list the checkouts at the relayed name as the owner signed in on another computer
    const other = await TestComputer.open({ world });
    const session = await other.device.session((await other.signIn(OWNER_EMAIL)).id);
    const client = session.client(machinePackage, {
        partition: relayed.machine.id,
        url: relayed.machine.origin,
    });
    const items = await client.checkout.findMany({ scope: relayed.machine.id });
    expect(items.map((item) => item.id)).toEqual([registered.id]);
});

/** The label a change after the restart sets on the home's start installation. */
const RESUMED = { resumed: "yes" };

test("deliver changes after a restart", async () => {
    // run the owner's home in the cloud, and their laptop through the relay, signed in
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const { login } = world;
    const relay = home.relay();
    const laptop = await TestComputer.open({ world, relay: { kind: "url", url: relay.url } });
    const signedIn = await laptop.signIn(OWNER_EMAIL);
    await laptop.enroll(signedIn, world.owner.account);

    // replicate the home's installations on the laptop as the owner
    const session = await laptop.device.session(signedIn.id);
    const space = `@${world.owner.handle}`;
    await using stack = new AsyncDisposableStack();
    const replica = await laptop.device.open(session, { space }, { installation }, stack);
    const watched = replica.installation.findMany({}).watch(new AbortController().signal);
    const first = await world.simulation.wait(watched.next());
    const before = present(startOf(first), "the home's start installation");

    // restart the home's computer, then label the start page as the owner once it serves the home again
    const restarted = await home.restart();
    await restarted.ready(world.owner.home);
    const ready = world.simulation.clock.now();
    const owner = await restarted.device.session(login);
    const objects = ObjectCollection.http(
        installationPackage,
        owner.endpoint(
            installationPackage.id,
            await restarted.device.host({ space: world.owner.home }),
        ),
        restarted.environment,
    );
    await objects.installation.update({
        scope: world.owner.home,
        id: before.id,
        labels: RESUMED,
    });

    // wait until the laptop's replica has the label
    let elapsed: number | undefined;
    while (elapsed === undefined) {
        const next = await world.simulation.wait(watched.next());
        const row = startOf(next);
        if (row !== undefined && JSON.stringify(row.labels) === JSON.stringify(RESUMED)) {
            elapsed = world.simulation.clock.now() - ready;
        }
    }

    expect(elapsed).toBeLessThanOrEqual(5000);

    // serve both starts without a failure
    expect(restarted.takeRefusals()).toEqual([]);
});

/** Find the start installation among a watch's rows, absent once the watch ends. */
function startOf<Row extends { readonly name: string }>(
    result: IteratorResult<readonly Row[], void>,
): Row | undefined {
    return result.done === true ? undefined : result.value.find((row) => row.name === "home");
}

test("report a missing machine key", async () => {
    // enroll a machine, then lose its key from the system's keychain and start it again
    const first = await TestComputer.open();
    const { world, directory } = first;
    await first.enroll(await first.signIn(OWNER_EMAIL), world.owner.account);
    await first.close();
    const keychains = Object.fromEntries(
        Object.entries(first.secrets()).filter(([service]) => service !== MACHINE_KEYS),
    );
    const opened = await TestComputer.open({ world, directory, keychains });

    // receive the failure its start met for want of the machine's key, captured as the machine reports it
    const [code, reason, message] = Refusal.of(await opened.refused());
    const missing = "key of this machine not found";
    await opened.close();
    expect({
        reported: [code, reason, message],
        captured: world.telemetry.take().map((captured) => captured.message),
    }).toEqual({
        reported: ["NOT_FOUND", "MACHINE_KEY_NOT_FOUND", missing],
        captured: [missing],
    });
});

test("deliver a slow span", async () => {
    // enroll a computer
    const start = vi.spyOn(Computer, "start");
    onTestFinished(() => start.mockRestore());
    const laptop = await TestComputer.open();
    const { world, computer, machine } = laptop;
    const { simulation } = world;
    const signedIn = await laptop.signIn(OWNER_EMAIL);
    await laptop.enroll(signedIn, world.owner.account);

    // read the names of the spans that its home receives from the test
    const received: string[] = [];
    const delivered = Promise.withResolvers<void>();
    const observe = vi.spyOn(machine, "observe").mockImplementation(async (request) => {
        if (new URL(request.url).pathname.endsWith("/traces")) {
            const { resourceSpans } = OtlpTracesRequest.parse(await request.json());
            const spans = resourceSpans.flatMap(({ scopeSpans }) =>
                scopeSpans.flatMap((scoped) => scoped.spans),
            );
            received.push(...spans.map(({ name }) => name).filter((name) => DURATIONS.has(name)));
            delivered.resolve();
        }

        return new Response(null, { status: 200 });
    });
    onTestFinished(() => observe.mockRestore());

    // launch it with telemetry of its own
    const { environment, ...options } = nth(nth(start.mock.calls, 0), 0);
    start.mockResolvedValue(computer);
    const cleanup = new AsyncDisposableStack();
    const composed = Promise.withResolvers<Environment["telemetry"]>();
    await Computer.launch(environment, cleanup, async ({ telemetry }) => {
        composed.resolve(telemetry);

        return options;
    });

    // run each span for its duration
    const scope = TelemetryScope.of(machinePackage, await composed.promise);
    for (const [name, duration] of DURATIONS) {
        await simulation.wait(scope.span(name, {}, () => simulation.clock.sleep(duration)));
    }

    // expect the slow one alone after the export's delay
    await simulation.wait(simulation.clock.sleep(OtlpExporter.DEFAULT_DELAY));
    await delivered.promise;
    await cleanup.disposeAsync();
    expect(received).toEqual(["destack.test.slow"]);
});

test("stop while the home does not answer", async () => {
    // enroll a computer, and store an export of its telemetry
    const laptop = await TestComputer.open();
    const { world, computer, machine } = laptop;
    const { simulation } = world;
    const signedIn = await laptop.signIn(OWNER_EMAIL);
    await laptop.enroll(signedIn, world.owner.account);
    const local = await laptop.device.local();
    await local.$export("logs", new TextEncoder().encode("first"));

    // answer nothing until the request ends
    const asked = Promise.withResolvers<void>();
    const observe = vi.spyOn(machine, "observe").mockImplementation((request) => {
        const { promise, reject } = Promise.withResolvers<Response>();
        request.signal.addEventListener("abort", () => reject(request.signal.reason), {
            once: true,
        });
        asked.resolve();

        return promise;
    });
    onTestFinished(() => observe.mockRestore());

    // stop during the delivery, timing the stop
    const stopping = new AbortController();
    const delivering = computer.deliver(stopping.signal);
    await simulation.wait(asked.promise);
    const before = simulation.clock.now();
    stopping.abort();
    await delivering;
    const elapsed = simulation.clock.now() - before;

    // take each export once the home answers
    const received: string[] = [];
    observe.mockImplementation(async (request) => {
        received.push(`${new URL(request.url).pathname} ${await request.text()}`);

        return new Response(null, { status: 200 });
    });
    const resuming = new AbortController();
    const resumed = computer.deliver(resuming.signal);
    await simulation.until(() => received.length === 1);
    resuming.abort();
    await resumed;

    // sign the owner out before the second export
    await local.$export("logs", new TextEncoder().encode("second"));
    await laptop.device.signOut(signedIn);
    const ending = new AbortController();
    const ended = computer.deliver(ending.signal);
    await simulation.wait(simulation.clock.sleep(1000));
    ending.abort();
    await ended;

    // expect the first export after the stop
    expect({ elapsed, received }).toEqual({
        elapsed: 0,
        received: [`${OriginPath.telemetry}/v1/logs first`],
    });
});

/** An npm listing: the package's name and each version's tarball address. */
const NpmListing = schema.looseObject({
    name: schema.string(),
    versions: schema.record(
        schema.string(),
        schema.looseObject({ dist: schema.looseObject({ tarball: schema.string() }) }),
    ),
});

test("serve a home's probes, schema and registries", async () => {
    // serve the owner's home with the journal published
    const world = await TestWorld.open(journalHome);
    const home = await world.computer(HOME);
    const spaceId = home.world.owner.home;
    await home.ready(spaceId);
    const space = await home.machine.space(spaceId);
    const { universe } = await home.machine.enrolled("asking the universe");
    const below = new URL(await home.machine.npm()).pathname;

    // probe the served home, answering both ok while every installation serves its revision
    const probe = async (path: string) => {
        const answered = await space.fetch(
            new Request(`${SpaceMount.url("http://127.0.0.1", spaceId)}${path}`),
        );

        return [answered.status, await answered.text()];
    };
    const probes = [await probe("/livez"), await probe("/readyz")];

    // probe the machine until every space it started serves, a second at a time for a minute
    const machineProbe = async (path: string) => {
        const answered = await home.machine.serve(new Request(`http://127.0.0.1${path}`));

        return [answered.status, await answered.text()];
    };
    let ready = await machineProbe("/readyz");
    for (let second = 0; second < 60 && ready[0] !== 200; second++) {
        await home.world.simulation.sleep(1000);
        ready = await machineProbe("/readyz");
    }
    const machineProbes = [await machineProbe("/livez"), ready];

    // leave a probe at the universe's origin to its routes
    const elsewhere = await home.browse(new Request(`${universe.origin}/readyz`));

    // ask for the destack.json schema at the universe's origin
    const schemaFile = await home.browse(new Request(`${universe.origin}/schemas/destack.json`));
    const declared = await home.environment.files.readTextFile(
        fileURLToPath(import.meta.resolve("@destack/package/schemas/destack.json")),
    );

    // ask for a published package at the universe, the machine's own host, and another universe
    const path = `${below}@example%2fjournal`;
    const atUniverse = await home.browse(new Request(`${universe.origin}${path}`));
    const atMachine = await home.browse(new Request(`https://eu.machine.test${path}`));
    const stale = path.replace(/universe-[^/]+/u, "universe-01996ab0-0000-7000-8000-0000000000ff");
    const atStale = await home.browse(new Request(`${universe.origin}${stale}`));
    const listed = NpmListing.parse(await atUniverse.json());
    const npm = UniverseOrigin.npm(universe.origin, await home.machine.universeId());

    // close the machine, then refuse to start the space again, as no stop would close it
    await home.close();
    const restarted = await refusal(home.machine.space(spaceId));

    expect({
        probes,
        machineProbes,
        elsewhere: elsewhere.status,
        schema: [
            schemaFile.status,
            schemaFile.headers.get("content-type"),
            await schemaFile.json(),
        ],
        atUniverse: [
            atUniverse.status,
            listed.name,
            Object.values(listed.versions).map((each) => each.dist.tarball),
        ],
        atMachine: atMachine.status,
        atStale: atStale.status,
        restarted,
    }).toEqual({
        probes: [
            [200, "ok\n"],
            [200, "ok\n"],
        ],
        machineProbes: [
            [200, "ok\n"],
            [200, "ok\n"],
        ],
        elsewhere: 404,
        schema: [200, "application/schema+json", JSON.parse(declared)],
        // answer the one at the universe from the publisher's forge, and the others as not found
        atUniverse: [
            200,
            "@example/journal",
            Object.keys(listed.versions).map(
                (version) => `${npm}/@example/journal/-/journal-${version}.tgz`,
            ),
        ],
        atMachine: 404,
        atStale: 404,
        restarted: [
            "SERVICE_UNAVAILABLE",
            "SERVER_UNAVAILABLE",
            `server '${home.machine.id}' is unavailable: stopped: it stopped serving`,
        ],
    });
});

test("unfollow every replica on a stop during the start", async () => {
    // restart the home computer and stop it at once
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const restarted = await home.restart();
    await restarted.close();

    // count each replica's follows and stops
    const counts = new Map<string, number>();
    let followed = 0;
    for (const record of world.telemetry.records()) {
        followed += record.event === "destack.replica.followed" ? 1 : 0;
        const step =
            record.event === "destack.replica.followed"
                ? 1
                : record.event === "destack.replica.unfollowed"
                  ? -1
                  : 0;
        if (step !== 0) {
            const { attributes } = record;
            const key = `${String(attributes["destack.replica.name"])} ${String(attributes["destack.replica.scope"])} ${String(attributes["db.namespace"])}`;
            counts.set(key, (counts.get(key) ?? 0) + step);
        }
    }

    // expect follows, and a stop for every follow
    expect({
        isFollowed: followed > 0,
        open: [...counts].filter(([, open]) => open !== 0),
    }).toEqual({ isFollowed: true, open: [] });
});

/** Report whether a URL or request targets IPv4 loopback. */
function isLoopbackUrl(input: string | Request): boolean {
    return new URL(typeof input === "string" ? input : input.url).hostname === "127.0.0.1";
}

/** Wait until a condition holds on a host's clock, moving the world's time along with it. */
async function waitFor(
    clock: Clock,
    simulation: Simulation,
    condition: () => Promise<boolean> | boolean,
    timeout = 30_000,
): Promise<void> {
    const deadline = clock.now() + timeout;
    while (clock.now() < deadline) {
        if (await condition()) {
            return;
        }
        await clock.sleep(50);
        await simulation.run(clock.now());
    }
    throw new Error("timed out waiting for condition");
}

test("call a handler beside TLS", async () => {
    // open a world, publish the board app with its sandboxed handler, and generate a real TLS certificate
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    await home.publish(TestDistribution.imageOf("board"));
    const host = testHost();
    const temporary = await host.files.makeTemporaryDirectory("destack-computer-tls-");
    onTestFinished(() => host.files.remove(temporary, { recursive: true, force: true }));
    const { cert, key, ca } = await testTls(host, temporary);

    // reserve two ephemeral loopback ports for the TLS listener and the plain HTTP listener
    const reserve = async () => {
        const listener = host.server.http({
            hostname: "127.0.0.1",
            port: 0,
            fetch: () => new Response(),
        });
        const port = Number(listener.url.port);
        await listener.stop(true);

        return port;
    };
    const [tlsPort, loopbackPort] = [await reserve(), await reserve()];

    // stage the distribution manifest for this host platform beside a link to the run's prebuilt layer
    const resources = join(temporary, "resources");
    await host.files.mkdir(resources, { recursive: true });
    const platform = DistributionPlatform.of(host.host);
    const manifest = {
        ...world.distribution.manifest,
        releases: world.distribution.manifest.releases.map((entry) => {
            const image = Object.values(entry.images)[0];

            return image === undefined
                ? entry
                : { ...entry, images: { ...entry.images, [platform]: image } };
        }),
    };
    await host.files.writeTextFile(
        join(resources, DISTRIBUTION_MANIFEST),
        JSON.stringify(manifest),
    );
    const layer = present(
        host.process.variables["DESTACK_MACHINE_LAYER"] ?? inject("layer"),
        "the run's layer",
    );
    await host.files.symlink(layer, join(resources, DISTRIBUTION_LAYER));

    // align the host clock's epoch with the world's clock while keeping real timers for OS processes
    const clockOffset = world.simulation.clock.now() - host.clock.now();
    const clock: Clock = {
        ...host.clock,
        now: () => host.clock.now() + clockOffset,
    };

    // route loopback traffic over real TCP and universe/forge traffic to the world's network
    const variables = {
        ...host.process.variables,
        OTEL_BSP_SCHEDULE_DELAY: "50",
        OTEL_TRACES_SAMPLER_ARG: "1",
    };
    const process = new Proxy(host.process, {
        get: (target, property): unknown =>
            property === "variables" ? variables : Reflect.get(target, property, target),
    });
    const environment = {
        ...host,
        clock,
        process,
        network: {
            ...host.network,
            fetch: (request: Request, options?: Parameters<typeof host.network.fetch>[1]) =>
                options?.unix !== undefined || isLoopbackUrl(request)
                    ? host.network.fetch(request, options)
                    : home.environment.network.fetch(request, options),
            websocket: (
                url: string,
                protocols?: string | readonly string[],
                options?: Parameters<typeof host.network.websocket>[2],
            ) =>
                isLoopbackUrl(url)
                    ? host.network.websocket(url, protocols, options)
                    : home.environment.network.websocket(url, protocols, options),
        },
    };

    // enroll a dedicated machine in the owner's account before starting Computer.run
    const machineId = Identifier.create("machine", world.universe.environment);
    const machineKeychain = new MemoryKeychain();
    await world.simulation.wait(
        new MachineKey(machineId, machineKeychain, environment).enroll(
            world.owner.client(accountPackage),
            {
                accountId: world.owner.account,
                name: "tls-server",
                version: machinePackage.version,
                platform: "macOS",
                architecture: "arm64",
                model: "test",
                roles: ["host", "runner"],
                kind: "self",
            },
        ),
    );
    const machinePrivateKey = present(
        machineKeychain.secrets.get(machineId),
        "the machine's signing key",
    );

    // run a real Computer with a TLS listener beside a plain HTTP loopback listener
    const state = join(temporary, "state");
    const keychainStore = vi
        .spyOn(Computer, "keychainStore")
        .mockReturnValue({ kind: "file", directory: join(state, "keychain") });
    onTestFinished(() => keychainStore.mockRestore());
    const stopping = new AbortController();
    const ready = Promise.withResolvers<Computer>();
    const running = Computer.run({ localObjects: {} }, environment, {
        directory: state,
        resources,
        universe: world.universe.origin,
        port: tlsPort,
        hostname: "127.0.0.1",
        probePort: loopbackPort,
        tls: { cert, key, ca },
        databases: "files",
        roles: ["host", "runner"],
        isPublicOnly: false,
        mail: mailConnector("print", new PrintTransport(() => {})),
        publishers: [],
        entitlements: "ignore",
        domain: LOOPBACK_DOMAIN,
        machine: {
            id: machineId,
            enrollment: {
                kind: "self",
                accountId: world.owner.account,
                universe: TEST_UNIVERSE.toJSON(),
                status: "enrolled",
            },
            key: machinePrivateKey,
        },
        signal: stopping.signal,
        onReady: (started) => {
            ready.resolve(started);
        },
    });
    running.catch((error: unknown) => ready.reject(error));
    onTestFinished(async () => {
        stopping.abort();
        await running.catch(() => undefined);
    });
    const computer = await ready.promise;

    // verify the published local endpoint points to the plain HTTP loopback port
    const published = LoopbackEndpoint.parse(
        JSON.parse(await host.files.readTextFile(join(state, ENDPOINT_FILE))),
    );
    const plainToTls = await host.network
        .fetch(new Request(`http://127.0.0.1:${tlsPort}/livez`))
        .then(() => "ok")
        .catch(() => "failed");
    const loopbackLive = await host.network.fetch(
        new Request(`http://127.0.0.1:${loopbackPort}/livez`),
    );
    const rootTelemetry = await host.network.fetch(
        new Request(`http://127.0.0.1:${loopbackPort}${OriginPath.telemetry}/v1/traces`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ resourceSpans: [] }),
        }),
    );

    // create a space placed on this machine
    const createdSpace = await world.simulation.wait(
        world.owner.client(accountPackage).space.create({
            accountId: world.owner.account,
            name: "tls-handler",
            title: "tls-handler",
            machine: machineId,
        }),
    );

    // wait until the machine replicates its status and the new space's placement from the universe
    await computer.machine.health.waitUp(host.clock.timeout(10_000));
    let space: Awaited<ReturnType<Computer["machine"]["space"]>> | undefined;
    await waitFor(clock, world.simulation, async () => {
        try {
            space = await computer.machine.space(createdSpace.id);

            return true;
        } catch {
            return false;
        }
    });
    const opened = present(space, "the opened space");

    // collect the events that the space's workloads export
    const observedEvents: string[] = [];
    const observe = vi.spyOn(opened, "observe").mockImplementation(async (signal, body) => {
        // read the event of each log record
        if (signal === "logs") {
            const records = OtlpLogsRequest.parse(body)
                .resourceLogs.flatMap(({ scopeLogs }) => scopeLogs)
                .flatMap(({ logRecords }) => logRecords);
            observedEvents.push(...records.flatMap(({ eventName }) => eventName ?? []));
        }
    });
    onTestFinished(() => observe.mockRestore());

    // install the board app in the space over the published loopback port and call its sandboxed handler
    const spaceEndpoint = (packageId: PackageId) => ({
        url: `${SpaceMount.url(`http://127.0.0.1:${published.port}`, createdSpace.id)}${PackageMount.path(packageId)}`,
        fetch: async (request: Request) =>
            host.network.fetch(
                await world.owner.authorize(request, packageId, { partition: createdSpace.id }),
            ),
    });
    const installer = ObjectCollection.http(
        installationPackage,
        spaceEndpoint(installationPackage.id),
        computer.device.environment,
    );
    const installed = await installer.installation.create({
        scope: createdSpace.id,
        packageId: boardPackage.id,
        name: "board",
        source: { kind: "channel", channel: "latest" },
        trust: "untrusted",
    });
    await waitFor(clock, world.simulation, async () => {
        const row = await installer.installation.get({
            scope: createdSpace.id,
            id: installed.id,
        });

        return installation.progress(row) === "current";
    });
    const boardClient = ObjectCollection.http(
        boardPackage,
        spaceEndpoint(boardPackage.id),
        computer.device.environment,
    );
    const createdCard = await boardClient.card.create({
        spaceId: createdSpace.id,
        title: "over loopback",
    });
    const pinned = await boardClient.card.pin({
        spaceId: createdSpace.id,
        id: createdCard.id,
    });

    // wait for the sandboxed workload's telemetry export to arrive over the plain HTTP loopback listener
    await waitFor(clock, world.simulation, () =>
        observedEvents.includes("destack.workload.started"),
    );

    expect({
        publishedPort: published.port,
        plainToTls,
        loopbackLive: loopbackLive.status,
        rootTelemetry: rootTelemetry.status,
        pinnedId: pinned.id,
        hasWorkloadTelemetry: observedEvents.includes("destack.workload.started"),
    }).toEqual({
        publishedPort: loopbackPort,
        plainToTls: "failed",
        loopbackLive: 200,
        rootTelemetry: 404,
        pinnedId: createdCard.id,
        hasWorkloadTelemetry: true,
    });
});
