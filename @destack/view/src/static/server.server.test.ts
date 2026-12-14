import { ViewMount } from "../page/context.ts";
import { captureLoggedErrors } from "../test/server.ts";
import { expect, onTestFinished, refusal, test, vi } from "@destack/test";
import { RENDER_DEADLINE } from "../declare/render.ts";
import type { JSX } from "@solidjs/web";
import { abortable, type Environment } from "@destack/environment";
import { SimulatedClock } from "@destack/environment/simulation";
import { testHost } from "@destack/test/host";
import { LineExporter } from "@destack/environment/line";
import { t } from "@destack/locale";
import { PackageId, PackageVersion } from "@destack/package";
import { Digest, present, schema } from "@destack/schema";
import { ViewContext } from "../declare/context.ts";
import { defineScreen, defineView } from "../declare/view.ts";
import { none, principal } from "@destack/access";
import {
    defineObject,
    device,
    field,
    ObjectError,
    ObjectType,
    type ObjectView,
} from "@destack/object";
import { Scope } from "@destack/sync";
import { firstOnServer } from "../scope/query.ts";
import { useActionContext, useClient, useQuery } from "../scope/index.ts";
import { useMount } from "../page/context.ts";
import { createMemo } from "../solid/reactive.ts";
import { connectBunSqlite } from "@destack/db/bun";
import { type ObjectReplica, ObjectConnection, ObjectRemote } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { Outlet, Redirect } from "../location/index.ts";
import { Loading } from "../solid/loading.ts";
import { createComponent, httpStatus } from "../solid/component.ts";
import { Site } from "../declare/site.ts";
import { siteEndpoints } from "./metadata/index.ts";
import { ViewServer } from "./server.ts";
import { ViewError } from "../error/error.ts";

/** Where a redirected visitor signs in. */
const SIGN_IN = "https://destack.example/sign-in";
/** The package of the served view. */
const tasks = PackageVersion.parse({
    id: PackageId.parse("package-01a0c80b-614e-739e-a21a-66fd749e17ca"),
    name: "@example/tasks",
    version: "2026.11.0",
});

/** The cards the served view lists. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`Cards`,
        fields: { title: field.string() },
        access: { permissions: { read: none() } },
    },
    () => ({}),
    { package: tasks },
);

/** The notes a replica opens instead of the cards. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`Notes`,
        fields: { text: field.string() },
        access: { permissions: { read: none() } },
    },
    () => ({}),
    { package: tasks },
);

/** The drafts a device keeps of its cards, in no server's store. */
const draft = defineObject(
    {
        name: "draft",
        plural: "drafts",
        title: t`Drafts`,
        scope: device,
        storage: "local",
        fields: { title: field.string() },
        access: { permissions: { read: none() } },
    },
    () => ({}),
    { package: tasks },
);

/** The device keeping the drafts. */
const DEVICE = principal.device.reference(
    Scope.universe.id,
    "device-01a0c80b-614e-739e-a21a-66fd749e17ce",
);

/** What the host gives the served view: Tasks in Ada's home, for an anonymous visitor. */
const CONTEXT = ViewContext.parse({
    installation: "installation-01996ab0-0000-7000-8000-00000000f009",
    space: "space-01996ab0-0000-7000-8000-00000000f005",
    account: "account-01996ab0-0000-7000-8000-00000000f006",
    address: "@example",
    view: "tasks",
    objects: {},
    build: Digest.parse("a".repeat(64)),
    base: "",
    user: { packageId: tasks.id, type: "anonymous", scope: "universe", id: "anonymous" },
    universe: "https://destack.example",
    catalogs: [],
    locale: "en",
    timeZone: "UTC",
});

/** The pages of the served site. */
const PATHS = ["/", "/about/"];

