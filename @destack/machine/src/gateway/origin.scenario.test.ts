import { accessGrant, Grant, principal } from "@destack/access";
import { LAG_MILLISECONDS } from "@destack/access/authorizer";
import { HOME_INSTALLATION, Space } from "@destack/account/object";
import { OWNER_EMAIL } from "../computer/test/index.ts";
import { TEST_UNIVERSE } from "@destack/universe/test";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import { InstallationOrigin, SpaceAddress } from "@destack/account/address";
import * as installationObject from "@destack/installation/object";
import { Installation, InstallationRevision } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import {
    definePackage,
    ObjectStorePath,
    PackageMount,
    ScopePath,
    SpaceMount,
} from "@destack/object";
import { testBuild, testIdentity } from "@destack/object/test";
import { ObjectConnection } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import objectPackage from "@destack/object/package";
import { OriginPath, PackageModule, PackageVersion } from "@destack/package";
import { nth, present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { TaskGroup } from "@destack/environment";
import { testHost } from "@destack/test/host";
import { expect, onTestFinished, refusal, test, vi } from "@destack/test";
import { DeviceRequest } from "@destack/view/browser/request";
import { ViewAddress } from "@destack/view/declare";
import { TestSpace } from "../test/index.ts";
import {
    note,
    notes,
    tasks,
    task,
    tasksPackage,
    delegatedTasksPackage,
    notesBuild,
    tasksBuild,
    openHome,
    openSecond,
    openShared,
    MEMBER_EMAIL,
    openWork,
    install,
    installTasks,
    openPage,
    FRAME,
    header,
    connectPage,
    TestHome,
    TestVisit,
    originOf,
    launch,
} from "./test/origin.ts";

/** Build calls creating 300 objects with 5,000 letters each: 1.5 MB, over a message. */
function longCalls(object: typeof note | typeof task) {
    return Array.from({ length: 300 }, (_, index) => ({
        object,
        method: "create",
        input: {
            title: "a".repeat(5000),
            ...(object === note ? { slug: `long-${index}` } : {}),
        },
    }));
}

test("tell another origin why an installation does not serve", async () => {
    // ask for an installation the space lacks, as a page of Home does
    const opened = await openHome();
    const origin = await originOf(opened, "missing");
    const refused = await opened.computer.computer.fetch(
        new Request(`${origin}/`, { headers: { origin: "http://home.example.test" } }),
    );

    // ask first whether the page may send a header
    const preflight = await opened.computer.computer.fetch(
        new Request(`${origin}/`, {
            method: "OPTIONS",
            headers: {
                origin: "http://home.example.test",
                "access-control-request-method": "GET",
                "access-control-request-headers": "authorization",
            },
        }),
    );

    // expect a refusal the page can read
    expect({
        preflight: preflight.status,
        status: refused.status,
        shared: refused.headers.get("access-control-allow-origin"),
        reason: schema.looseObject({ reason: schema.string() }).parse(await refused.json()).reason,
    }).toEqual({
        preflight: 204,
        status: 404,
        shared: "*",
        reason: "INSTALLATION_NOT_FOUND",
    });
});

test("serve the shipped release before its installation follows it", async () => {
    // install the notes the machine ships
    const { crypto } = testHost();
    const release = (version: string) => {
        const built = PackageVersion.parse({ ...notes, version });

        return testBuild(
            definePackage({ ...testIdentity, objects: [] }, { package: built }),
            crypto,
        );
    };
    const [earlier, later] = [await release("2026.9.0"), await release("2026.9.1")];
    const fixture = await TestSpace.open({ builtins: [earlier] });
    await fixture.serve();
    const id = await fixture.install(earlier);
    const readShipped = () => fixture.machine.distribution.release(notes.id)?.image;
    const before = readShipped();

    // read the image of the revision the installation is at
    const readCurrent = async () => {
        const snapshot = fixture.database.snapshot();
        const target = { spaceId: fixture.id, installation: id };
        const { current } = await Installation.requireServed(fixture.database, target);
        const revision = present(current, "the current revision of notes");

        return (await InstallationRevision.build(snapshot, revision.id)).image;
    };

    // load its package's module at once after a start with the next release
    const { name } = await Space.read(fixture.database.snapshot(), fixture.id);
    const host = InstallationOrigin.format(
        { handle: "example", space: name, name: "notes" },
        TEST_UNIVERSE.domains.space,
    );
    await fixture.start({ builtins: [later] });
    const after = readShipped();
    const { digest } = await fixture.machine.cache.store.platform("browser");
    const path = `${OriginPath.bundle}.${String(after)}.${digest}/${PackageModule.file(notes.id)}`;
    const answer = await fixture.machine.serveHost(new Request(`https://${host}${path}`));
    const module = await answer.text();
    const loading = await readCurrent();

    // expect the module of the next release, whose revision the installation takes later
    await fixture.serve();
    expect({ module, loading, settled: await readCurrent(), isNext: before !== after }).toEqual({
        module: new TextDecoder().decode(await later.load(PackageModule.path)),
        loading: before,
        settled: after,
        isNext: true,
    });
});

test("serve another origin by bearer", async () => {
    // consent to notes, then exchange Home's session for it
    const opened = await openHome();
    const { computer, spaceId } = opened;
    const { device } = computer;
    const listener = computer.computer;
    await install(opened, await notesBuild(computer.environment.crypto), "notes");
    const login = await device.session(opened.login);
    const address = ViewAddress.of({
        space: opened.address,
        installation: "notes",
        path: "/",
    });
    await launch(device, login, address);
    const home = await TestHome.signIn(opened, await computer.world.universe.signIn(OWNER_EMAIL));
    const session = await home.exchange("notes");
    const origin = await originOf(opened, "notes");
    const host = home.origin;

    // ask whether it may call with the bearer
    const preflight = await listener.fetch(
        new Request(`${origin}${ScopePath.of(spaceId)}`, {
            method: "OPTIONS",
            headers: {
                origin: host,
                "access-control-request-method": "POST",
                "access-control-request-headers": "authorization, content-type",
            },
        }),
    );

    // write and list notes over a socket from the other origin, under the bearer
    const sockets = computer.computer.machine.sockets;
    const send = (request: Request) => {
        const headers = new Headers(request.headers);
        headers.set("origin", host);

        return listener.fetch(new Request(request, { headers }));
    };
    const mounted = ObjectConnection.open({
        scope: spaceId,
        url: ObjectConnection.url(`${origin}${ScopePath.of(spaceId)}`),
        network: sockets.network(send),
        authorize: async (request) => {
            const headers = new Headers(request.headers);
            headers.set("authorization", `Bearer ${session}`);

            return new Request(request, { headers });
        },
        environment: device.environment,
    });
    await mounted.run(note, "create", { slug: "groceries", title: "Groceries" });
    const listed = (await mounted.list(note)).map((row) => row["title"]);
    const created = await mounted.runMany(longCalls(note));

    expect({
        created: created.length,
        preflight: [
            preflight.status,
            preflight.headers.get("access-control-allow-origin"),
            preflight.headers.get("access-control-allow-methods"),
            preflight.headers.get("access-control-allow-headers"),
            preflight.headers.get("access-control-max-age"),
        ],
        listed,
    }).toEqual({
        created: 300,
        preflight: [204, "*", "POST", "authorization, content-type", "7200"],
        listed: ["Groceries"],
    });
});

/** Connect to a home through its tasks installation, built from a package. */
async function connectTasks(described: typeof tasksPackage) {
    // install notes and tasks
    const opened = await openHome();
    const { crypto } = opened.computer.environment;
    await install(opened, await notesBuild(crypto), "notes");
    await install(opened, await tasksBuild(crypto, described), "tasks");
    const connect = async (installation: string, path: string) => {
        const address = ViewAddress.of({ space: opened.address, installation, path });
        const page = await openPage(opened, address);

        return { page, store: page.connect(opened.spaceId) };
    };

    // write a note as the owner through notes
    const written = await connect("notes", "/");
    await written.store.run(note, "create", { slug: "groceries", title: "Groceries" });

    return { opened, tasks: await connect("tasks", "/board") };
}

test("read another installation's objects with every permission", async () => {
    const own = await connectTasks(tasksPackage);
    const every = await connectTasks(delegatedTasksPackage);

    // refuse notes outside the tasks grant, and list them under a full grant
    expect({
        own: await refusal(own.tasks.store.list(note)),
        every: (await every.tasks.store.list(note)).map((row) => row["title"]),
    }).toEqual({
        own: [
            "FORBIDDEN",
            "GRANT_DENIED",
            `'list' on note in '${own.opened.spaceId}' is forbidden: outside grant '${own.tasks.page.grant.id}'`,
        ],
        every: ["Groceries"],
    });
});

/** Call over a connection's socket with a session. */
function callAs(connection: ObjectConnection, session: string): ObjectConnection {
    return connection.as(async (request) => {
        const headers = new Headers(request.headers);
        headers.set("authorization", `Bearer ${session}`);

        return new Request(request, { headers });
    });
}

test("act as each app mounted in Home over its one socket", async () => {
    // open Home beside notes and tasks, which the owner opened before
    const { opened, tasks: board } = await connectTasks(tasksPackage);
    const { computer, spaceId } = opened;
    const home = await TestHome.signIn(opened, await computer.world.universe.signIn(OWNER_EMAIL));
    const upgrades: string[] = [];
    const page = connectPage(
        opened,
        {
            origin: home.origin,
            fetch: (request) => {
                upgrades.push(new URL(request.url).pathname);

                return home.send(request);
            },
        },
        spaceId,
    );

    // call as an installation in the session that Home's worker exchanges for it
    const installations = await page.list(installationObject.installation);
    const idOf = (name: string) =>
        schema.string().parse(
            present(
                installations.find((row) => row["name"] === name),
                name,
            )["id"],
        );
    const asNotes = home.callAs(page, idOf("notes"));
    const asTasks = home.callAs(page, idOf("tasks"));
    const notesSession = await home.sessionOf(idOf("notes"));

    // write as notes, and read as tasks, then as Home again
    await asNotes.run(note, "create", { slug: "bread", title: "Bread" });
    const refused = await refusal(asTasks.list(note));
    const listed = (await page.list(installationObject.installation)).length;

    // send the session of notes from the page of tasks, and a forged one from Home
    const foreign = await refusal(callAs(board.store, notesSession).list(note));
    const forged = await refusal(callAs(page, "forged").list(note));

    expect({
        upgrades,
        refused,
        listed,
        titles: (await asNotes.list(note)).map((row) => row["title"]),
        foreign,
        forged: forged.slice(0, 2),
        unknown: (
            await refusal(
                home.callAs(page, "installation-00000000-0000-7000-8000-000000000001").list(note),
            )
        ).slice(0, 2),
    }).toEqual({
        upgrades: [`${ScopePath.of(spaceId)}${ObjectStorePath.connect}`],
        refused: [
            "FORBIDDEN",
            "GRANT_DENIED",
            `'list' on note in '${spaceId}' is forbidden: outside grant '${board.page.grant.id}'`,
        ],
        listed: installations.length,
        titles: ["Groceries", "Bread"],
        foreign: [
            "FORBIDDEN",
            "GRANT_DENIED",
            `'list' on note in '${spaceId}' is forbidden: outside grant '${board.page.grant.id}'`,
        ],
        forged: ["UNAUTHORIZED", "TOKEN_UNAUTHENTICATED"],
        unknown: ["NOT_FOUND", "INSTALLATION_NOT_FOUND"],
    });
});

test("push large steps as mounted apps", async () => {
    // open Home beside notes and tasks, with the sessions that its worker exchanges
    const { opened, tasks: board } = await connectTasks(tasksPackage);
    const { computer, spaceId } = opened;
    const { universe } = computer.world;
    const home = await TestHome.signIn(opened, await universe.signIn(OWNER_EMAIL));
    const page = connectPage(
        opened,
        { origin: home.origin, fetch: (request) => home.send(request) },
        spaceId,
    );
    const { database } = await computer.machine.space(spaceId);
    const sessionOf = async (name: string) => {
        const found = await Installation.find(database, spaceId, name, "launchable");

        return await home.sessionOf(present(found, name).id);
    };
    const notesSession = await sessionOf("notes");
    const tasksSession = await sessionOf("tasks");

    // push notes as each of them, and from the page of tasks
    const created = await callAs(page, notesSession).runMany(longCalls(note));
    const denied = await refusal(callAs(page, tasksSession).runMany(longCalls(note)));
    const foreign = await refusal(callAs(board.store, notesSession).runMany(longCalls(note)));
    const forged = await refusal(callAs(page, "forged").runMany(longCalls(note)));

    // push from another origin, whose browser sends the cookie beside a forged session
    const crossed = await computer.computer.fetch(
        new Request(`${home.origin}${ScopePath.of(spaceId)}${ObjectStorePath.push}`, {
            method: "POST",
            headers: {
                origin: await originOf(opened, "tasks"),
                "sec-fetch-site": "same-site",
                cookie: home.cookie,
                authorization: "Bearer forged",
            },
            body: "{}",
        }),
    );
    const { reason } = schema.looseObject({ reason: schema.string() }).parse(await crossed.json());

    expect({
        created: created.length,
        denied: JSON.stringify(denied).replace(/note-[0-9a-f-]+/u, "note"),
        foreign: foreign.slice(0, 2),
        forged: forged.slice(0, 2),
        crossed: [crossed.status, reason],
    }).toEqual({
        created: 300,
        denied: JSON.stringify([
            "FORBIDDEN",
            "GRANT_DENIED",
            `'manage' on note 'note' is forbidden: outside grant '${board.page.grant.id}'`,
        ]),
        foreign: ["UNAUTHORIZED", "SESSION_UNAUTHENTICATED"],
        forged: ["UNAUTHORIZED", "TOKEN_UNAUTHENTICATED"],
        crossed: [401, "SESSION_UNAUTHENTICATED"],
    });
});

test("refuse sockets with two sessions", async () => {
    // connect Home's page with its cookie beside the session of notes
    const { opened } = await connectTasks(tasksPackage);
    const { computer, spaceId } = opened;
    const { database } = await computer.machine.space(spaceId);
    const home = await TestHome.signIn(opened, await computer.world.universe.signIn(OWNER_EMAIL));
    const found = await Installation.find(database, spaceId, "notes", "launchable");
    const session = await home.sessionOf(present(found, "notes").id);
    const send = (request: Request) => {
        const headers = new Headers(request.headers);
        headers.set("authorization", `Bearer ${session}`);

        return home.send(new Request(request, { headers }));
    };
    const page = connectPage(opened, { origin: home.origin, fetch: send }, spaceId);

    expect((await refusal(page.list(installationObject.installation))).slice(0, 2)).toEqual([
        "UNAUTHORIZED",
        "SESSION_UNAUTHENTICATED",
    ]);
});

test("refuse another person's session", async () => {
    // sign two people in at the Home of the space they share
    const opened = await openShared(await openHome());
    const { computer, spaceId } = opened;
    const { universe } = computer.world;
    await install(opened, await notesBuild(computer.environment.crypto), "notes");
    const owner = await TestHome.signIn(opened, await universe.signIn(OWNER_EMAIL));
    const member = await TestHome.signIn(opened, await universe.signIn(MEMBER_EMAIL));

    // send a message and more than one from the owner's page with the member's session
    const page = connectPage(
        opened,
        { origin: owner.origin, fetch: (request) => owner.send(request) },
        spaceId,
    );
    const mixed = callAs(page, await member.exchange("notes"));
    const refusals = [
        await refusal(mixed.runMany(longCalls(note).slice(0, 1))),
        await refusal(mixed.runMany(longCalls(note))),
    ];

    // go on with the page's own calls over the same connection
    const listed = await page.list(installationObject.installation);
    const refused = [
        "FORBIDDEN",
        "SENDER_DENIED",
        "call is forbidden: its session is another person's",
    ];
    expect({ refusals, hasNotes: listed.some((row) => row["name"] === "notes") }).toEqual({
        refusals: [refused, refused],
        hasNotes: true,
    });
});

/** Open Home beside notes, whose grant its person ends and gives again. */
async function openGrant() {
    // open Home in the owner's browser
    const { opened } = await connectTasks(tasksPackage);
    const { computer, spaceId } = opened;
    const { owner, simulation } = computer.world;
    const { database, machine } = await computer.machine.space(spaceId);
    const visit = await TestVisit.open(opened, OWNER_EMAIL);
    const page = connectPage(opened, { origin: visit.origin, fetch: visit.fetch }, spaceId);
    const { id } = present(
        await Installation.find(database, spaceId, "notes", "launchable"),
        "notes",
    );

    // act as notes under a session the page exchanges
    const network = { fetch: visit.fetch };
    const exchange = () =>
        DeviceRequest.exchange({ root: visit.origin, session: null }, id, { network });
    const titles = async (session: string) =>
        (await callAs(page, session).list(note)).map((row) => row["title"]);

    // read the grant at the space
    const grants = owner.client(objectPackage).grant;
    const delegate = principal.installation.reference(spaceId, id);
    const delegator = principal.user.reference(Scope.universe.id, owner.id);
    const read = () =>
        Grant.find(database.snapshot(), { delegator, delegate }, machine.clock.now());
    const { permissions } = present(await read(), "the grant of notes");

    // wait until the space has a grant or none
    const waiting = new AbortController();
    onTestFinished(() => waiting.abort());
    const follow = (isGranted: boolean) =>
        simulation.wait(
            database.log.waitUntil(
                async () => ((await read()) !== undefined) === isGranted,
                waiting.signal,
                { tables: [accessGrant] },
            ),
        );

    return {
        opened,
        visit,
        page,
        exchange,
        titles,
        read,
        follow,
        /** Give notes some of what it had. */
        grant: (count = permissions.length) =>
            grants.merge({
                scope: owner.id,
                delegate,
                permissions: permissions.slice(0, count),
            }),
        /** End the grant, and wait until the space has none. */
        revoke: async () => {
            const { id: ended } = present(await read(), "the grant of notes");
            await grants.revoke({ scope: owner.id, id: ended });
            await follow(false);
        },
    };
}

test("follow the grant of an app mounted in Home over one session", async () => {
    // exchange a session for notes, then end its grant
    const { page, exchange, titles, read, follow, grant, revoke } = await openGrant();
    const session = await exchange();
    const first = await read();
    const granted = await titles(session);
    await revoke();
    const revoked = await refusal(titles(session));
    const ungranted = await refusal(exchange());

    // grant reading alone, as before an update that needs more
    await grant(1);
    await follow(true);
    const second = await read();
    const created = await refusal(
        callAs(page, session).run(note, "create", { slug: "bread", title: "Bread" }),
    );

    expect({
        granted,
        revoked: revoked.slice(0, 2),
        ungranted: ungranted.slice(0, 2),
        isAnother: second?.id !== first?.id,
        regranted: await titles(session),
        exchanged: await titles(await exchange()),
        created: created.slice(0, 2),
    }).toEqual({
        granted: ["Groceries"],
        revoked: ["FORBIDDEN", "VIEW_GRANT_DENIED"],
        ungranted: ["FORBIDDEN", "VIEW_GRANT_DENIED"],
        isAnother: true,
        regranted: ["Groceries"],
        exchanged: ["Groceries"],
        created: ["FORBIDDEN", "GRANT_DENIED"],
    });
});

test("call as an app right after its person allows it", async () => {
    // end the grant of notes, then allow it at the issuer's page
    const { opened, visit, exchange, titles, revoke } = await openGrant();
    await revoke();
    const refused = await refusal(exchange());
    const origin = await originOf(opened, "notes");
    const framed = await visit.fetch(new Request(`${origin}/`, { headers: FRAME }));
    await visit.navigate(header(framed, "location"));

    // mount it at once
    const listed = await titles(await exchange());
    expect({ refused: refused.slice(0, 2), listed }).toEqual({
        refused: ["FORBIDDEN", "VIEW_GRANT_DENIED"],
        listed: ["Groceries"],
    });
});

test("act under a grant that the space has yet to receive", async () => {
    // end the grant of notes, and give one while the computer is cut off
    const { opened, exchange, titles, read, follow, grant, revoke } = await openGrant();
    const { computer } = opened;
    const { network } = computer.world.simulation;
    const session = await exchange();
    await revoke();
    network.isolate(computer.node);
    await grant();
    await computer.world.simulation.sleep(LAG_MILLISECONDS);
    const unreachable = await refusal(titles(session));

    // list the notes before the grant arrives
    network.rejoin(computer.node);
    const before = await read();
    const listed = await titles(session);

    // refuse at once after it ends, although the token that found it lives on
    await follow(true);
    await revoke();
    const revoked = await refusal(titles(session));
    computer.takeRefusals();
    expect({
        unreachable: unreachable[0],
        before,
        listed,
        revoked: revoked.slice(0, 2),
    }).toEqual({
        unreachable: "SERVICE_UNAVAILABLE",
        before: undefined,
        listed: ["Groceries"],
        revoked: ["FORBIDDEN", "VIEW_GRANT_DENIED"],
    });
});

test("queue an app's change while the space cannot read its grant", async () => {
    // end the grant of notes, and give one while the computer is cut off
    const { opened, page, exchange, titles, grant, revoke } = await openGrant();
    const { computer, spaceId } = opened;
    const { owner, simulation } = computer.world;
    const session = await exchange();
    await revoke();
    simulation.network.isolate(computer.node);
    await grant();
    await simulation.sleep(LAG_MILLISECONDS);

    // open the page's device, which pushes its changes as notes
    const { environment } = computer.device;
    const database = await connectBunSqlite(":memory:", DeviceReplica.tables({ note }), {
        environment,
    });
    await DeviceReplica.migrate(database, spaceId, { note });
    const client = await DeviceReplica.open({
        environment,
        database,
        objects: { note },
        scope: spaceId,
        caller: principal.user.reference(Scope.universe.id, owner.id),
        remote: callAs(page, session),
    });
    const loops = new TaskGroup();
    onTestFinished(() => loops.close());
    loops.run((signal) => client.$push(signal));

    // create a note, which waits while the computer is cut off
    let status = "waiting";
    const created = client.note.create({ slug: "bread", title: "Bread" });
    created.then(
        () => (status = "done"),
        () => (status = "refused"),
    );
    await created.predicted;
    await simulation.sleep(LAG_MILLISECONDS);
    const during = status;

    // connect it again, which sends the change
    simulation.network.rejoin(computer.node);
    await simulation.wait(created);
    const failures = computer.world.telemetry.take().map(({ message }) => message);
    expect({ during, failures: new Set(failures), titles: new Set(await titles(session)) }).toEqual(
        {
            during: "waiting",
            failures: new Set(["fetch failed: home cannot reach universe"]),
            titles: new Set(["Bread", "Groceries"]),
        },
    );
});

/** List the names of the installations a connection reaches. */
async function installationsOf(connection: ObjectConnection) {
    const rows = await connection.list(installationObject.installation);

    return rows
        .map((row) => schema.string().parse(row["name"]))
        .toSorted((left, right) => (left < right ? -1 : 1));
}

test("call a space another object of the machine serves", async () => {
    // list a second space's installations from Home's page and as the machine, served in process
    const home = await openHome();
    const second = await openSecond(home);
    const { machine } = home.computer.computer;
    const address = ViewAddress.of({
        space: home.address,
        installation: HOME_INSTALLATION,
        path: "/",
    });
    const page = await openPage(home, address);
    const read = async () => {
        const reached = page.connect(second.spaceId);
        const connection = await machine.connection(installationPackage, second.spaceId);

        return {
            page: await installationsOf(reached),
            machine: await installationsOf(connection),
            // push more than a message, which each path brings to the store
            pushed: [
                await refusal(reached.runMany(longCalls(note))),
                await refusal(connection.runMany(longCalls(note))),
            ],
        };
    };
    const forward = vi.spyOn(machine.bridge, "forward");
    const own = await read();

    // read them again once another machine serves the second space
    vi.spyOn(machine, "isLocal").mockImplementation((placed) => placed.space === home.spaceId);
    const other = await read();

    // expect the same rows, the page's socket forwarded to the machine's origin the second time alone
    const target = new URL(
        `${SpaceMount.path(second.spaceId)}${PackageMount.path(installationPackage.id)}${ObjectStorePath.connect}`,
        machine.origin,
    );
    target.searchParams.set("scope", second.spaceId);
    const unknown = [
        "BAD_REQUEST",
        "METHOD_INVALID",
        "'mutating' method 'note.create' is invalid: unknown",
    ];
    expect({ own, other, forwarded: forward.mock.calls.map(([sent]) => sent.url) }).toEqual({
        own: {
            // list none for the person, whose grant to Home is for the first space alone
            page: [],
            machine: [
                "connection",
                "forge",
                HOME_INSTALLATION,
                "message",
                "notification",
                "observability",
                "vault",
            ],
            pushed: [unknown, unknown],
        },
        other: own,
        forwarded: [target.href],
    });
});

test("call a space on another machine", async () => {
    // serve the owner's home here and a work space they joined on another machine
    const home = await openHome();
    const work = await openWork(home);
    await installTasks(work);

    // launch the work space's board from this computer and open it at the work machine
    const { device } = home.computer;
    const login = await device.session(home.login);
    const address = ViewAddress.of({
        space: work.address,
        installation: "tasks",
        path: "/board",
    });
    const launched = await launch(device, login, address);
    const exchanged = await home.computer.browse(new Request(launched.url));
    const cookie = nth(header(exchanged, "set-cookie").split(";"), 0);
    const document = await home.computer.browse(
        new Request(new URL(header(exchanged, "location"), launched.url).href, {
            headers: { cookie },
        }),
    );
    await Promise.all([exchanged.body?.cancel(), document.body?.cancel()]);

    // create and list tasks in the work space through the route the CLI's platform calls take
    const remote = login.connection({ id: tasks.id }, work.spaceId, async () =>
        device.host({ space: work.spaceId, installation: "tasks" }),
    );
    await remote.run(task, "create", { title: "Write the report" });
    const listed = await remote.list(task);
    const created = await remote.runMany(longCalls(task));

    expect({
        created: created.length,
        host: new URL(launched.url).host,
        exchanged: [exchanged.status, header(exchanged, "location")],
        document: document.status,
        listed: listed.map((row) => [row["title"], row["status"]]),
    }).toEqual({
        created: 300,
        host: `${InstallationOrigin.format({ ...SpaceAddress.origin(work.address), name: "tasks" })}.${TEST_UNIVERSE.domains.space}`,
        exchanged: [303, "/board"],
        document: 200,
        listed: [["Write the report", "open"]],
    });
});
