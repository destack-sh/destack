import { installation } from "@destack/stack/object";
import { PUBLISHER } from "@destack/machine/computer/test";
import { join } from "node:path";
import { WebSocketUpgrade } from "@destack/environment";
import { present, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { jsonLines, TerminalFixture } from "../test/terminal.ts";
import type greeterPackage from "../../tests/fixture/greeter/src/package.ts";
import { createClient } from "@destack/object/client";
import { RequestId } from "@destack/sync";

/** The world of every scenario: the example organization publishing the starter template. */
const FIXTURES = { organizations: [PUBLISHER], published: ["starter", "viewer", "greeter"] };

/** How long a poll for a saved change waits on the world's clock: past the 200 ms settle window. */
const SAVE_POLL_MILLISECONDS = 250;

/** The entry module a page's document loads. */
const ENTRY_PATTERN = /<script type="module" src="([^"]+)"><\/script>/u;

/** The path below an origin at which a page loads its development modules. */
const DEVELOPMENT = "/.destack/development";

/** The token Vite's client sends when it opens its hot update socket. */
const TOKEN_PATTERN = /const wsToken = "([^"]+)"/u;

/** A message on Vite's hot update socket, by its type. */
const HotMessage = schema.looseObject({ type: schema.string() });

/** A printed build's state. */
const Progress = schema.looseObject({ state: schema.string() });

/** A printed build's summary. */
const Summary = schema.looseObject({
    space: schema.string(),
    package: schema.looseObject({ name: schema.string() }),
});

/** What `dev --json` prints first: the installation it develops, and where it answers. */
const Development = schema.looseObject({
    id: schema.identifier("installation"),
    space: schema.identifier("space"),
    name: schema.string(),
    url: schema.string(),
});

/** A line `dev --json` prints at a change of the checkout's sync. */
const Sync = schema.object({
    id: schema.identifier("installation"),
    synced: schema.looseObject({
        status: schema.string(),
        reason: schema.string(),
        message: schema.string(),
    }),
});

/** An installation as `installations --json` lists it. */
const Installation = schema.looseObject({
    name: schema.string(),
    version: schema.looseObject({ type: schema.string(), id: schema.string() }).nullable(),
    conditions: schema
        .record(schema.string(), schema.looseObject({ message: schema.string().exactOptional() }))
        .exactOptional(),
});

/** Make the owner's notes package from the starter template in a terminal, pushed by `new`. */
async function notes(terminal: TerminalFixture) {
    // make it in the person's home directory under the owner's handle
    const directory = join(terminal.device.home, "notes");
    const name = `@${terminal.computer.world.owner.handle}/notes`;
    const template = ["--template", "@example/starter"];
    const made = await terminal.printed(["new", name, directory, ...template]);
    expect([made.code, made.error]).toEqual([0, ""]);

    // list the version type and directory of the notes installation
    const versions = async () => {
        const listed = await terminal.printed(["--space", "home", "installations", "--json"]);

        return Installation.array()
            .parse(JSON.parse(listed.output))
            .filter((row) => row.name === "notes")
            .map((row) => row.version?.type ?? null);
    };

    return { directory, name, versions };
}

test("build a checkout's working tree at the commit its push answers, until the build ends", async () => {
    // build the new package's checkout in the owner's home
    const terminal = await TerminalFixture.open({ NO_COLOR: "1" }, [], FIXTURES);
    const { directory, name } = await notes(terminal);
    const built = await terminal.printed(["--space", "home", "build", directory, "--json"]);
    expect([built.code, built.error]).toEqual([0, ""]);

    // show the build's states to its summary
    const lines = built.output.trim().split("\n");
    const summary = Summary.parse(JSON.parse(lines.at(-1) ?? ""));
    const states = lines.slice(0, -1).map((line) => Progress.parse(JSON.parse(line)).state);
    expect([built.code, built.error, states.at(-1), summary.package.name]).toEqual([
        0,
        "",
        "succeeded",
        name,
    ]);
});

