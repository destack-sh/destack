import { Digest, present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { BuildManifest, MANIFEST_FORMAT } from "./manifest.ts";
import type { ImportMap } from "./output.ts";
import { ModuleResolution } from "./resolution.ts";

/** The prefixes of the builds' files and modules. */
const PREFIXES = { builds: "/.destack/build/", modules: "/.destack/module/" };

/** The library's package. */
const LIBRARY_PACKAGE = "package-01996ab0-0000-7000-8000-0000000000b1";

/** A list file of a manifest, empty. */
const LIST = { digest: "0".repeat(64), size: 2, mediaType: "application/json" } as const;

/** The image's root build. */
const ROOT = Digest.parse("a".repeat(64));
/** The library the root imports. */
const LIBRARY = Digest.parse("b".repeat(64));
/** The library's own dependency. */
const DEPENDENCY = Digest.parse("c".repeat(64));
/** A package hoisted to the root's imports, which the library imports. */
const HOISTED = Digest.parse("d".repeat(64));

/** The stylesheets and assets of each build's exports, by file; a bare index export by default. */
const FILES = new Map<Digest, Readonly<Record<string, readonly [string, string]>>>([
    [ROOT, { "later.js": ["later.css", "later.woff2"] }],
    [LIBRARY, { "index.js": ["library.css", "library.woff2"] }],
]);

/** Map the image, the library's dependency at a build. */
function mapOf(dependency: Digest): ImportMap {
    return {
        imports: {
            "@example/library": `/.destack/build/${LIBRARY}/index.js`,
            hoisted: `/.destack/build/${HOISTED}/index.js`,
        },
        scopes: {
            [`/.destack/build/${LIBRARY}/`]: {
                "@example/dependency": `/.destack/build/${dependency}/index.js`,
            },
            [`/.destack/build/${dependency}/`]: {},
            [`/.destack/build/${HOISTED}/`]: {},
        },
    };
}

/** Write the manifest of a build importing some packages in the browser. */
function manifestOf(build: Digest, imports: readonly string[]): BuildManifest {
    return BuildManifest.parse({
        formatVersion: MANIFEST_FORMAT,
        package:
            build === LIBRARY
                ? { id: LIBRARY_PACKAGE, name: "@example/library", version: "2026.9.0" }
                : {
                      name: `fixture-${build.slice(0, 4)}`,
                      version: "1.0.0",
                      integrity: "sha512-fixture",
                  },
        role: "library",
        destack: "2026.11.0",
        language: "typescript",
        sideEffects: true,
        requires: {},
        lists: {
            files: { ...LIST, path: "manifest/files.json" },
            sourceMaps: { ...LIST, path: "manifest/sourceMaps.json" },
            declarations: { ...LIST, path: "manifest/declarations.json" },
            relationships: { ...LIST, path: "manifest/relationships.json" },
            tables: { ...LIST, path: "manifest/tables.json" },
            outputs: {},
        },
        interface: "0".repeat(64),
        outputs: {
            browser: {
                runtime: "browser",
                emit: true,
                workloads: {},
                views: {},
                directory: "output",
                exports: Object.fromEntries(
                    Object.entries(FILES.get(build) ?? {}).map(([path, [stylesheet, asset]]) => [
                        `./${path}`,
                        { path, imports, stylesheets: [stylesheet], assets: [asset] },
                    ]),
                ),
                peers: {},
            },
        },
    });
}

/** Resolve the image, the library importing its dependency and the hoisted package. */
function resolve(dependency: Digest): Promise<ModuleResolution> {
    const imported = new Map([[LIBRARY, ["@example/dependency", "hoisted"]]]);

    return ModuleResolution.of(
        mapOf(dependency),
        ROOT,
        PREFIXES,
        async (build) => manifestOf(build, imported.get(build) ?? []),
        async (build) => build,
        testHost().crypto,
    );
}

test("place modules by digest", async () => {
    // resolve the image and read the library's module URL
    const resolution = await resolve(DEPENDENCY);
    const library = resolution.url(LIBRARY, "index.js");

    // rewrite the library's module, its relative import left as it is
    const code = `import "@example/dependency";\nimport "hoisted";\nimport "./chunk.js";\nimport "#destack/package/${LIBRARY_PACKAGE}";\n`;
    const rewritten = await resolution.rewrite(code, library);

    // expect its imports at the dependency's, the hoisted package's and its package's module URLs, and its URL located back
    expect({
        rewritten,
        located: resolution.locate(library),
        stale: resolution.locate(`/.destack/module/${LIBRARY}.${"0".repeat(16)}/index.js`),
    }).toEqual({
        rewritten: `import "${resolution.url(DEPENDENCY, "index.js")}";\nimport "${resolution.url(HOISTED, "index.js")}";\nimport "./chunk.js";\nimport "${resolution.url(LIBRARY, "destack.package.js")}";\n`,
        located: { build: LIBRARY, path: "index.js" },
        stale: undefined,
    });
});

test("move URLs on resolution change", async () => {
    // resolve the image twice, the library's dependency at another build the second time
    const first = await resolve(DEPENDENCY);
    const second = await resolve(Digest.parse("e".repeat(64)));

    // expect the library and the root to move, the hoisted package to stay
    expect({
        library: first.url(LIBRARY, "index.js") === second.url(LIBRARY, "index.js"),
        hoisted: first.url(HOISTED, "index.js") === second.url(HOISTED, "index.js"),
    }).toEqual({ library: false, hoisted: true });
});

test("rewrite page scripts", async () => {
    // rewrite a page loading a root module, a protocol-relative one, a module URL and an inline import
    const resolution = await resolve(DEPENDENCY);
    const module = resolution.url(HOISTED, "index.js");
    const html = [
        '<script type="module" src="/output/browser/view.js"></script>',
        '<script type="module" src="//cdn.example/x.js"></script>',
        `<script type="module" src="${module}"></script>`,
        '<script type="module">import "@example/library";</script>',
    ].join("\n");

    // expect the root module at its module URL, the inline import rewritten, the others as they were
    expect((await resolution.document(html, "")).split("\n")).toEqual([
        `<script type="module" src="${resolution.url(ROOT, "output/browser/view.js")}"></script>`,
        '<script type="module" src="//cdn.example/x.js"></script>',
        `<script type="module" src="${module}"></script>`,
        `<script type="module">import "${resolution.url(LIBRARY, "index.js")}";</script>`,
    ]);
});

test("link static imports and reached files", async () => {
    // resolve an entry importing the library statically and a chunk dynamically
    const resolution = await resolve(DEPENDENCY);
    const entry = resolution.url(ROOT, "view.js");
    const library = resolution.url(LIBRARY, "index.js");
    const codes = new Map([
        [entry, 'import "@example/library";\nconst later = import("./later.js");\n'],
        [library, 'import "@example/dependency";\n'],
        [resolution.url(ROOT, "later.js"), "export {};\n"],
        [resolution.url(DEPENDENCY, "index.js"), "export {};\n"],
    ]);
    const links = await resolution.links(entry, async (url) =>
        present(codes.get(url), `the module '${url}'`),
    );

    // preload the library and its dependency, and link the library's files alone
    expect(links).toEqual({
        preloads: [library, resolution.url(DEPENDENCY, "index.js")],
        stylesheets: [resolution.url(LIBRARY, "library.css")],
        assets: [resolution.url(LIBRARY, "library.woff2")],
    });
});
