import { fileURLToPath } from "node:url";
import { CLIENT_KEYS, SESSIONS } from "@destack/account/native";
import { account, Account, endpoint } from "@destack/account/object";
import { present, schema } from "@destack/schema";
import registryPackage from "@destack/registry/package";
import { RequestId } from "@destack/sync";
import { expect, test, refusal } from "@destack/test";
import machinePackage from "../package.ts";
import { Computer, MACHINE_KEYS, ROOT_KEYS } from "./computer.ts";
import { OWNER_EMAIL, TestComputer } from "./test/index.ts";
import { installation } from "@destack/stack/object";
import stackPackage from "@destack/stack/package";
import { createClient } from "@destack/object/client";
import { Refusal } from "../test/refusal.ts";
import { SpaceMount } from "@destack/object";
import { UniverseOrigin } from "@destack/account/address";

/** The fixture stack package, used as a registered checkout. */
const stackFixture = fileURLToPath(new URL("../../tests/fixture/stack/", import.meta.url));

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

test("answer at loopback or relay", async () => {
    // serve a space on a computer without a relay, and on one through the region's relay
    const world = await TestComputer.world();
    const relay = await TestComputer.relay(world);
    const [local, relayed] = [
        await TestComputer.open({ world }),
        await TestComputer.open({ world, relay: relay.url }),
    ];
    for (const computer of [local, relayed]) {
        const login = await computer.signIn(OWNER_EMAIL);
        await computer.enroll(login, world.owner.account);
        await computer.space(
            login.id,
            world.owner.account,
            `work-${computer.machine.id.slice(-6)}`,
        );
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
    const world = await TestComputer.world();
    const relay = await TestComputer.relay(world);
    const relayed = await TestComputer.open({ world, relay: relay.url });
    await relayed.enroll(await relayed.signIn(OWNER_EMAIL), world.owner.account);
    const registered = await relayed.connect(machinePackage).checkout.create({
        machineId: relayed.machine.id,
        requestId: RequestId.create(relayed.environment),
        directory: stackFixture,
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
    const client = session.client(machinePackage, relayed.machine.origin, {
        partition: relayed.machine.id,
    });
    const { items } = await client.checkout.list({ machineId: relayed.machine.id });
    expect(items.map((item) => item.id)).toEqual([registered.id]);
});

test("forward npm clients by handle", async () => {
    // enroll a computer of the owner, whose handle the universe's directory lists
    const world = await TestComputer.world();
    const computer = await TestComputer.open({ world });
    const login = await computer.signIn(OWNER_EMAIL);
    await computer.enroll(login, world.owner.account);
    const universe = world.universe.storage.database;
    const owner = await universe
        .snapshot()
        .read(account.table)
        .findFirst({ where: { id: world.owner.account } });
    const handle = present(owner, "the owner's account").handle;

    // ask for a package below the owner's handle, its tarball, and one below a handle nobody holds, at the universe's registry
    const registry = new URL((await computer.machine.registry()).url).pathname;
    const ask = async (path: string, origin = world.universe.origin, below = registry) =>
        answer(await computer.machine.serve(new Request(`${origin}${below}${path}`)));
    const named = async (path: string) =>
        answer(
            await computer.machine.serveHost(
                new Request(`https://universe.test${registry}${path}`),
            ),
        );

    // forward to the owner's forge, refused as unreachable since no machine serves the home here
    const { machine } = computer;
    const home = Account.home(world.owner.account);
    const mount = await machine.directory.package(home, registryPackage.id, machine.clock.now());
    const unreachable = JSON.stringify({
        defined: false,
        code: "BAD_GATEWAY",
        status: 502,
        message: `could not reach the registry at '${mount}'`,
        reason: "REGISTRY_UNREACHABLE",
        domain: "@destack/machine",
    });

    // expect the forwarded asks refused at the forge's machine, and the universe's own refusals elsewhere
    expect([
        await ask(`@${handle}%2fnotes?write=true`),
        await ask(`@${handle}/notes/-/notes-2026.10.0.tgz`),
        await ask("@nobody%2fnotes"),
        await named(`@${handle}%2fnotes`),
        await ask(`@${handle}%2fnotes`, "http://127.0.0.1"),
    ]).toEqual([
        [502, unreachable],
        [502, unreachable],
        [404, ""],
        [502, unreachable],
        // leave the path to the machine at any other origin, as an app's own paths are its own
        [404, ""],
    ]);
});

/** Read an answer's status and its body. */
async function answer(response: Response): Promise<[number, string]> {
    return [response.status, await response.text()];
}

/** The label a change after the restart sets on the home's start installation. */
const RESUMED = { resumed: "yes" };

test("deliver changes after a restart", async () => {
    // run the owner's home in the cloud, and their laptop through the relay, signed in
    const { home, login } = await TestComputer.home();
    const { world } = home;
    const relay = home.relay();
    const laptop = await TestComputer.open({ world, relay: relay.url });
    const signedIn = await laptop.signIn(OWNER_EMAIL);
    await laptop.enroll(signedIn, world.owner.account);

    // replicate the home's installations on the laptop as the owner
    const session = await laptop.device.session(signedIn.id);
    const space = `@${world.owner.handle}`;
    await using stack = new AsyncDisposableStack();
    const replica = await laptop.device.open(session, { space }, { installation }, stack);
    const watched = replica.query.installation.findMany({}).watch(new AbortController().signal);
    const first = await world.simulation.wait(watched.next());
    const before = present(startOf(first), "the home's start installation");

    // restart the home's computer, then label the start page as the owner once it serves the home again
    const restarted = await home.restart();
    await restarted.ready(world.owner.home);
    const ready = world.simulation.clock.now();
    const owner = await restarted.device.session(login);
    const objects = createClient(
        stackPackage,
        owner.endpoint(stackPackage.id, await restarted.device.locate(world.owner.home)),
        restarted.environment,
    );
    await objects.installation.update({
        scope: world.owner.home,
        id: before.id,
        requestId: RequestId.create(restarted.environment),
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
        captured: [missing, missing],
    });
});

test("start spaces while serving", async () => {
    // serve the owner's home, then close the machine
    const { home } = await TestComputer.home();
    const spaceId = home.world.owner.home;
    await home.ready(spaceId);
    const served = (await home.machine.space(spaceId)).id;
    await home.close();

    // refuse to start the space again, as no stop would close it
    expect([served, await refusal(home.machine.space(spaceId))]).toEqual([
        spaceId,
        [
            "SERVICE_UNAVAILABLE",
            "SERVER_UNAVAILABLE",
            `server '${home.machine.id}' is unavailable: it is stopped: it stopped serving`,
        ],
    ]);
});

test("answer health probes", async () => {
    // probe the owner's served home
    const { home } = await TestComputer.home();
    const spaceId = home.world.owner.home;
    await home.ready(spaceId);
    const space = await home.machine.space(spaceId);
    const probe = async (path: string) => {
        const answered = await space.fetch(
            new Request(`${SpaceMount.url("http://127.0.0.1", spaceId)}${path}`),
        );

        return [answered.status, await answered.text()];
    };

    // answer both ok while every installation serves its revision
    expect([await probe("/livez"), await probe("/readyz")]).toEqual([
        [200, "ok\n"],
        [200, "ok\n"],
    ]);
});

/** An npm listing: the package's name and each version's tarball address. */
const NpmListing = schema.looseObject({
    name: schema.string(),
    versions: schema.record(
        schema.string(),
        schema.looseObject({ dist: schema.looseObject({ tarball: schema.string() }) }),
    ),
});

test("answer the destack.json schema", async () => {
    // ask for the schema at the universe's origin
    const { home } = await TestComputer.home();
    const { universe } = await home.machine.enrolled("asking for the schema");
    const response = await home.browse(new Request(`${universe.origin}/schemas/destack.json`));

    // expect the schema file of the package declaring destack.json, as JSON Schema
    const declared = await home.environment.files.readTextFile(
        fileURLToPath(import.meta.resolve("@destack/package/schemas/destack.json")),
    );
    expect([response.status, response.headers.get("content-type"), await response.text()]).toEqual([
        200,
        "application/schema+json",
        declared,
    ]);
});

test("forward npm clients to the forge", async () => {
    // ask for a published package at the universe, the machine's own host, and another universe
    const { home } = await TestComputer.home({ published: ["journal"] });
    const { universe } = await home.machine.enrolled("asking for a package");
    const registry = new URL((await home.machine.registry()).url).pathname;
    const path = `${registry}@example%2fjournal`;
    const atUniverse = await home.browse(new Request(`${universe.origin}${path}`));
    const atMachine = await home.browse(new Request(`https://eu.machine.test${path}`));
    const stale = path.replace(/universe-[^/]+/u, "universe-01996ab0-0000-7000-8000-0000000000ff");
    const atStale = await home.browse(new Request(`${universe.origin}${stale}`));

    // read the forwarded listing's tarballs, at the universe's npm address by version
    const listed = NpmListing.parse(await atUniverse.json());
    const npm = UniverseOrigin.npm(universe.origin, await home.machine.universeId());
    const versions = Object.keys(listed.versions);

    // answer the one at the universe from the publisher's forge, and the other as the machine's
    expect([
        [
            atUniverse.status,
            listed.name,
            Object.values(listed.versions).map((each) => each.dist.tarball),
        ],
        [atMachine.status],
        [atStale.status],
    ]).toEqual([
        [
            200,
            "@example/journal",
            versions.map((version) => `${npm}/@example/journal/-/journal-${version}.tgz`),
        ],
        [404],
        [404],
    ]);
});

test("mirror public packages", async () => {
    // ask for a public package at the mirror, without a token and with the machine's
    const { home } = await TestComputer.home();
    const { universe } = await home.machine.enrolled("asking for a public package");
    const registry = await home.machine.registry();
    const mirror = `${universe.origin}${new URL(registry.url).pathname}npmjs`;
    const anonymous = await home.browse(new Request(`${mirror}/zod`));
    const authorization = { authorization: `Bearer ${registry.token}` };
    const authorized = await home.browse(new Request(`${mirror}/zod`, { headers: authorization }));

    // read the listing's versions
    const listing = NpmListing.parse(await authorized.json());
    const versions = Object.keys(listing.versions);

    // refuse the anonymous caller, and point the machine's install at the mirror's tarballs
    expect([
        [anonymous.status, anonymous.headers.get("www-authenticate")],
        [
            authorized.status,
            listing.name,
            Object.values(listing.versions).map((each) => each.dist.tarball),
        ],
    ]).toEqual([
        [401, "Bearer"],
        [200, "zod", versions.map((version) => `${mirror}/zod/-/zod-${version}.tgz`)],
    ]);
});