/** A static site of two pages, a not-found page and a sitemap. */
const site = defineView(
    {
        name: "site",
        title: t`Site`,
        screens: [
            defineScreen("/", { component: async () => ({ default: () => "Home" }) }),
            defineScreen("/about", { component: async () => ({ default: () => "About" }) }),
            defineScreen("/*path", {
                parameters: { path: schema.string() },
                component: async () => ({
                    default: () => {
                        httpStatus(404);

                        return "Missing";
                    },
                }),
            }),
        ],
        component: async () => ({
            default: (): JSX.Element => createComponent(Outlet, { view: site }),
        }),
        render: {
            mode: "static",
            origin: "https://example.test",
            pages: async () => ({
                paths: PATHS,
                notFound: "/missing",
                endpoints: siteEndpoints({ sitemap: PATHS }),
            }),
        },
    },
    { package: tasks },
);

test("serve a site's paths as prerendered", async () => {
    // render each route as the build prerenders it
    const server = await ViewServer.open(site, { actions: [], icons: [] }, testHost(), []);
    const head = { script: "/view.js", stylesheets: [], preloads: [] };
    const routes = Site.routes("https://example.test", await server.routes());
    const prerendered = new Map(
        await Promise.all(
            routes.map(async (route) => {
                const answer = await read(await server.respond(new Request(route.url), head, null));

                return [route.path, answer] as const;
            }),
        ),
    );

    // serve paths as a visitor asks for them, at the installation's origin
    const paths = ["/", "/about/", "/about", "/about/index.html", "/sitemap.xml", "/nowhere"];
    const served = await Promise.all(
        paths.map(async (path) =>
            read(await server.serve(new Request(`https://site.space.example${path}`), head)),
        ),
    );

    // answer each path with its route's prerendered page, a move, or the not-found page
    const moved = { status: 307, location: "/about/", body: "" };
    expect(served).toEqual([
        prerendered.get("index.html"),
        prerendered.get("about/index.html"),
        moved,
        moved,
        prerendered.get("sitemap.xml"),
        prerendered.get("404.html"),
    ]);
    expect([...prerendered.values()].map((answer) => answer.status)).toEqual([200, 200, 404, 200]);
});

test("prerender cross-origin links", async () => {
    // serve a page of Tasks
    const view = defineView(
        { name: "tasks", title: t`Tasks`, component: async () => ({ default: () => "Tasks" }) },
        { package: tasks },
    );
    const server = await ViewServer.open(view, { actions: [], icons: [] }, testHost(), []);
    const response = await server.respond(
        new Request("https://tasks--home--ada.space.example/tasks"),
        { script: "/view.js", stylesheets: [], preloads: [], context: CONTEXT },
        null,
    );

    // read the speculation rule the page's head links: links below the page's domain, but its own origin's
    const html = await response.text();
    const rules = /<script type="speculationrules">(.*?)<\/script>/u.exec(html)?.[1];
    expect(JSON.parse(present(rules, "the page's speculation rules"))).toEqual({
        prerender: [
            {
                source: "document",
                where: {
                    and: [
                        { href_matches: "https://*.space.example/*" },
                        { not: { href_matches: "/*" } },
                    ],
                },
                eagerness: "moderate",
            },
        ],
    });
});

test("fail on refused scopes", async () => {
    // render cards of a scope that refuses to open
    const reported = captureReports();
    const contained = captureLoggedErrors();
    const refused = new TypeError("scope 'space-home' is unreachable");
    const failing: Promise<never> = Promise.reject(refused);
    failing.catch(() => undefined);
    const response = await renderTasks(Cards, testHost(), () => failing);
    const html = await response.text();

    // expect the refusal
    const failure = `[SSR_RENDER_ERROR_CONTAINED] Render error caught by <Errored>: TypeError: scope 'space-home' is unreachable`;
    expect([html.endsWith("</html>"), reported, contained]).toEqual([true, [refused], [failure]]);
});

