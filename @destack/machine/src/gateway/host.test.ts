import { expect, refusal, test } from "@destack/test";
import { Digest } from "@destack/schema";
import type { PackageFile } from "@destack/package/file";
import { StaticHost } from "./host.ts";

/** Read a site without files from its configuration's texts. */
function parse(redirects: string | undefined, headers: string | undefined) {
    return StaticHost.parse({
        pages: "site",
        assets: "asset",
        public: "public",
        files: new Map(),
        redirects,
        headers,
    });
}

/** Describe a file of a site's build at a path. */
function file(path: string): PackageFile {
    return { path, digest: Digest.parse("a".repeat(64)), size: 1, mediaType: "text/html" };
}

test("redirect and merge headers", () => {
    // read the configuration as Cloudflare's files have it, comments and default status included
    const host = StaticHost.parse({
        pages: "site",
        assets: "asset",
        public: "public",
        files: new Map(),
        redirects:
            "# installers\n/install https://download.example/install 302\n/old/* /new/:splat 301\n/about /team#people\n/blog/:year/:slug /posts/:year-:slug 308\n",
        headers:
            "/*\n  X-Content-Type-Options: nosniff\n  X-Robots-Tag: noindex\n\n/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n  ! X-Robots-Tag\n\n/docs/:page\n  Link: </docs/:page.md>; rel=alternate\n",
    });

    expect([
        host.redirect("/install"),
        host.redirect("/old/notes/1"),
        host.redirect("/about"),
        host.redirect("/blog/2026/hello"),
        host.redirect("/blog/2026"),
        host.redirect("/team"),
        host.headersOf("/assets/site.js"),
        host.headersOf("/"),
        host.headersOf("/docs/setup"),
    ]).toEqual([
        { location: "https://download.example/install", status: 302 },
        { location: "/new/notes/1", status: 301 },
        { location: "/team#people", status: 302 },
        { location: "/posts/2026-hello", status: 308 },
        undefined,
        undefined,
        {
            "x-content-type-options": "nosniff",
            "cache-control": "public, max-age=31536000, immutable",
        },
        { "x-content-type-options": "nosniff", "x-robots-tag": "noindex" },
        {
            "x-content-type-options": "nosniff",
            "x-robots-tag": "noindex",
            link: "</docs/setup.md>; rel=alternate",
        },
    ]);
});

test("refuse invalid redirects", async () => {
    expect([
        await refusal(() => parse("/a /b 200\n", undefined)),
        await refusal(() => parse("/a/*/b/* /c\n", undefined)),
        await refusal(() => parse(undefined, "  Cache-Control: no-store\n")),
    ]).toEqual([
        [
            "BAD_REQUEST",
            "SITE_RULE_INVALID",
            "'_redirects' line '/a /b 200' is invalid: must be a source, a destination and a redirect status",
        ],
        [
            "BAD_REQUEST",
            "SITE_RULE_INVALID",
            "'_redirects' path '/a/*/b/*' is invalid: must be absolute with at most one splat",
        ],
        [
            "BAD_REQUEST",
            "SITE_RULE_INVALID",
            "'_headers' line '  Cache-Control: no-store' is invalid: must sit under a rule and have a name",
        ],
    ]);
});

test("resolve trailing slashes", () => {
    // build a site of pages, a view asset, and public files with the configuration and a page's path
    const pages = ["index.html", "about.html", "docs/index.html", "app.js", "404.html"];
    const published = ["sky.svg", "about.html", "_redirects", "_headers"];
    const files = new Map([
        ...pages.map((path) => [`site/${path}`, file(`site/${path}`)] as const),
        ...published.map((path) => [`public/${path}`, file(`public/${path}`)] as const),
        ["asset/logo-1a2b.png", file("asset/logo-1a2b.png")] as const,
    ]);
    const site = StaticHost.parse({
        pages: "site",
        assets: "asset",
        public: "public",
        files,
        redirects: undefined,
        headers: undefined,
    });
    const answer = (pathname: string) => {
        const resolved = site.resolve(pathname);

        return resolved?.kind === "file"
            ? ["file", resolved.file.path]
            : resolved && ["redirect", resolved.path];
    };

    expect({
        root: answer("/"),
        page: answer("/about"),
        pageFile: answer("/about.html"),
        pageSlash: answer("/about/"),
        directory: answer("/docs"),
        directorySlash: answer("/docs/"),
        directoryIndex: answer("/docs/index.html"),
        asset: answer("/app.js"),
        viewAsset: answer("/.destack/asset/logo-1a2b.png"),
        published: answer("/sky.svg"),
        redirects: answer("/_redirects"),
        headers: answer("/_headers"),
        missing: answer("/nowhere"),
        notFound: site.missing?.path,
    }).toEqual({
        root: ["file", "site/index.html"],
        page: ["file", "site/about.html"],
        pageFile: ["redirect", "/about"],
        pageSlash: ["redirect", "/about"],
        directory: ["redirect", "/docs/"],
        directorySlash: ["file", "site/docs/index.html"],
        directoryIndex: ["redirect", "/docs/"],
        asset: ["file", "site/app.js"],
        viewAsset: ["file", "asset/logo-1a2b.png"],
        published: ["file", "public/sky.svg"],
        redirects: undefined,
        headers: undefined,
        missing: undefined,
        notFound: "site/404.html",
    });
});
