import { HOME_INSTALLATION } from "@destack/account/object";
import { OWNER_EMAIL } from "../computer/test/index.ts";
import { TEST_UNIVERSE } from "@destack/universe/test";
import { WebSocketUpgrade } from "@destack/environment";
import { InstallationOrigin, SpaceAddress } from "@destack/account/address";
import * as installationObject from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { ObjectStorePath, PackageMount, ScopePath, SpaceMount } from "@destack/object";
import { ObjectConnection } from "@destack/object/client";
import { nth, present, schema } from "@destack/schema";
import { expect, refusal, test, vi } from "@destack/test";
import { ViewAddress } from "@destack/view/declare";
import {
    note,
    tasks,
    task,
    tasksPackage,
    delegatedTasksPackage,
    notesBuild,
    tasksBuild,
    openHome,
    openSecond,
    openWork,
    install,
    installTasks,
    openPage,
    header,
    TestHome,
    originOf,
    launch,
} from "./test/origin.ts";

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
    const sockets = present(computer.computer.machine.hibernation, "the computer's sockets");
    const send = (request: Request) => {
        const headers = new Headers(request.headers);
        headers.set("origin", host);

        return listener.fetch(new Request(request, { headers }));
    };
    const mounted = ObjectConnection.open({
        scope: spaceId,
        url: ObjectConnection.url(`${origin}${ScopePath.of(spaceId)}`),
        websocket: (url, protocols) => sockets.open(send, WebSocketUpgrade.to(url, protocols)),
        authorize: async (request) => {
            const headers = new Headers(request.headers);
            headers.set("authorization", `Bearer ${session}`);

            return new Request(request, { headers });
        },
        environment: device.environment,
    });
    await mounted.run(note, "create", { slug: "groceries", title: "Groceries" });
    const listed = (await mounted.list(note)).map((row) => row["title"]);

    expect({
        preflight: [
            preflight.status,
            preflight.headers.get("access-control-allow-origin"),
            preflight.headers.get("access-control-allow-methods"),
            preflight.headers.get("access-control-allow-headers"),
            preflight.headers.get("access-control-max-age"),
        ],
        listed,
    }).toEqual({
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
    const read = async () => ({
        page: await installationsOf(page.connect(second.spaceId)),
        machine: await installationsOf(
            await machine.connection(installationPackage, second.spaceId),
        ),
    });
    const forward = vi.spyOn(present(machine.bridge, "the machine's bridge"), "forward");
    const own = await read();

    // read them again once another object serves the second space, as on Workers
    vi.spyOn(machine.storage, "isLocal").mockImplementation((space) => space === home.spaceId);
    const other = await read();

    // expect the same rows, the page's socket forwarded to the machine's origin the second time alone
    const target = new URL(
        `${SpaceMount.path(second.spaceId)}${PackageMount.path(installationPackage.id)}${ObjectStorePath.connect}`,
        machine.origin,
    );
    target.searchParams.set("scope", second.spaceId);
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

    expect({
        host: new URL(launched.url).host,
        exchanged: [exchanged.status, header(exchanged, "location")],
        document: document.status,
        listed: listed.map((row) => [row["title"], row["status"]]),
    }).toEqual({
        host: `${InstallationOrigin.format({ ...SpaceAddress.origin(work.address), name: "tasks" })}.${TEST_UNIVERSE.domains.space}`,
        exchanged: [303, "/board"],
        document: 200,
        listed: [["Write the report", "open"]],
    });
});
