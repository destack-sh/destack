import { PackageId } from "@destack/package";
import { schema } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { type RouteAction, RouteRequest } from "./route.ts";

/** The package of the routed installation. */
const NOTES_PACKAGE = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000b1");

/** The routed installation. */
const INSTALLATION = schema
    .identifier("installation")
    .parse("installation-01996ab0-0000-7000-8000-0000000000b3");

/** Read a route identifier by its last digits. */
function routeId(digits: string) {
    return schema.identifier("route").parse(`route-01996ab0-0000-7000-8000-0000000000${digits}`);
}

/** Describe an action by its request or response. */
function described(action: RouteAction) {
    // read a response by its status and location
    if (action.kind === "response") {
        return [action.response.status, action.response.headers.get("location")];
    }

    // read a forwarded request and its response's cache header
    const marked = action.request.headers.get("x-route");
    const cookie = action.request.headers.get("cookie");
    const response = action.respond(new Response(null));
    const header = response.headers.get("cache-control");
    const forwarded = [
        action.kind,
        action.request.method,
        action.request.url,
        marked,
        cookie,
        header,
    ];

    // read the installation serving a mount or an origin, and an origin's views
    if (action.kind === "mount") {
        return [...forwarded, action.installation];
    }

    return action.kind === "origin" ? [...forwarded, action.installation, action.mount] : forwarded;
}

test("apply the most specific rule", async () => {
    const installation = { id: INSTALLATION };

    // route an API, a moved blog, a docs mirror and the home view
    const routes: Record<
        "api" | "old" | "docs" | "home",
        Parameters<typeof RouteRequest.apply>[0]
    > = {
        api: {
            id: routeId("c1"),
            path: "/api",
            installation,
            rules: [
                {
                    entry: { kind: "mount", mount: "notes" },
                    filters: [{ kind: "response-headers", set: { "cache-control": "max-age=60" } }],
                },
                {
                    matches: { method: "POST" },
                    filters: [{ kind: "request-headers", set: { "x-route": "write" } }],
                    entry: { kind: "mount", mount: "notes" },
                },
                {
                    matches: {
                        method: "POST",
                        headers: [{ name: "x-preview", value: "1", kind: "exact" }],
                    },
                    filters: [{ kind: "rewrite", path: { kind: "prefix", value: "/preview" } }],
                    entry: { kind: "mount", mount: "notes" },
                },
            ],
        },
        old: {
            id: routeId("c2"),
            path: "/blog",
            installation: null,
            rules: [
                {
                    filters: [
                        {
                            kind: "redirect",
                            scheme: "https",
                            hostname: "blog.example",
                            path: { kind: "prefix", value: "/posts" },
                            status: 308,
                        },
                    ],
                },
            ],
        },
        docs: {
            id: routeId("c3"),
            path: "/docs",
            installation: null,
            rules: [
                {
                    matches: { query: [{ name: "v", value: "^[0-9]+$", kind: "regex" }] },
                    entry: { kind: "url", url: "https://docs.example/destack/" },
                },
            ],
        },
        home: {
            id: routeId("c4"),
            path: "/",
            installation,
            rules: [{ entry: { kind: "view", view: "notes" } }],
        },
    };

    // apply a route to a request, the notes mount at /feed
    const mount = {
        installationId: INSTALLATION,
        packageId: NOTES_PACKAGE,
        name: "notes",
        path: "/feed",
    };
    const act = async (
        name: keyof typeof routes,
        path: string,
        init: RequestInit = {},
        mounts = [mount],
    ) => {
        const request = new Request(`https://eu.destack.cloud${path}`, init);

        return described(RouteRequest.apply(routes[name], request, () => mounts));
    };

    // pick the most specific rule for each request
    const feed = `https://eu.destack.cloud/${NOTES_PACKAGE}/feed`;
    expect([
        await act("api", "/api/notes?page=2"),
        await act("api", "/api/notes", { method: "POST" }),
        await act("api", "/api/notes", { method: "POST", headers: { "x-preview": "1" } }),
        await act("old", "/blog/2026/hello?ref=x"),
        await act("docs", "/docs/start?v=2", { headers: { cookie: "__Host-session=1" } }),
        await refusal(act("docs", "/docs/start?v=next")),
        await act("home", "/notes/1", { headers: { cookie: "__Host-session=1" } }),
        await refusal(act("api", "/api/notes", {}, [])),
    ]).toEqual([
        ["mount", "GET", `${feed}/notes?page=2`, null, null, "max-age=60", INSTALLATION],
        ["mount", "POST", `${feed}/notes`, "write", null, null, INSTALLATION],
        ["mount", "POST", `${feed}/preview/notes`, null, null, null, INSTALLATION],
        [308, "https://blog.example/posts/2026/hello?ref=x"],
        ["url", "GET", "https://docs.example/destack/start?v=2", null, null, null],
        [
            "NOT_FOUND",
            "ROUTE_NOT_FOUND",
            `rule of route '${routes.docs.id}' for method 'GET' at '/docs/start' not found`,
        ],
        [
            "origin",
            "GET",
            "https://eu.destack.cloud/notes/1",
            null,
            "__Host-session=1",
            null,
            INSTALLATION,
            { kind: "view", base: "", view: "notes" },
        ],
        [
            "NOT_FOUND",
            "ROUTE_NOT_FOUND",
            `mount 'notes' of route '${routes.api.id}' in installation '${INSTALLATION}' not found`,
        ],
    ]);
});

test("redirect the page loads of a route, serving its view's code and any other request", () => {
    // route a root as the universe's: a page load elsewhere, else the start view
    const document = { name: "sec-fetch-dest", value: "document", kind: "exact" } as const;
    const route: Parameters<typeof RouteRequest.apply>[0] = {
        id: routeId("c5"),
        path: "/",
        installation: { id: INSTALLATION },
        rules: [
            {
                matches: { headers: [document] },
                filters: [
                    { kind: "redirect", path: { kind: "full", value: "/oauth/home" }, status: 302 },
                ],
            },
            { entry: { kind: "view", view: "start" } },
        ],
    };
    const act = (path: string, headers: Record<string, string>) =>
        described(
            RouteRequest.apply(
                route,
                new Request(`https://destack.example${path}`, { headers }),
                () => [],
            ),
        );

    // expect the start view for a script below the reserved root and for a plain request
    const start = (path: string) => [
        "origin",
        "GET",
        `https://destack.example${path}`,
        null,
        null,
        null,
        INSTALLATION,
        { kind: "view", base: "", view: "start" },
    ];
    expect({
        page: act("/", { "sec-fetch-dest": "document" }),
        code: act("/.destack/chunk/a.js", { "sec-fetch-dest": "script" }),
        plain: act("/", {}),
    }).toEqual({
        page: [302, "https://destack.example/oauth/home"],
        code: start("/.destack/chunk/a.js"),
        plain: start("/"),
    });
});
