import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CLIENT_KEYS, SESSIONS } from "@destack/account/native";
import { endpoint } from "@destack/account/object";
import { present, schema } from "@destack/schema";
import { expect, onTestFinished, refusal, test, vi } from "@destack/test";
import { OriginPath } from "@destack/package";
import machinePackage from "../package.ts";
import { Computer, MACHINE_KEYS, ROOT_KEYS } from "./computer.ts";
import { OWNER_EMAIL, TestComputer } from "./test/index.ts";
import { installation } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { ObjectCollection } from "@destack/object/client";
import { Refusal } from "../test/refusal.ts";
import { SpaceMount } from "@destack/object";
import { UniverseOrigin } from "@destack/account/address";
import { journalHome } from "../scenario/index.ts";
import { HOME, TestWorld } from "../test/world.ts";
import * as scenarios from "../scenario/home.ts";
import { Recording } from "@destack/test/scenario";

/** The fixture stack package, used as a registered checkout. */
const startFixture = fileURLToPath(new URL("../../tests/fixture/start/", import.meta.url));

/** Another machine's entry in the system's keychains, which erasing leaves. */
const OTHER_MACHINE = "machine-01a10f00-0000-7000-8000-000000000003";

/** Another person's entry in the system's keychains, which erasing leaves. */
const OTHER_PERSON = "user-01a10f00-0000-7000-8000-000000000002@https://universe.test";

/** Another client's entry in the system's keychains, which erasing leaves. */
const OTHER_CLIENT = "client-01a10f00-0000-7000-8000-000000000005";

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