test("show a declared refusal as its state", async () => {
    // render cards of a scope that refuses a visitor, keeping the lines the host logs
    const reported = captureReports();
    const contained = captureLoggedErrors();
    const host = testHost();
    const lines: string[] = [];
    const exporter = new LineExporter((line) => lines.push(line), {
        level: "info",
        format: "line",
    });
    const telemetry = exporter.telemetry(host.clock, host.telemetry.context);
    const refused = ViewError.of(
        "SCOPE_UNAUTHENTICATED",
        "authentication required: a visitor cannot open 'space'",
    );
    const failing: Promise<never> = Promise.reject(refused);
    failing.catch(() => undefined);
    const response = await renderTasks(Cards, { ...host, telemetry }, () => failing);
    const html = await response.text();

    // expect a sign-in page
    const logged = lines.map((line) => line.split(/\s+/u).slice(1, 5));
    const failure =
        "[SSR_RENDER_ERROR_CONTAINED] Render error caught by <Errored>: FamilyError: authentication required: a visitor cannot open 'space'";
    expect([/<h1[^>]*>([^<]*)<\/h1>/u.exec(html)?.[1], logged, reported, contained]).toEqual([
        "Sign in to continue",
        [
            [
                "INFO",
                "exception",
                "error.type=UNAUTHORIZED",
                "destack.error.reason=SCOPE_UNAUTHENTICATED",
            ],
        ],
        [],
        [failure],
    ]);
});

test("fail at the render deadline", async () => {
    // render cards of a scope that opens only once its open aborts, on a clock the test moves
    const reported = captureReports();
    const contained = captureLoggedErrors();
    const clock = new SimulatedClock(0);
    const response = await renderTasks(
        Cards,
        { ...testHost(), clock },
        async (_scope, signal) =>
            await abortable(Promise.withResolvers<never>().promise, signal, () => signal.reason),
    );

    // pass the deadline after the shell
    clock.advance(5000);
    const html = await response.text();
    const tail = html.slice(html.indexOf("</html>") + "</html>".length);
    expect([
        tail.replaceAll(/<template[^>]*>.*?<\/template>|<script>.*?<\/script>/gsu, ""),
        reported.map(String),
        contained,
    ]).toEqual([
        "",
        [
            "FamilyError: render of view 'tasks' is unavailable: has not ended within 5000 ms",
            "FamilyError: render of view 'tasks' is unavailable: its replica of 'card' is not open after 5000 ms",
            "FamilyError: render of view 'tasks' is unavailable: its query of 'card' is not ready after 5000 ms",
        ],
        [],
    ]);
});

test("fail a render that passes its deadline before its shell", async () => {
    // render for a person whose settings never open, which the page's shell waits for
    const reported = captureReports();
    const clock = new SimulatedClock(0);
    const person = {
        ...CONTEXT,
        user: principal.user.reference(
            Scope.universe.id,
            "user-01996ab0-0000-7000-8000-00000000ada0",
        ),
    };
    const responded = renderTasks(
        Cards,
        { ...testHost(), clock },
        async (_scope, signal) =>
            await abortable(Promise.withResolvers<never>().promise, signal, () => signal.reason),
        new Map(),
        () => {},
        person,
    );

    // pass the deadline once the render waits for it
    await vi.waitFor(() => expect(clock.next).toBe(RENDER_DEADLINE));
    clock.advance(RENDER_DEADLINE);

    // expect the deadline as the failure, after each setting it waited for
    const expired = "render of view 'tasks' is unavailable: has not ended within 5000 ms";
    const settings = [
        "theme",
        "appearance",
        "accent",
        "contrast",
        "density",
        "motion",
        "textSize",
        "typeface",
        "keybindings",
        "palette.sources",
    ];
    expect([await refusal(responded), reported.map(String)]).toEqual([
        ["SERVICE_UNAVAILABLE", "RENDER_UNAVAILABLE", expired],
        [
            `FamilyError: ${expired}`,
            ...settings.map(
                (name) =>
                    `FamilyError: render of view 'tasks' is unavailable: its setting '${name}' is not ready after 5000 ms`,
            ),
        ],
    ]);
});