test("build an organization's package in a member's own home, its repository at the organization's", async () => {
    // make the organization's widget, whose repository the organization's home keeps
    const terminal = await TerminalFixture.open({ NO_COLOR: "1" }, [], FIXTURES);
    const directory = join(terminal.device.home, "widget");
    const template = ["--template", "@example/starter"];
    const made = await terminal.printed(["new", "@example/widget", directory, ...template]);
    expect([made.code, made.error]).toEqual([0, ""]);

    // build it in the owner's home, which leases the repository at the organization's home
    const built = await terminal.printed(["--space", "home", "build", directory, "--json"]);
    const lines = built.output.trim().split("\n");
    const states = lines.slice(0, -1).map((line) => Progress.parse(JSON.parse(line)).state);
    const summary = Summary.parse(JSON.parse(lines.at(-1) ?? ""));

    // expect it built in the owner's home
    expect([built.code, built.error, states.at(-1), summary.package.name]).toEqual([
        0,
        "",
        "succeeded",
        "@example/widget",
    ]);
});

test("develop a checkout in its own space", async () => {
    // develop the checkout from the home
    const terminal = await TerminalFixture.personal({ NO_COLOR: "1" }, FIXTURES);
    const { directory } = await notes(terminal);
    const job = terminal.start(["--space", "home", "dev", directory, "--json"]);
    await job.waitLines(1);
    const { id, space } = Development.parse(jsonLines(job.output())[0]);
    const first = await terminal.installation(id, (row) => row.version?.type === "build", space);

    // change the package's declaration and wait for the next build
    const { files } = terminal.computer.environment;
    const source = join(directory, "src/package.ts");
    const changed = (await files.readTextFile(source)).replace('color: "cyan"', 'color: "green"');
    await files.writeTextFile(source, changed);
    await terminal.installation(
        id,
        (row) => row.version?.type === "build" && row.version.id !== first.version?.id,
        space,
    );

    // stop, and read the home's installations of the package
    job.interrupt();
    const printed = await job.printed;
    const stopped = await terminal.installation(id, () => true, space);
    const { home } = terminal.computer.world.owner;
    const homed = await (
        await terminal.computer.machine.space(home)
    ).database
        .snapshot()
        .read(installation.table)
        .findMany({ where: { packageId: stopped.packageId } });

    // leave the home without the package, and the installation on the checkout
    expect({
        code: [printed.code, printed.error],
        isOutsideHome: space !== home,
        homed: homed.length,
        selection: stopped.selection.kind,
    }).toEqual({ code: [130, ""], isOutsideHome: true, homed: 0, selection: "checkout" });
});

