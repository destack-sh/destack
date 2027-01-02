import { expect, test, refusal } from "@destack/test";
import { PackageId } from "../definition/package.ts";
import { ViewDescription, ViewPath, ViewRoute } from "./view.ts";

/** A view of no type, as an output compiles it. */
const VIEW: ViewDescription = {
    entrypoint: "home.js",
    stylesheets: [],
    sandbox: {},
    routes: [],
    panels: [],
    actions: [],
    opens: [],
    categories: [],
    audience: "person",
    packages: [],
    render: { mode: "client", module: "home-module.js" },
};

test("list compiled views", async () => {
    // compile a home and a settings view in two outputs, then the home view in both
    const outputs = (second: string) => ({
        outputs: {
            browser: { views: { home: VIEW } },
            panel: { views: { [second]: { ...VIEW, entrypoint: `${second}.js` } } },
        },
    });

    expect({
        listed: ViewDescription.list(outputs("settings")),
        refused: await refusal(() => ViewDescription.list(outputs("home"))),
    }).toEqual({
        listed: { home: VIEW, settings: { ...VIEW, entrypoint: "settings.js" } },
        refused: [
            "BAD_REQUEST",
            "VIEW_INVALID",
            "view 'home' is invalid: output 'panel' compiles it, and another output already does",
        ],
    });
});

test("find the main and home views, and refuse a route colliding with a view", async () => {
    // find each category's one view, and refuse two
    const main = { ...VIEW, categories: ["main" as const] };
    const home = { ...VIEW, categories: ["home" as const] };
    const settings = { ...VIEW, entrypoint: "settings.js" };
    const route = {
        path: "/settings/theme",
        search: "view" as const,
        objects: {},
        priority: "default" as const,
        collection: null,
        title: null,
    };
    const collision = { ...main, routes: [route] };

    expect({
        main: ViewDescription.main({ main, settings }),
        noMain: ViewDescription.main({ main: VIEW, settings }),
        twoMain: await refusal(() => ViewDescription.main({ main, settings: main })),
        home: ViewDescription.home({ main, space: home }),
        noHome: ViewDescription.home({ main, settings }),
        twoHome: await refusal(() => ViewDescription.home({ space: home, other: home })),
        collision: await refusal(() => ViewDescription.validate({ main: collision, settings })),
    }).toEqual({
        main: "main",
        noMain: undefined,
        twoMain: [
            "BAD_REQUEST",
            "VIEW_MAIN_INVALID",
            "main view is invalid: views 'main, settings' are each main",
        ],
        home: "space",
        noHome: undefined,
        twoHome: [
            "BAD_REQUEST",
            "VIEW_HOME_INVALID",
            "home view is invalid: views 'space, other' are each home",
        ],
        collision: [
            "BAD_REQUEST",
            "VIEW_MAIN_INVALID",
            "view 'main' is invalid: its route '/settings/theme' starts with a view's name",
        ],
    });
});

/** Compile views into one browser output. */
function browserOutput(views: Record<string, ViewDescription>) {
    return { browser: { directory: "browser", views } };
}

test("find the static site", async () => {
    // render a site statically beside a client view, then a second site
    const site = { ...VIEW, render: { mode: "static" as const } };
    const one = browserOutput({ site, home: VIEW });
    const two = browserOutput({ site, docs: site });

    expect({
        found: ViewDescription.site(one, undefined),
        named: ViewDescription.site(two, "docs"),
        none: ViewDescription.site(browserOutput({ home: VIEW }), undefined),
        refused: await refusal(() => ViewDescription.site(two, undefined)),
    }).toEqual({
        found: {
            name: "site",
            pages: "browser/view/site",
            public: "browser/public",
        },
        named: {
            name: "docs",
            pages: "browser/view/docs",
            public: "browser/public",
        },
        none: undefined,
        refused: [
            "BAD_REQUEST",
            "VIEW_SITE_INVALID",
            "static site is invalid: views 'site, docs' are each static",
        ],
    });
});

test("tell the files an origin serves as is", () => {
    // describe a browser output with a static site and a client view, each with a stylesheet
    const output = {
        directory: "output/browser",
        views: {
            site: {
                ...VIEW,
                stylesheets: ["output/browser/asset/site.css"],
                render: { mode: "static" as const },
            },
            home: { ...VIEW, stylesheets: ["output/browser/asset/home.css"] },
        },
    };
    const paths = [
        "output/browser/view/site/index.html",
        "output/browser/public/robots.txt",
        "output/browser/asset/site.css",
        "output/browser/asset/home.css",
        "output/browser/view/home/index.html",
        "output/browser/view-site.js",
        "output/browser/asset/font.woff2",
    ];

    // serve the site's pages and the public files, and no stylesheet, module or asset
    expect(paths.map((path) => ViewDescription.isServed(output, path))).toEqual([
        true,
        true,
        false,
        false,
        false,
        false,
        false,
    ]);
});