test("end a render its reader cancels before closing its scopes", async () => {
    // render cards of a scope whose open waits until the render's lifetime ends
    const reported = captureReports();
    const contained = captureLoggedErrors();
    const events: string[] = [];
    const closed = Promise.withResolvers<void>();
    const response = await renderTasks(
        Cards,
        testHost(),
        async (_scope, signal) =>
            await abortable(Promise.withResolvers<never>().promise, signal, () => {
                events.push(`read stopped: ${String(signal.reason)}`);

                return signal.reason;
            }),
        new Map(),
        () => {
            events.push("closed");
            closed.resolve();
        },
    );

    // read the shell, then cancel and wait until the scopes close
    const reader = present(response.body, "the page's body").getReader();
    await reader.read();
    await reader.cancel("navigated away");
    await closed.promise;

    // expect both reads stopped quietly
    const stopped = "read stopped: navigated away";
    const failure = "[SSR_RENDER_ERROR_CONTAINED] Render error caught by <Errored>: navigated away";
    expect([events, reported, contained]).toEqual([[stopped, stopped, "closed"], [], [failure]]);
});

test("report waiting queries", async () => {
    // open the scope on a client whose store never answers, so its rows never come
    const reported = captureReports();
    const contained = captureLoggedErrors();
    const clock = new SimulatedClock(0);
    const environment = { ...testHost(), clock };
    const objects = ObjectType.keyed([card]);
    const database = await connectBunSqlite(":memory:", DeviceReplica.tables(objects), {
        environment,
    });
    const remote = ObjectConnection.open({
        scope: CONTEXT.space,
        locate: () => Promise.withResolvers<string>().promise,
        environment,
    });
    await using opened = new AsyncDisposableStack();
    await DeviceReplica.migrate(database, CONTEXT.space, objects);
    const client = await DeviceReplica.start(
        { database, objects, scope: CONTEXT.space, caller: CONTEXT.user, environment, remote },
        opened,
    );
    const response = await renderTasks(Cards, environment, () => Promise.resolve(client));

    // pass the deadline
    clock.advance(5000);
    await response.text();
    expect([reported.map(String), contained]).toEqual([
        [
            "FamilyError: render of view 'tasks' is unavailable: has not ended within 5000 ms",
            "FamilyError: render of view 'tasks' is unavailable: its query of 'card' is not ready after 5000 ms",
        ],
        [],
    ]);
});

test("stop a query's waiting read quietly when the reader cancels", async () => {
    // open the scope on a silent store
    const reported = captureReports();
    const contained = captureLoggedErrors();
    const objects = ObjectType.keyed([card]);
    const environment = testHost();
    const database = await connectBunSqlite(":memory:", DeviceReplica.tables(objects), {
        environment,
    });
    const remote = ObjectConnection.open({
        scope: CONTEXT.space,
        locate: () => Promise.withResolvers<string>().promise,
        environment,
    });
    await using opened = new AsyncDisposableStack();
    await DeviceReplica.migrate(database, CONTEXT.space, objects);
    const client = await DeviceReplica.start(
        { database, objects, scope: CONTEXT.space, caller: CONTEXT.user, environment, remote },
        opened,
    );
    const closed = Promise.withResolvers<void>();
    const response = await renderTasks(
        Cards,
        environment,
        () => Promise.resolve(client),
        new Map(),
        () => closed.resolve(),
    );

    // read the shell, then cancel and wait until the scopes close
    const reader = present(response.body, "the page's body").getReader();
    await reader.read();
    await reader.cancel("navigated away");
    await closed.promise;

    // expect the canceled read quiet
    const failure = "[SSR_RENDER_ERROR_CONTAINED] Render error caught by <Errored>: navigated away";
    expect([reported.map(String), contained]).toEqual([[], [failure]]);
});

