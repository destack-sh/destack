import { templatesHome } from "../test/home.ts";
import { installation } from "@destack/installation/object";
import * as accountObject from "@destack/account/object";
import { SpaceAddress } from "@destack/account/address";
import { APPROVING } from "@destack/account/test";
import { Location } from "@destack/object";
import { join } from "node:path";
import { WebSocketUpgrade } from "@destack/environment";
import { type Identifier, present, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { jsonLines, TestCli } from "../test/cli.ts";
import greeterPackage from "../../tests/fixture/greeter/src/package.ts";
import { ObjectCollection } from "@destack/object/client";
import { ViewAddress } from "@destack/view/declare";
import { TestWorld } from "@destack/machine/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/server";

/** The entry module a page's document loads. */
const ENTRY_PATTERN = /<script type="module" src="([^"]+)" async><\/script>/u;

/** The path below an origin at which a page loads its development modules. */
const DEVELOPMENT = "/.destack/development";

/** The token Vite's client sends when it opens its hot update socket. */
const TOKEN_PATTERN = /const wsToken = "([^"]+)"/u;

/** The heading a page's server render writes, with any hydration attributes. */
const HEADING_PATTERN = /<h1[^>]*>([^<]*)<\/h1>/u;

/** A message on Vite's hot update socket. */
const HotMessage = schema.looseObject({
    /** The message's kind, such as `update` or `full-reload`. */
    type: schema.string(),
    /** The modules an update replaces. */
    updates: schema.array(schema.looseObject({ path: schema.string() })).exactOptional(),
    /** The page a reload applies to, `*` for every page. */
    path: schema.string().exactOptional(),
    /** The file whose change made the server reload the page. */
    triggeredBy: schema.string().exactOptional(),
    /** Whether a reload applies only to a client that fell back from bundled modules. */
    ifFallback: schema.boolean().exactOptional(),
});

/** What `dev --json` prints: the installation it develops, where it answers, and its checkout. */
const Development = schema.looseObject({
    id: schema.identifier("installation"),
    space: schema.identifier("space"),
    name: schema.string(),
    url: schema.string(),
    checkout: schema.identifier("checkout"),
    machine: schema.identifier("machine"),
});