test("match and write route paths", () => {
    // read paths through the root, a literal, a parameter and a wildcard, missing the others
    const patterns = ["/", "/about", "/blog/:slug", "/docs/*path", "/:task"];
    const paths = ["/", "/about/", "/blog/hello%20world", "/docs/a/b", "/docs", "/ENG-12", "/a/b"];
    const matches = paths.map((path) =>
        patterns.map((pattern) => ViewRoute.match({ path: pattern, search: "view" }, path)),
    );

    expect(matches).toEqual([
        [{}, null, null, null, null],
        [null, {}, null, null, { task: "about" }],
        [null, null, { slug: "hello world" }, null, null],
        [null, null, null, { path: "a/b" }, null],
        [null, null, null, { path: "" }, { task: "docs" }],
        [null, null, null, null, { task: "ENG-12" }],
        [null, null, null, null, null],
    ]);

    // show a path a route matches, and the root where every view opens
    const blog = {
        routes: ["/", "/blog/:slug"].map((path) => ({
            path,
            search: "view" as const,
            objects: {},
            priority: "default" as const,
            collection: null,
            title: null,
        })),
    };
    const tasks = {
        routes: [
            {
                path: "/tasks",
                search: "view" as const,
                objects: {},
                priority: "default" as const,
                collection: null,
                title: null,
            },
        ],
    };
    const bare = { routes: [] };
    expect([
        ViewDescription.matches(blog, "/blog/hello"),
        ViewDescription.matches(blog, "/contact/"),
        ViewDescription.matches(tasks, "/"),
        ViewDescription.matches(bare, "/"),
        ViewDescription.matches(bare, "/contact/"),
    ]).toEqual([true, false, true, true, false]);

    // write each pattern's path back, encoding parameters and keeping a wildcard's slashes
    expect([
        ViewRoute.write({ path: "/", search: "view" }, {}),
        ViewRoute.write({ path: "/blog/:slug", search: "view" }, { slug: "hello world" }),
        ViewRoute.write({ path: "/docs/*path", search: "view" }, { path: "a/b" }),
        ViewRoute.write({ path: "/docs/*path", search: "view" }, { path: "" }),
        ViewRoute.names({ path: "/blog/:slug/*rest" }),
    ]).toEqual(["/", "/blog/hello%20world", "/docs/a/b", "/docs", ["slug", "rest"]]);
});

test("match and write a nested location with its search", () => {
    // read the search into a wildcard route only
    const app = { path: "/:app/*path", search: "wildcard" as const };
    const search = { path: "/search/*text", search: "view" as const };
    expect([
        ViewRoute.match(app, "/pages/phases?phase=archived"),
        ViewRoute.match(app, "/pages?layout=board"),
        ViewRoute.match(search, "/search/what?x=1"),
    ]).toEqual([
        { app: "pages", path: "phases?phase=archived" },
        { app: "pages", path: "?layout=board" },
        { text: "what" },
    ]);

    // write a location's search raw
    expect([
        ViewRoute.write(app, { app: "pages", path: "phases?phase=archived" }),
        ViewRoute.write(app, { app: "pages", path: "a b/c" }),
        ViewRoute.write(search, { text: "what?" }),
    ]).toEqual(["/pages/phases?phase=archived", "/pages/a%20b/c", "/search/what%3F"]);
});

test("read a view by its first segment, the main view's name as a path", () => {
    const views = { main: { categories: ["main" as const] }, board: { categories: [] } };

    expect([
        ViewDescription.read(views, "/board/task/42"),
        ViewDescription.read(views, "/board"),
        ViewDescription.read(views, "/boards"),
        ViewDescription.read(views, "/"),
        // read the main view's name as a path
        ViewDescription.read(views, "/main/boards"),
    ]).toEqual([
        { view: "board", path: "/task/42" },
        { view: "board", path: "/" },
        { view: undefined, path: "/boards" },
        { view: undefined, path: "/" },
        { view: undefined, path: "/main/boards" },
    ]);
});

test("write a view's root, the main view's at the origin's root", () => {
    expect([
        ViewDescription.root("board", { categories: [] }),
        ViewDescription.root("main", { categories: ["main"] }),
    ]).toEqual(["/board", ""]);
});

test("join and read paths below a named root and an empty root", () => {
    const pairs = ["/board", ""].flatMap((root) =>
        ["/", "/task-1", "/?tab=2"].map((path) => {
            const joined = ViewPath.join(root, path);

            return { joined, read: ViewPath.relative(root, joined.split("?")[0] ?? "") };
        }),
    );

    // roundtrip each path, and read none outside its root
    expect({ pairs, outside: ViewPath.relative("/board", "/boards/task-1") }).toEqual({
        pairs: [
            { joined: "/board", read: "/" },
            { joined: "/board/task-1", read: "/task-1" },
            { joined: "/board?tab=2", read: "/" },
            { joined: "/", read: "/" },
            { joined: "/task-1", read: "/task-1" },
            { joined: "/?tab=2", read: "/" },
        ],
        outside: undefined,
    });
});

test("find the strongest route of an object", () => {
    // offer a note in an editor beside its own page, and a list
    const note = {
        packageId: PackageId.parse("package-019f7480-0000-7000-8000-000000000001"),
        type: "note",
    };
    const shared = { search: "view", title: null } as const;
    const routes: ViewRoute[] = [
        { ...shared, path: "/", objects: {}, priority: "default", collection: note },
        { ...shared, path: "/edit/:note", objects: { note }, priority: "option", collection: null },
        { ...shared, path: "/:note", objects: { note }, priority: "default", collection: null },
    ];

    // find its own page, and none for another type
    expect([
        ViewRoute.find(routes, note),
        ViewRoute.find(routes, { ...note, type: "budget" }),
    ]).toEqual([{ route: routes[2], parameter: "note" }, undefined]);
});