test("serve a developed view live, sending a hot update at each saved change", async () => {
    // make a package with a view from its template, without dependencies
    const terminal = await TerminalFixture.personal({ NO_COLOR: "1" }, FIXTURES);
    const directory = join(terminal.device.home, "viewer");
    const name = `@${terminal.computer.world.owner.handle}/viewer`;
    const made = await terminal.printed(["new", name, directory, "--template", "@example/viewer"]);
    expect([made.code, made.error]).toEqual([0, ""]);
    await terminal.computer.environment.files.remove(join(directory, "node_modules"), {
        recursive: true,
    });

    // develop it
    const job = terminal.start(["--space", "home", "dev", directory, "--json"]);
    await job.waitLines(1);
    const { id, space, name: installed, url } = Development.parse(jsonLines(job.output())[0]);
    const ready = await terminal.installation(
        id,
        (row) => row.conditions["Ready"]?.status === "true" && row.servedRevision !== null,
        space,
    );

    // open the page as its owner, trading the launch for the origin's cookie
    const listener = terminal.computer.computer;
    const session = await terminal.device.session(terminal.login.id);
    const address = await session.address(await terminal.device.locate(space));
    const launched = await terminal.device
        .lookup(session)
        .open({ space: address, installation: installed, view: "page", path: "/" });
    const traded = await listener.fetch(new Request(launched.url));
    const cookie = present(traded.headers.get("set-cookie"), "the origin's cookie").split(";")[0];
    const fetch = (path: string) =>
        listener.fetch(
            new Request(`${url}${path}`, {
                headers: { cookie: cookie ?? "", "sec-fetch-site": "same-origin" },
            }),
        );

    // load the page and its entry from the development server
    const html = await (await fetch("/")).text();
    const entry = present(
        ENTRY_PATTERN.exec(html)?.[1],
        `the entry of the page: ${html.slice(0, 400)}`,
    );
    const module = await fetch(entry);
    await module.arrayBuffer();

    // load the view's component, as the entry imports it once the browser runs it
    await (await fetch(`${DEVELOPMENT}/src/view/page.tsx`)).arrayBuffer();

    // open the page's hot update socket at its origin with the client's token
    const client = await (await fetch(`${DEVELOPMENT}/@vite/client`)).text();
    const token = present(TOKEN_PATTERN.exec(client)?.[1], "the hot update token");
    const socketUrl = `${url.replace(/^http/u, "ws")}${DEVELOPMENT}/?token=${token}`;
    const host = present(listener.machine.hibernation, "the computer's sockets");
    const open = (request: Request) => {
        // open it as the page's browser does
        const headers = new Headers(request.headers);
        headers.set("cookie", cookie ?? "");
        headers.set("origin", new URL(url).origin);
        headers.set("sec-fetch-site", "same-origin");

        return listener.fetch(new Request(request, { headers }));
    };
    const socket = host.open(open, WebSocketUpgrade.to(socketUrl, ["vite-hmr"]));
    const messages: unknown[] = [];
    const connected = Promise.withResolvers<void>();
    const updated = Promise.withResolvers<void>();
    socket.addEventListener("message", (event) => {
        // keep each message, resolving once connected and at the first update
        const message: unknown = JSON.parse(String(event.data));
        messages.push(message);
        const type = HotMessage.safeParse(message).data?.type;
        if (type === "connected") {
            connected.resolve();
        } else if (type === "update") {
            updated.resolve();
        }
    });
    socket.addEventListener("close", (event) => {
        // fail at once on a socket closing before an update
        const closed = new TypeError(
            `the hot update socket closed with ${event.code} after ${JSON.stringify(messages)}`,
        );
        connected.reject(closed);
        updated.reject(closed);
    });

    // wait for the connection, as Vite sends updates to connected clients alone
    await connected.promise;

    // save the view's file, then read the module the update names
    const { files } = terminal.computer.environment;
    const page = join(directory, "src/view/page.tsx");
    const saved = (await files.readTextFile(page)).replace("<h1>Page</h1>", "<h1>Saved</h1>");
    await files.writeTextFile(page, saved);
    await updated.promise;
    const edited = await (await fetch(`${DEVELOPMENT}/src/view/page.tsx`)).text();
    const after = await terminal.installation(id, () => true, space);
    socket.close();
    job.interrupt();
    await job.printed;

    // expect one update of the edited module, and no new build
    expect({
        entry,
        module: [module.status, module.headers.get("cache-control")],
        types: messages.map((message) => HotMessage.safeParse(message).data?.type),
        isEdited: edited.includes("Saved"),
        build: after.version?.id,
    }).toEqual({
        entry: `${DEVELOPMENT}/@id/virtual:@destack/view/view/page`,
        module: [200, "no-store"],
        types: ["connected", "update"],
        isEdited: true,
        build: ready.version?.id,
    });
});