test("keep a waiting query read when its boundary renders again", async () => {
    // open the scope on a silent store
    const reported = captureReports();
    const contained = captureLoggedErrors();
    const clock = new SimulatedClock(0);
    const environment = { ...testHost(), clock };
    const objects = ObjectType.keyed([card]);
    const database = await connectBunSqlite(":memory:", DeviceReplica.tables(objects), {
        environment,
    });
    const remote = ObjectConnection.open({
        scope: CONTEXT.space,
        locate: () => Promise.withResolvers<string>().promise,
        environment,
    });
    await using opened = new AsyncDisposableStack();
    await DeviceReplica.migrate(database, CONTEXT.space, objects);
    const client = await DeviceReplica.start(
        { database, objects, scope: CONTEXT.space, caller: CONTEXT.user, environment, remote },
        opened,
    );

    // render the counter again mid-read, then pass the deadline
    const response = await renderTasks(Retried, environment, () => Promise.resolve(client));
    clock.advance(5000);
    await response.text();

    // expect one report per waiting read
    expect([reported.map(String), contained]).toEqual([
        [
            "FamilyError: render of view 'tasks' is unavailable: has not ended within 5000 ms",
            "FamilyError: render of view 'tasks' is unavailable: its query of 'card' is not ready after 5000 ms",
        ],
        [],
    ]);
});

test("name a pending read at the render deadline", async () => {
    // render a setting whose first value never comes, on a clock the test moves
    const reported = captureReports();
    const contained = captureLoggedErrors();
    const clock = new SimulatedClock(0);
    const response = await renderTasks(Waiting, { ...testHost(), clock }, unreachable);

    // pass the deadline
    clock.advance(5000);
    await response.text();
    expect([reported.map(String), contained]).toEqual([
        [
            "FamilyError: render of view 'tasks' is unavailable: has not ended within 5000 ms",
            "FamilyError: render of view 'tasks' is unavailable: its setting 'theme' is not ready after 5000 ms",
        ],
        [],
    ]);
});

test("redirect before the page streams", async () => {
    // render a page that sends its visitor to sign in
    const reported = captureReports();
    const response = await renderTasks(
        () => createComponent(Redirect, { href: SIGN_IN }),
        testHost(),
        unreachable,
    );

    // expect the redirect in place of the page, with nothing reported
    expect([
        response.status,
        response.headers.get("location"),
        await response.text(),
        reported,
    ]).toEqual([303, SIGN_IN, "", []]);
});

test("redirect from a page that streamed its shell", async () => {
    // render a page whose read sends its visitor to sign in once it settles, after the shell
    const reported = captureReports();
    const settled = Promise.withResolvers<string>();
    const response = await renderTasks(
        () =>
            createComponent(Loading, {
                fallback: "loading",
                get children() {
                    return createComponent(Redirecting, { target: settled.promise });
                },
            }),
        testHost(),
        unreachable,
    );
    settled.resolve(SIGN_IN);

    // expect the page without a location, which the browser loads once hydrated, with nothing reported
    await response.text();
    expect([response.status, response.headers.get("location"), reported]).toEqual([200, null, []]);
});

test("run a render's actions for the mount's person in its space", async () => {
    // render where the page's actions run
    const reported = captureReports();
    const response = await renderTasks(Acting, testHost(), unreachable);

    // the page ends acting for the context's visitor in its space, with nothing reported
    const html = await response.text();
    expect([/\[acting [^\]]*\]/u.exec(html)?.[0], reported]).toEqual([
        "[acting for anonymous in space-01996ab0-0000-7000-8000-00000000f005]",
        [],
    ]);
});

test("refuse a mount read on a page without one", async () => {
    // serve the cards and where actions run without a mount
    const reported = captureReports();
    const contained = captureLoggedErrors();
    const view = defineView(
        {
            name: "tasks",
            title: t`Tasks`,
            objects: [card],
            component: async () => ({ default: Unmounted }),
        },
        { package: tasks },
    );
    const server = await ViewServer.open(view, { actions: [], icons: [] }, testHost(), []);
    const response = await server.respond(
        new Request("https://tasks--home--ada.space.example/tasks"),
        { script: "/view.js", stylesheets: [], preloads: [], context: CONTEXT },
        null,
    );

    // end the page at once, with the read's error contained
    await response.text();
    expect([reported.map(String), contained]).toEqual([
        [],
        [
            "[SSR_RENDER_ERROR_CONTAINED] Render error caught by <Errored>: FamilyError: view is invalid: reads a mount on a page without one",
        ],
    ]);
});

