import { join } from "node:path";
import { BuildLinker } from "@destack/build";
import { BuildBundle } from "@destack/build/bundle";
import { TestBuildStore } from "@destack/build/test";
import { PackageVersion, Sandbox } from "@destack/package";
import { BuildImage } from "@destack/package/manifest";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { PageHead } from "@destack/view/declare";
import { MachineError } from "../error/index.ts";
import { StaticExport } from "./export.ts";
import { TestViewBuild } from "./test/view.ts";

test("export a static view", async () => {
    // store a site's build with its pages, an asset, a redirect and its own headers
    const host = testHost();
    await using store = await TestBuildStore.create(host);
    const encoder = new TextEncoder();
    const library = await TestViewBuild.of(
        PackageVersion.parse({
            id: "package-01996ab0-0000-7000-8000-0000000000d2",
            name: "@example/type",
            version: "2026.9.0",
        }),
        {},
        { files: new Map([["browser/asset/type.woff2", encoder.encode("type")]]) },
        host.crypto,
    );
    const site = await TestViewBuild.of(
        PackageVersion.parse({
            id: "package-01996ab0-0000-7000-8000-0000000000d1",
            name: "@example/site",
            version: "2026.9.0",
        }),
        {
            site: {
                entrypoint: "browser/assets/hydrate.js",
                stylesheets: ["browser/asset/site.css"],
                sandbox: {},
                routes: [],
                panels: [],
                actions: [],
                opens: [],
                categories: [],
                audience: "person" as const,
                packages: [],
                render: { mode: "static" },
            },
        },
        {
            files: new Map([
                [
                    "browser/view/site/index.html",
                    encoder.encode("<head><!--destack:head--></head><h1>Home</h1>"),
                ],
                [
                    "browser/view/site/blog/index.html",
                    encoder.encode("<head><!--destack:head--></head><h1>Blog</h1>"),
                ],
                [
                    "browser/view/site/404.html",
                    encoder.encode("<head><!--destack:head--></head><h1>Not found</h1>"),
                ],
                ["browser/public/_redirects", encoder.encode("/old /blog/ 301\n")],
                ["browser/public/_headers", encoder.encode("/blog/*\n  X-Robots-Tag: noindex\n")],
                ["browser/asset/font.woff2", encoder.encode("font")],
                [
                    "browser/asset/site.css",
                    encoder.encode('@font-face { src: url("/.destack/asset/font.woff2"); }\n'),
                ],
            ]),
            dependencies: [library],
            assets: { site: ["browser/asset/font.woff2"] },
        },
        host.crypto,
    );
    const typeface = await store.put(library);
    const root = await store.put(site);
    const image = await store.putImage(
        await BuildImage.hoisted(root, { "@example/type": typeface }, (digest) =>
            store.get(digest),
        ),
    );

    // export it below a fresh directory
    const directory = await host.files.makeTemporaryDirectory("destack-export-");
    try {
        const bundle = await new BuildLinker(store, "release").link("browser", [image], "static");
        await new StaticExport(directory, store, host).write(image, "site", bundle);
        const paths = (await host.files.readDirectory(directory, { recursive: true }))
            .filter((entry) => entry.kind === "file")
            .map((entry) => entry.name)
            .toSorted();
        const index = await host.files.readTextFile(join(directory, "index.html"));
        const headers = await host.files.readTextFile(join(directory, "_headers"));

        // read the page's head and the chunks its script loads, the head's links as view writes them
        const key = BuildBundle.path("@example/site", "browser/assets/hydrate.js");
        const head = bundle.head(key, "", "static");
        const chunks = bundle
            .loads(key)
            .filter((path) => path.endsWith(".js"))
            .map((path) => `.destack/chunk/${path}`);

        // expect the pages, what the entry loads and what the site's bundle publishes, and no raw build paths
        expect({ paths, index, headers }).toEqual({
            paths: [
                ...chunks,
                ".destack/asset/font.woff2",
                ".destack/asset/site.css",
                ".destack/asset/type.woff2",
                ".destack/chunk/destack.package.package-01996ab0-0000-7000-8000-0000000000d1.js",
                "404.html",
                "_headers",
                "_redirects",
                "blog/index.html",
                "index.html",
            ].toSorted(),
            index: `<head>${PageHead.links(head)}</head><h1>Home</h1>`,
            headers: [
                "/blog/*",
                "  X-Robots-Tag: noindex",
                "/*",
                `  Permissions-Policy: ${Sandbox.policy(Sandbox.merge({}))}`,
                "/.destack/chunk/*",
                "  Cache-Control: public, max-age=31536000, immutable",
                "/.destack/asset/*",
                "  Cache-Control: public, max-age=31536000, immutable",
                "/.destack/bundle.*",
                "  Cache-Control: public, max-age=31536000, immutable",
                "/*.css",
                "  Content-Type: text/css",
                "/*.html",
                "  Content-Type: text/html",
                "/*.js",
                "  Content-Type: text/javascript",
                "/*.woff2",
                "  Content-Type: font/woff2",
                "",
            ].join("\n"),
        });
    } finally {
        await host.files.remove(directory, { recursive: true, force: true });
    }
});