test("print a failed sync while developing, and its recovery at the next save", async () => {
    // make a package with a view from its template, without dependencies
    const terminal = await TerminalFixture.personal({ NO_COLOR: "1" }, FIXTURES);
    const directory = join(terminal.device.home, "viewer");
    const name = `@${terminal.computer.world.owner.handle}/viewer`;
    const made = await terminal.printed(["new", name, directory, "--template", "@example/viewer"]);
    expect([made.code, made.error]).toEqual([0, ""]);
    const { files } = terminal.computer.environment;
    await files.remove(join(directory, "node_modules"), { recursive: true });

    // develop it until it runs
    const job = terminal.start(["--space", "home", "dev", directory, "--json"]);
    await job.waitLines(1);
    const { id, space } = Development.parse(jsonLines(job.output())[0]);
    await terminal.installation(id, (row) => row.conditions["Ready"]?.status === "true", space);

    // save a declaration that does not parse, then save it as it was
    const view = join(directory, "src/view/view.ts");
    const source = await files.readTextFile(view);
    await files.writeTextFile(view, `${source}export const broken = ;\n`);
    await job.waitOutput((output) => syncsOf(output).length === 1);
    await files.writeTextFile(view, source);
    await job.waitOutput((output) => syncsOf(output).length === 2);
    job.interrupt();
    await job.printed;

    // expect the failure naming the file and position, then the recovery
    const failure = `declaration evaluation of '${name}' is invalid: it failed with 'src/view/view.ts:12:23: Unexpected token'`;
    expect(syncsOf(job.output())).toEqual([
        {
            status: "false",
            reason: "ReconcileError",
            message: `@destack/build INSPECTION_INVALID: ${failure}`,
        },
        { status: "true", reason: "ReconcileSuccess", message: "" },
    ]);
});

test("run a developed workload's saved server code live, recording no build", async () => {
    // make the greeter from its template, without dependencies as a fresh clone has none
    const terminal = await TerminalFixture.personal({ NO_COLOR: "1" }, FIXTURES);
    const directory = join(terminal.device.home, "greeter");
    const { owner } = terminal.computer.world;
    const made = await terminal.printed([
        "new",
        `@${owner.handle}/greeter`,
        directory,
        "--template",
        "@example/greeter",
    ]);
    expect([made.code, made.error]).toEqual([0, ""]);
    const { files } = terminal.computer.environment;
    await files.remove(join(directory, "node_modules"), { recursive: true });

    // develop it until its workloads run
    const job = terminal.start(["--space", "home", "dev", directory, "--json"]);
    await job.waitLines(1);
    const { id, space } = Development.parse(jsonLines(job.output())[0]);
    const ready = await terminal.installation(
        id,
        (row) => row.conditions["Ready"]?.status === "true",
        space,
    );

    // call a greeting as the owner through the package's own client
    const imported: unknown = await import(join(directory, "src/package.ts"));
    if (!isGreeterModule(imported)) {
        throw new TypeError("the greeter's package module exports no package");
    }
    const greeter = imported.default;
    const { device } = terminal;
    const session = await device.session(terminal.login.id);
    const client = createClient(
        greeter,
        session.endpoint(greeter.id, await device.locate(space)),
        device.environment,
    );
    const request = () => RequestId.create(device.environment);
    const created = await client.greeting.create({ spaceId: space, requestId: request() });
    const say = () => client.greeting.say({ spaceId: space, id: created.id, requestId: request() });
    const before = await say();

    // save new words, then call until the workload answers them
    const words = join(directory, "src/words.ts");
    await files.writeTextFile(words, (await files.readTextFile(words)).replace("hello", "saved"));
    let after = before;
    while (after !== "saved") {
        // let the world's clock pass the watcher's settle window, which back-to-back calls never do
        await terminal.computer.world.simulation.sleep(SAVE_POLL_MILLISECONDS);
        after = await say();
    }
    const settled = await terminal.installation(id, () => true, space);
    job.interrupt();
    await job.printed;

    // expect the saved words from the same build, as the workload loads its modules live
    expect({ before, after, build: settled.version?.id }).toEqual({
        before: "hello",
        after: "saved",
        build: ready.version?.id,
    });
});

/** Read the syncs `dev --json` printed: each status, reason and message of the checkout. */
function syncsOf(output: string): unknown[] {
    return jsonLines(output).flatMap((line) => {
        const parsed = Sync.safeParse(line);

        // keep each condition's status, reason and message
        if (!parsed.success) {
            return [];
        }
        const { status, reason, message } = parsed.data.synced;

        return [{ status, reason, message }];
    });
}

/** Report whether a module exports the greeter's package as its default. */
function isGreeterModule(value: unknown): value is { readonly default: typeof greeterPackage } {
    return typeof value === "object" && value !== null && "default" in value;
}