test("show a type the home does not describe as not found", async () => {
    // open the space with notes alone, at a home that describes no cards, keeping the lines the host logs
    const reported = captureReports();
    const contained = captureLoggedErrors();
    const host = testHost();
    const lines: string[] = [];
    const exporter = new LineExporter((line) => lines.push(line), {
        level: "info",
        format: "line",
    });
    const telemetry = exporter.telemetry(host.clock, host.telemetry.context);
    const objects = ObjectType.keyed([note]);
    const database = await connectBunSqlite(":memory:", DeviceReplica.tables(objects), {
        environment: host,
    });
    await DeviceReplica.migrate(database, CONTEXT.space, objects);
    const client = await DeviceReplica.open({
        database,
        objects,
        scope: CONTEXT.space,
        caller: CONTEXT.user,
        environment: host,
        remote: ObjectRemote.local(() =>
            ObjectError.of("TYPE_NOT_FOUND", "object type card of 'tasks' not found"),
        ),
    });
    onTestFinished(() => client.$close());
    const response = await renderTasks(
        Cards,
        { ...host, telemetry },
        unreachable,
        new Map([[CONTEXT.space, client]]),
    );
    const html = await response.text();

    // expect the refusal page
    const logged = lines.map((line) => line.split(/\s+/u).slice(1, 5));
    const failure =
        "[SSR_RENDER_ERROR_CONTAINED] Render error caught by <Errored>: FamilyError: object type card of 'tasks' not found";
    expect([/<h1[^>]*>([^<]*)<\/h1>/u.exec(html)?.[1], logged, reported, contained]).toEqual([
        "Nothing here",
        [["INFO", "exception", "error.type=NOT_FOUND", "destack.error.reason=TYPE_NOT_FOUND"]],
        [],
        [failure],
    ]);
});

test("send a query's groups and totals to the page", async () => {
    // open the device with its drafts on a replica calling no server
    const reported = captureReports();
    const environment = testHost();
    const objects = ObjectType.keyed([draft]);
    const database = await connectBunSqlite(":memory:", DeviceReplica.tables(objects), {
        environment,
    });
    await DeviceReplica.migrate(database, DEVICE.id, objects);
    const client = await DeviceReplica.open({
        environment,
        database,
        objects,
        scope: DEVICE.id,
        caller: DEVICE,
        device: DEVICE,
        remote: ObjectRemote.local(() => new TypeError("the drafts call no server")),
    });
    onTestFinished(async () => {
        await client.$close();
        await database.close();
    });

    // render the drafts' groups and totals
    const response = await renderTasks(
        Grouped,
        environment,
        unreachable,
        new Map([[DEVICE.id, client]]),
    );
    const html = await response.text();

    // expect the one group and the one level of totals on the page, with nothing reported
    expect([/\[[^\]]* groups[^\]]*\]/u.exec(html)?.[0], reported]).toEqual([
        "[1 groups, 1 levels of totals]",
        [],
    ]);
});

test("state the type of a value the page cannot take", async () => {
    // render a memo whose value is an object of a class
    const reported = captureReports();
    const rendering = renderTasks(Unsent, testHost(), unreachable);

    // fail the render before its shell, the type stated
    await expect(rendering).rejects.toThrow(
        new TypeError(
            "render of view 'tasks' is invalid: a value of type Parcel does not serialize for its page",
        ),
    );
    expect(reported.map(String)).toEqual([
        "TypeError: render of view 'tasks' is invalid: a value of type Parcel does not serialize for its page",
    ]);
});

/** Collect what the code under test reports instead of failing the run with it. */
function captureReports(): unknown[] {
    const reported: unknown[] = [];
    const report = vi.spyOn(globalThis, "reportError").mockImplementation((error) => {
        reported.push(error);
    });
    onTestFinished(() => report.mockRestore());

    return reported;
}