test("export a chunk two bundles have beside the others of each", async () => {
    // link a site's view, and bind its bundle to itself, so both have every chunk
    const host = testHost();
    await using store = await TestBuildStore.create(host);
    const site = await TestViewBuild.of(
        PackageVersion.parse({
            id: "package-01996ab0-0000-7000-8000-0000000000d4",
            name: "@example/site",
            version: "2026.9.0",
        }),
        {
            site: {
                entrypoint: "browser/assets/hydrate.js",
                stylesheets: [],
                sandbox: {},
                routes: [],
                panels: [],
                actions: [],
                opens: [],
                categories: [],
                audience: "person" as const,
                packages: [],
                render: { mode: "static" },
            },
        },
        {
            files: new Map([
                [
                    "browser/view/site/index.html",
                    new TextEncoder().encode("<!--destack:head--><h1>Home</h1>"),
                ],
            ]),
        },
        host.crypto,
    );
    const image = await store.putImage(BuildImage.of(await store.put(site)));
    const linked = await new BuildLinker(store, "release").link("browser", [image], "static");
    const bundle = linked.bind(linked);

    // export it below a fresh directory
    const directory = await host.files.makeTemporaryDirectory("destack-export-");
    try {
        await new StaticExport(directory, store, host).write(image, "site", bundle);
        const files = (await host.files.readDirectory(directory, { recursive: true }))
            .filter((entry) => entry.kind === "file")
            .map((entry) => entry.name);

        // expect each chunk at its address in both bundles
        const key = BuildBundle.path("@example/site", "browser/assets/hydrate.js");
        const chunks = bundle.loads(key).filter((path) => path.endsWith(".js"));
        const addresses = chunks.flatMap((path) =>
            bundle.stack().map((each) => each.pathname(path, "").slice(1)),
        );
        expect(files.filter((path) => addresses.includes(path)).toSorted()).toEqual(
            addresses.toSorted(),
        );
    } finally {
        await host.files.remove(directory, { recursive: true, force: true });
    }
});

test("refuse unexportable pages", async () => {
    // store two sites: one whose page preloads a font on the build's disk, one naming an asset it lacks
    const host = testHost();
    await using store = await TestBuildStore.create(host);
    const encoder = new TextEncoder();
    const view = {
        entrypoint: "browser/assets/hydrate.js",
        stylesheets: [],
        sandbox: {},
        routes: [],
        panels: [],
        actions: [],
        opens: [],
        categories: [],
        audience: "person" as const,
        packages: [],
        render: { mode: "static" as const },
    };
    const exported = async (version: string, page: string) => {
        // build the site with the page, then export it into a fresh directory
        const site = await TestViewBuild.of(
            PackageVersion.parse({
                id: "package-01996ab0-0000-7000-8000-0000000000d3",
                name: "@example/site",
                version,
            }),
            { site: view },
            {
                files: new Map([
                    ["browser/view/site/index.html", encoder.encode(`<!--destack:head-->${page}`)],
                ]),
            },
            host.crypto,
        );
        const image = await store.putImage(BuildImage.of(await store.put(site)));
        const directory = await host.files.makeTemporaryDirectory("destack-export-");
        try {
            const bundle = await new BuildLinker(store, "release").link(
                "browser",
                [image],
                "static",
            );
            await new StaticExport(directory, store, host).write(image, "site", bundle);

            return "exported";
        } catch (error) {
            return MachineError.is(error) ? [error.reason, error.message] : error;
        } finally {
            await host.files.remove(directory, { recursive: true, force: true });
        }
    };

    expect({
        // export a page that only writes about such paths in its text
        written: await exported(
            "2026.9.2",
            "<p>Fonts once pointed at file:///home/build and /.destack/asset/type.woff2.</p>",
        ),
        disk: await exported(
            "2026.9.0",
            '<link rel="preload" href="file:///home/build/tree/asset/type.woff2">',
        ),
        missing: await exported(
            "2026.9.1",
            '<link rel="preload" href="/.destack/asset/type.woff2">',
        ),
    }).toEqual({
        written: "exported",
        disk: [
            "SITE_INVALID",
            "static file '/index.html' is invalid: refers to 'file:///home/build/tree/asset/type.woff2', which the site does not serve",
        ],
        missing: [
            "SITE_INVALID",
            "static file '/index.html' is invalid: refers to '/.destack/asset/type.woff2', which the site does not serve",
        ],
    });
});