test("serve views live", async () => {
    // make a package with a view from its template, without dependencies
    const world = await TestWorld.open(templatesHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.open("laptop"), world.owner, { NO_COLOR: "1" });
    const directory = join(terminal.device.home, "viewer");
    const name = `@${terminal.computer.world.owner.handle}/viewer`;
    const made = await terminal.run(["new", name, directory, "--template", "@example/viewer"]);
    expect([made.code, made.error]).toEqual([0, ""]);
    await terminal.computer.environment.files.remove(join(directory, "node_modules"), {
        recursive: true,
    });

    // develop it
    const developed = await terminal.run(["dev", directory, "--json"]);
    expect([developed.code, developed.error]).toEqual([0, ""]);
    const { id, space, name: installed, url } = Development.parse(jsonLines(developed.output)[0]);
    const ready = await terminal.installation(
        id,
        (row) => installation.progress(row) === "current" && row.current !== null,
        space,
    );

    // open the page as its owner, trading the launch for the origin's cookie
    const listener = terminal.computer.computer;
    const session = await terminal.device.session(terminal.login.id);
    const locate = (spaceId: Identifier<"space">) => terminal.device.locate(spaceId);
    const place = await locate(space);
    const spaced = Location.of(accountObject.PlacementEndpoint.space(place));
    const address = SpaceAddress.parse(await session.address(spaced, undefined, locate));
    const opened = ViewAddress.of({ space: address, installation: installed, path: "/" });
    const located = await session.resolve(opened, undefined, locate);
    const launched = await terminal.device.launch(session, located, [], APPROVING);
    const exchanged = await listener.fetch(new Request(launched.url));
    const cookie = present(exchanged.headers.get("set-cookie"), "the origin's cookie").split(
        ";",
    )[0];
    const fetch = (path: string) =>
        listener.fetch(
            new Request(`${url}${path}`, {
                headers: { cookie: cookie ?? "", "sec-fetch-site": "same-origin" },
            }),
        );

    // load the page, rendered on the server, and its entry from the development server
    const html = await (await fetch("/")).text();
    const heading = (path: string) =>
        fetch(path).then(async (answer) => HEADING_PATTERN.exec(await answer.text())?.[1]);
    const reload = (path: string, expected: string) =>
        terminal.computer.world.simulation.until(async () => (await heading(path)) === expected);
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

    // save the view's file as editors do, writing a copy and moving it in place
    const { files } = terminal.computer.environment;
    const page = join(directory, "src/view/page.tsx");
    const saved = (await files.readTextFile(page)).replace("<h1>Page</h1>", "<h1>Saved</h1>");
    await files.writeTextFile(`${page}.saving`, saved);
    await files.rename(`${page}.saving`, page);

    // read the module the update names
    await updated.promise;
    const edited = await (await fetch(`${DEVELOPMENT}/src/view/page.tsx`)).text();
    socket.close();

    // read the static page live, and where its directory's name moved
    const about = await heading("/about/");
    const moved = await fetch("/about");
    await moved.arrayBuffer();

    // save the static page and add a page, then reload each until the server renders the saved heading
    const site = join(directory, "src/view/site.tsx");
    const written = (await files.readTextFile(site)).replace("<h1>About</h1>", "<h1>Moved</h1>");
    await files.writeTextFile(site, written);
    await files.writeTextFile(
        join(directory, "src/view/pages.ts"),
        'export const paths = ["/about/", "/contact/"];\n',
    );
    await reload("/about/", "Moved");
    await reload("/contact/", "Moved");
    const contact = await heading("/contact/");
    const after = await terminal.installation(id, () => true, space);

    // expect the shell and edited module on the dynamic view, live renders on static pages, one HMR update, and no new build
    expect({
        site: [about, moved.status, moved.headers.get("location"), contact],
        entry,
        module: [module.status, module.headers.get("cache-control")],
        messages: messages.map((message) => {
            const { type, updates = [], path, triggeredBy, ifFallback } = HotMessage.parse(message);

            return [type, ...updates.map((update) => update.path), path, triggeredBy, ifFallback];
        }),
        isEdited: edited.includes("Saved"),
        build: after.version?.id,
    }).toEqual({
        site: ["About", 307, "/about/", "Moved"],
        entry: `${DEVELOPMENT}/@id/virtual:@destack/view/view/page`,
        module: [200, "no-store"],
        messages: [
            ["connected", undefined, undefined, undefined],
            ["update", "/src/view/page.tsx", undefined, undefined, undefined],
        ],
        isEdited: true,
        build: ready.version?.id,
    });
});

test("run server code live", async () => {
    // make the greeter from its template, without dependencies as a fresh clone has none
    const world = await TestWorld.open(templatesHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.open("laptop"), world.owner, { NO_COLOR: "1" });
    const directory = join(terminal.device.home, "greeter");
    const { owner } = terminal.computer.world;
    const made = await terminal.run([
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
    const developed = await terminal.run(["dev", directory, "--json"]);
    expect([developed.code, developed.error]).toEqual([0, ""]);
    const { id, space } = Development.parse(jsonLines(developed.output)[0]);
    const ready = await terminal.installation(
        id,
        (row) => installation.progress(row) === "current",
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
    const client = ObjectCollection.http(
        greeter,
        session.endpoint(greeter.id, await device.host({ space })),
        device.environment,
    );
    const created = await client.greeting.create({ spaceId: space });
    const say = () => client.greeting.say({ spaceId: space, id: created.id });
    const before = await say();

    // save new words, then call until the workload answers them
    const words = join(directory, "src/words.ts");
    await files.writeTextFile(words, (await files.readTextFile(words)).replace("hello", "saved"));
    let after = before;
    await terminal.computer.world.simulation.until(async () => (after = await say()) === "saved");
    const saved = await terminal.installation(id, () => true, space);

    // expect the saved words from the same build, as the workload loads its modules live
    expect({ before, after, build: saved.version?.id }).toEqual({
        before: "hello",
        after: "saved",
        build: ready.version?.id,
    });
});

/** Report whether a module exports the greeter's package as its default. */
function isGreeterModule(value: unknown): value is { readonly default: typeof greeterPackage } {
    return typeof value === "object" && value !== null && "default" in value;
}
