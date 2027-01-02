import { expect, onTestFinished, refusal, test, vi } from "@destack/test";
import { RENDER_DEADLINE } from "../declare/render.ts";
import type { JSX } from "@solidjs/web";
import type { Environment } from "@destack/environment";
import { SimulatedClock } from "@destack/environment/simulation";
import { testHost } from "@destack/test/host";
import { LineExporter } from "@destack/environment/line";
import { type Catalog, t } from "@destack/locale";
import { PackageId, PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { defineRoute, defineView } from "../declare/view.ts";
import { defineObject, field } from "@destack/object";
import { none } from "@destack/access";
import { useClient, useQuery } from "../scope/index.ts";
import { createMemo } from "../solid/reactive.ts";
import { Outlet, Redirect } from "../location/index.ts";
import { Loading } from "../solid/loading.ts";
import { createComponent, httpStatus } from "../solid/component.ts";
import { useLocale } from "../page/locale.ts";
import { siteEndpoints } from "./metadata/index.ts";
import { ViewServer } from "./server.ts";
import { TEST_DECLARED } from "../test/declared.tsx";

/** Where a redirected visitor signs in. */
const SIGN_IN = "https://destack.example/sign-in";

/** The package of the served views. */
const example = PackageVersion.parse({
    id: PackageId.parse("package-01a0c80b-614e-739e-a21a-66fd749e17ca"),
    name: "@example/site",
    version: "2026.11.0",
});

/** The cards a page without a mount reads. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`Cards`,
        fields: { title: field.string() },
        access: { permissions: { read: none() } },
    },
    () => ({}),
    { package: example },
);

/** The pages of the served site. */
const PATHS = ["/", "/about/"];

/** The head a site's page links. */
const HEAD = { script: "/view.js", stylesheets: [], preloads: [] };

/** A static site of two pages, a not-found page and a sitemap. */
const site = defineView(
    {
        name: "site",
        title: t`Site`,
        routes: [
            defineRoute("/", {
                title: t`Home`,
                component: async () => ({ default: () => "Home" }),
            }),
            defineRoute("/about", {
                title: t`About`,
                component: async () => ({ default: () => "About" }),
            }),
            defineRoute("/*path", {
                title: t`Page`,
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
    { package: example },
);

test("serve a site's paths as prerendered", async () => {
    // render each route as the build prerenders it
    const server = new ViewServer(site, TEST_DECLARED, testHost());
    const routes = await server.routes([]);
    const prerendered = new Map(
        await Promise.all(
            routes.map(async (route) => {
                const answer = await read(await server.respond(new Request(route.url), HEAD, []));

                return [route.path, answer] as const;
            }),
        ),
    );

    // serve paths as a visitor asks for them, at the installation's origin
    const paths = ["/", "/about/", "/about", "/about/index.html", "/sitemap.xml", "/nowhere"];
    const served = await Promise.all(
        paths.map(async (path) =>
            read(await server.serve(new Request(`https://site.space.example${path}`), HEAD, [])),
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

test("load the pages again after a failure", async () => {
    // fail the first load
    const failure = new Error("connection closed");
    const server = new ViewServer(site, TEST_DECLARED, testHost());
    const loading = vi.spyOn(server.render, "pages").mockRejectedValueOnce(failure);
    onTestFinished(() => loading.mockRestore());
    await expect(server.routes([])).rejects.toBe(failure);

    // plan the routes at the second
    const routes = await server.routes([]);
    expect(routes.map(({ path }) => path)).toEqual([
        "index.html",
        "about/index.html",
        "404.html",
        "sitemap.xml",
    ]);
});

test("render a page in the locale below its tag", async () => {
    // translate the site and one of two messages into German
    const greeting = t`Hello`;
    const farewell = t`Goodbye`;
    const catalogs: Catalog[] = [
        { package: example.id, locale: "de", messages: {} },
        { package: greeting.package, locale: "de", messages: { [greeting.id]: "Hallo" } },
    ];
    const view = defineView(
        {
            name: "greeting",
            title: t`Greeting`,
            component: async () => ({
                default: (): JSX.Element => {
                    const locale = useLocale();

                    return `${locale().render(greeting)} ${locale().render(farewell)}`;
                },
            }),
            render: {
                mode: "static",
                origin: "https://example.test",
                pages: async () => ({ paths: ["/"] }),
            },
        },
        { package: example },
    );
    const server = new ViewServer(view, TEST_DECLARED, testHost());

    // render the root in German below its tag, and in the source locale at it
    const pages = await Promise.all(
        ["https://example.test/de/", "https://example.test/"].map(async (url) => {
            const html = await (await server.respond(new Request(url), HEAD, catalogs)).text();

            return [
                /<html lang="([^"]+)"/u.exec(html)?.[1],
                /(Hallo|Hello) Goodbye/u.exec(html)?.[0],
            ];
        }),
    );

    expect(pages).toEqual([
        ["de", "Hallo Goodbye"],
        ["en", "Hello Goodbye"],
    ]);
});

test("refuse an app's view", () => {
    // serve a view the browser renders
    const app = defineView(
        { name: "app", title: t`App`, component: async () => ({ default: () => "App" }) },
        { package: example },
    );

    expect(() => new ViewServer(app, TEST_DECLARED, testHost())).toThrow(
        "view 'app' is invalid: has no site",
    );
});

test("fail at the render deadline", async () => {
    // render a page whose read never settles, on a clock the test moves, recording its span
    const clock = new SimulatedClock(0);
    const host = testHost();
    const lines: string[] = [];
    const exporter = new LineExporter((line) => lines.push(line), {
        level: "info",
        format: "line",
    });
    const telemetry = exporter.telemetry(clock, host.telemetry.context);
    const response = renderSite(Waiting, { ...host, clock, telemetry });

    // pass the deadline once the render waits for it
    await vi.waitFor(() => expect(clock.next).toBe(RENDER_DEADLINE));
    clock.advance(RENDER_DEADLINE);

    // expect the page refused, and its span ended in the failure
    const message = "render of view 'page' is unavailable: has not ended within 5000 ms";
    const refused = await refusal(response);
    const logged = lines.map((line) => line.split(/\s+/u).slice(1, 5));
    expect([refused, logged]).toEqual([
        ["SERVICE_UNAVAILABLE", "RENDER_UNAVAILABLE", message],
        [
            [
                "ERROR",
                "destack.view.serve",
                "destack.view.name=page",
                "error.type=SERVICE_UNAVAILABLE",
            ],
        ],
    ]);
});

test("redirect before the page renders", async () => {
    // render a page that sends its visitor to sign in
    const reported = captureReports();
    const response = await renderSite(
        () => createComponent(Redirect, { href: SIGN_IN }),
        testHost(),
    );

    // expect the redirect in place of the page, with nothing reported
    expect([
        response.status,
        response.headers.get("location"),
        await response.text(),
        reported,
    ]).toEqual([303, SIGN_IN, "", []]);
});

test("redirect once a read settles", async () => {
    // render a page whose read sends its visitor to sign in once it settles
    const reported = captureReports();
    const settled = Promise.withResolvers<string>();
    const rendered = renderSite(
        () =>
            createComponent(Loading, {
                fallback: "loading",
                get children() {
                    return createComponent(Redirecting, { target: settled.promise });
                },
            }),
        testHost(),
    );
    settled.resolve(SIGN_IN);
    const response = await rendered;

    // expect the redirect in place of the page, with nothing reported
    expect([
        response.status,
        response.headers.get("location"),
        await response.text(),
        reported,
    ]).toEqual([303, SIGN_IN, "", []]);
});

test("refuse a mount read on a page without one", async () => {
    // fail the page reading cards, which a site has no mount for
    await expect(renderSite(Cards, testHost())).rejects.toThrow(
        "view is invalid: reads a mount on a page without one",
    );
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

/** Count the cards. */
function Cards(): JSX.Element {
    const objects = useClient({ card });
    const cards = useQuery(() => objects.card.findMany({}));

    return `${cards().length} cards`;
}

/** Show a read that never settles. */
function Waiting(): JSX.Element {
    const never = createMemo(async () => await Promise.withResolvers<string>().promise);

    return `read ${never()}`;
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

/** Render a site's one page of a component. */
async function renderSite(
    component: () => JSX.Element,
    environment: Environment,
): Promise<Response> {
    // declare a site of the component
    const view = defineView(
        {
            name: "page",
            title: t`Page`,
            objects: [card],
            component: async () => ({ default: component }),
            render: {
                mode: "static",
                origin: "https://example.test",
                pages: async () => ({ paths: ["/"] }),
            },
        },
        { package: example },
    );

    return await new ViewServer(view, TEST_DECLARED, environment).respond(
        new Request("https://example.test/"),
        HEAD,
        [],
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
