import { expect, test, refusal } from "@destack/test";
import { ViewDescription, ViewScreen } from "./view.ts";

/** A view of no type, as an output compiles it. */
const VIEW: ViewDescription = {
    entrypoint: "home.js",
    stylesheets: [],
    sandbox: {},
    screens: [],
    panels: [],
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

test("find the main and root views, and refuse a shadowed screen", async () => {
    // mark one view main, then none, then two, then one with a screen below the other's name
    const main = { ...VIEW, categories: ["main" as const] };
    const home = { ...VIEW, categories: ["home" as const] };
    const settings = { ...VIEW, entrypoint: "settings.js" };
    const screen = { path: "/settings/theme", objects: {}, priority: "default" as const };
    const shadowed = { ...main, screens: [screen] };

    expect({
        found: ViewDescription.main({ home: main, settings }),
        none: ViewDescription.main({ home: VIEW, settings }),
        refused: await refusal(() => ViewDescription.main({ home: main, settings: main })),
        shadowed: await refusal(() => ViewDescription.validate({ home: shadowed, settings })),
        // refuse it in a main view beside a home view too, which serves below the installation's name
        shadowedMain: await refusal(() =>
            ViewDescription.validate({ shell: home, home: shadowed, settings }),
        ),
        // open the home view at the root over the main one, else the main one
        root: ViewDescription.root({ main, space: home }),
        rootMain: ViewDescription.root({ main, settings }),
        rootRefused: await refusal(() => ViewDescription.root({ space: home, other: home })),
    }).toEqual({
        shadowed: [
            "BAD_REQUEST",
            "VIEW_ROOT_INVALID",
            "view 'home' is invalid: its screen '/settings/theme' starts with a view's name",
        ],
        shadowedMain: [
            "BAD_REQUEST",
            "VIEW_ROOT_INVALID",
            "view 'home' is invalid: its screen '/settings/theme' starts with a view's name",
        ],
        root: "space",
        rootMain: "main",
        rootRefused: [
            "BAD_REQUEST",
            "VIEW_ROOT_INVALID",
            "root view is invalid: views 'space, other' are each home",
        ],
        found: "home",
        none: undefined,
        refused: [
            "BAD_REQUEST",
            "VIEW_MAIN_INVALID",
            "main view is invalid: views 'home, settings' are each main",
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

test("match and write screen paths", () => {
    // read paths through the root, a literal, a parameter and a rest, missing the others
    const patterns = ["/", "/about", "/blog/:slug", "/docs/*path", "/:task"];
    const paths = ["/", "/about/", "/blog/hello%20world", "/docs/a/b", "/docs", "/ENG-12", "/a/b"];
    const matches = paths.map((path) =>
        patterns.map((pattern) => ViewScreen.match({ path: pattern }, path)),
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

    // show a path a screen matches, and the root where every view opens
    const blog = {
        screens: ["/", "/blog/:slug"].map((path) => ({
            path,
            objects: {},
            priority: "default" as const,
        })),
    };
    const tasks = { screens: [{ path: "/tasks", objects: {}, priority: "default" as const }] };
    const bare = { screens: [] };
    expect([
        ViewDescription.shows(blog, "/blog/hello"),
        ViewDescription.shows(blog, "/contact/"),
        ViewDescription.shows(tasks, "/"),
        ViewDescription.shows(bare, "/"),
        ViewDescription.shows(bare, "/contact/"),
    ]).toEqual([true, false, true, true, false]);

    // write each pattern's path back, encoding parameters and keeping a rest's slashes
    expect([
        ViewScreen.write({ path: "/" }, {}),
        ViewScreen.write({ path: "/blog/:slug" }, { slug: "hello world" }),
        ViewScreen.write({ path: "/docs/*path" }, { path: "a/b" }),
        ViewScreen.write({ path: "/docs/*path" }, { path: "" }),
        ViewScreen.names({ path: "/blog/:slug/*rest" }),
    ]).toEqual(["/", "/blog/hello%20world", "/docs/a/b", "/docs", ["slug", "rest"]]);
});
