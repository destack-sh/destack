import { expect, refusal, test } from "@destack/test";
import { SiteRoute } from "./site.ts";

/** Answer an endpoint with an empty file. */
const answer = () => new Response("");

test("plan routes by their files", () => {
    expect(
        SiteRoute.plan(
            "https://example.test",
            {
                paths: ["/", "/blog/hello/"],
                notFound: "/404",
                endpoints: { "/sitemap.xml": answer, "/.well-known/security.txt": answer },
            },
            [],
        ),
    ).toEqual([
        { url: "https://example.test/", path: "index.html", kind: "page", locale: "en" },
        {
            url: "https://example.test/blog/hello/",
            path: "blog/hello/index.html",
            kind: "page",
            locale: "en",
        },
        { url: "https://example.test/404", path: "404.html", kind: "missing", locale: "en" },
        {
            url: "https://example.test/sitemap.xml",
            path: "sitemap.xml",
            kind: "endpoint",
            locale: "en",
        },
        {
            url: "https://example.test/.well-known/security.txt",
            path: ".well-known/security.txt",
            kind: "endpoint",
            locale: "en",
        },
    ]);
});

test("plan each page again below each other locale's tag", () => {
    // render pages and the not-found page per locale, endpoints once in the source locale
    const routes = SiteRoute.plan(
        "https://example.test",
        { paths: ["/", "/about/"], notFound: "/404", endpoints: { "/sitemap.xml": answer } },
        ["de", "en", "de-CH"],
    );

    expect(routes.map((route) => [route.url, route.path, route.locale])).toEqual([
        ["https://example.test/", "index.html", "en"],
        ["https://example.test/about/", "about/index.html", "en"],
        ["https://example.test/404", "404.html", "en"],
        ["https://example.test/de/", "de/index.html", "de"],
        ["https://example.test/de/about/", "de/about/index.html", "de"],
        ["https://example.test/de/404", "de/404.html", "de"],
        ["https://example.test/de-CH/", "de-CH/index.html", "de-CH"],
        ["https://example.test/de-CH/about/", "de-CH/about/index.html", "de-CH"],
        ["https://example.test/de-CH/404", "de-CH/404.html", "de-CH"],
        ["https://example.test/sitemap.xml", "sitemap.xml", "en"],
    ]);
});

test("refuse conflicting routes", async () => {
    const refusals = await Promise.all(
        [{ paths: ["/notes/../about"] }, { paths: ["/about", "/about/"] }].map((routes) =>
            refusal(() => SiteRoute.plan("https://example.test", routes, [])),
        ),
    );

    expect(refusals).toEqual([
        [
            "BAD_REQUEST",
            "ROUTE_INVALID",
            "path '/notes/../about' is invalid: must be a canonical URL path",
        ],
        ["BAD_REQUEST", "PAGE_INVALID", "site is invalid: two of its routes render one file"],
    ]);
});

test("resolve trailing slashes", () => {
    // answer paths over a site's pages, a page by its name and a public file
    const files = new Set(["/index.html", "/about.html", "/docs/index.html", "/app.js"]);
    const find = (path: string) => (files.has(path) ? path : undefined);

    expect(
        Object.fromEntries(
            [
                "/",
                "/about",
                "/about.html",
                "/about/",
                "/docs",
                "/docs/",
                "/docs/index.html",
                "/app.js",
                "/nowhere",
            ].map((path) => [path, SiteRoute.resolve(path, find)]),
        ),
    ).toEqual({
        "/": { kind: "file", path: "/index.html", file: "/index.html" },
        "/about": { kind: "file", path: "/about.html", file: "/about.html" },
        "/about.html": { kind: "redirect", path: "/about" },
        "/about/": { kind: "redirect", path: "/about" },
        "/docs": { kind: "redirect", path: "/docs/" },
        "/docs/": { kind: "file", path: "/docs/index.html", file: "/docs/index.html" },
        "/docs/index.html": { kind: "redirect", path: "/docs/" },
        "/app.js": { kind: "file", path: "/app.js", file: "/app.js" },
        "/nowhere": undefined,
    });
});