/** Show a label, then count the cards, under one boundary. */
function Retried(): JSX.Element {
    const label = createMemo(async () => await Promise.resolve("counted"));

    return createComponent(Loading, {
        fallback: "loading",
        get children() {
            return [label(), createComponent(Counted, {})];
        },
    });
}

/** Count the cards next to a late label. */
function Counted(): JSX.Element {
    const objects = useClient({ card });
    const cards = useQuery(() => objects.card.findMany({}));
    const mark = createMemo(async () => await Promise.resolve(":"));

    return `${mark()} ${cards().length} cards`;
}

/** Count the cards. */
function Cards(): JSX.Element {
    const objects = useClient({ card });
    const cards = useQuery(() => objects.card.findMany({}));

    return `${cards().length} cards`;
}

/** The drafts in one group, counted. */
const COUNTED: ObjectView = {
    name: "counted",
    title: t`Counted`,
    layout: { kind: "list" },
    totals: { count: { function: "count" } },
};

/** Count the groups of the drafts and the levels of their totals. */
function Grouped(): JSX.Element {
    const objects = useClient({ draft }, { scope: () => DEVICE.id });
    const groups = useQuery(() => objects.draft.groups({ view: COUNTED }));
    const totals = useQuery(() => objects.draft.totals({ view: COUNTED }));

    return `[${groups().length} groups, ${totals().levels.length} levels of totals]`;
}

/** A value of a class, which no page can take. */
class Parcel {
    /** What it weighs. */
    readonly weight = 1;
}

/** Show a parcel read on the server. */
function Unsent(): JSX.Element {
    const parcel = createMemo(async () => new Parcel());

    return `parcel of ${parcel().weight}`;
}

/** Show where the page's actions run. */
function Acting(): JSX.Element {
    const { subject, scope } = useActionContext()();

    return `[acting for ${present(subject, "the acting subject").id} in ${scope}]`;
}

/** Show the cards and where actions run. */
function Unmounted(): JSX.Element {
    return [createComponent(Cards, {}), createComponent(Acting, {})];
}

/** Redirect once a target settles. */
function Redirecting(properties: { readonly target: Promise<string> }): JSX.Element {
    const target = createMemo(async () => await properties.target);

    return createComponent(Redirect, {
        get href() {
            return target();
        },
    });
}

/** Show a setting whose first value never comes. */
function Waiting(): JSX.Element {
    const mounted = useMount();
    const never = (async function* () {
        await Promise.withResolvers<never>().promise;
        yield "dark";
    })();
    const theme = createMemo(() =>
        firstOnServer(never, mounted, { kind: "setting", name: "theme" }),
    );

    return `theme ${theme()}`;
}

/** Render a page of a component over open scopes, else ones a function opens. */
async function renderTasks(
    component: () => JSX.Element,
    environment: Environment,
    open: (scope: string, signal: AbortSignal) => Promise<ObjectReplica>,
    clients: ReadonlyMap<string, ObjectReplica> = new Map(),
    closed: () => void = () => {},
    context: ViewContext = CONTEXT,
): Promise<Response> {
    // declare a view of the component
    const view = defineView(
        {
            name: "tasks",
            title: t`Tasks`,
            objects: [card],
            component: async () => ({ default: component }),
        },
        { package: tasks },
    );

    // render it under a mount reaching nothing but the given scopes
    const server = await ViewServer.open(view, { actions: [], icons: [] }, environment, []);
    const mount = (lifetime: AbortSignal, opened: AsyncDisposableStack) => {
        opened.defer(closed);

        return ViewMount.detached({
            context,
            clients: () => clients,
            signal: lifetime,
            open,
        });
    };

    return await server.respond(
        new Request("https://tasks--home--ada.space.example/tasks"),
        { script: "/view.js", stylesheets: [], preloads: [], context },
        mount,
    );
}

/** Read a response's status, location and body. */
async function read(response: Response) {
    return {
        status: response.status,
        location: response.headers.get("location"),
        body: await response.text(),
    };
}

/** Refuse what a render must not reach: another origin or store. */
function unreachable(): never {
    throw new TypeError("a render reaches no origin or store");
}
