import { expect, test, refusal } from "@destack/test";
import { ViewDescription } from "./view.ts";

/** A view of no type, as an output compiles it. */
const VIEW: ViewDescription = {
    entrypoint: "home.js",
    stylesheets: [],
    sandbox: {},
    presents: [],
    opens: [],
    categories: [],
    links: [],
    audience: "person",
    packages: [],
    render: { mode: "client" },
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

test("find the main view", async () => {
    // mark one view main, then none, then two
    const main = { ...VIEW, categories: ["main" as const, "home" as const] };
    const settings = { ...VIEW, entrypoint: "settings.js" };

    expect({
        found: ViewDescription.main({ home: main, settings }),
        none: ViewDescription.main({ home: VIEW, settings }),
        refused: await refusal(() => ViewDescription.main({ home: main, settings: main })),
    }).toEqual({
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
            assets: "browser/asset",
            public: "browser/public",
        },
        named: {
            name: "docs",
            pages: "browser/view/docs",
            assets: "browser/asset",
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
