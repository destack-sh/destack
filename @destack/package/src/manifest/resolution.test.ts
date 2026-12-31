import { Digest, present } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { PackageId } from "../definition/index.ts";
import { MemoryBuild } from "./memory.ts";
import type { ImportMap } from "./output.ts";
import type { BuildReader } from "./reader.ts";
import { ModuleResolution } from "./resolution.ts";

/** The prefixes of the builds' files and modules. */
const PREFIXES = { builds: "/.destack/build/", modules: "/.destack/module/" };

/** The library's package. */
const LIBRARY_PACKAGE = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000b1");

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

/** Write a build importing some packages in the browser. */
function readerOf(build: Digest, imports: readonly string[]): Promise<BuildReader> {
    return MemoryBuild.write(
        new Map(),
        {
            package:
                build === LIBRARY
                    ? { id: LIBRARY_PACKAGE, name: "@example/library", version: "2026.9.0" }
                    : {
                          name: `fixture-${build.slice(0, 4)}`,
                          version: "1.0.0",
                          integrity: "sha512-fixture",
                      },
            role: "library",
            outputs: {
                browser: {
                    runtime: "browser",
                    emit: true,
                    workloads: {},
                    views: {},
                    directory: "output",
                    exports: Object.fromEntries(
                        Object.entries(FILES.get(build) ?? {}).map(
                            ([path, [stylesheet, asset]]) => [
                                `./${path}`,
                                {
                                    path,
                                    imports: [...imports],
                                    stylesheets: [stylesheet],
                                    assets: [asset],
                                },
                            ],
                        ),
                    ),
                    peers: {},
                },
            },
        },
        testHost().crypto,
    );
}

/** Resolve the image, the library importing its dependency and the hoisted package. */
function resolve(
    dependency: Digest,
    externals: ReadonlySet<string> = new Set(),
): Promise<ModuleResolution> {
    const imported = new Map([[LIBRARY, ["@example/dependency", "hoisted"]]]);

    return ModuleResolution.of(
        mapOf(dependency),
        ROOT,
        (specifier) => externals.has(specifier),
        PREFIXES,
        async (build) => readerOf(build, imported.get(build) ?? []),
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

test("refuse a bare import neither the image nor a lower bundle provides", async () => {
    // rewrite a root module importing a mapped package, an external one, a runtime module and a missing one
    const resolution = await resolve(DEPENDENCY, new Set(["@example/view"]));
    const module = resolution.url(ROOT, "view.js");
    const imports = [
        '"@example/library"',
        '"@example/view"',
        '"destack:package"',
        '"./later.js"',
    ].map((specifier) => `import ${specifier};`);

    // expect the mapped one moved, the others kept, and the missing one refused
    expect({
        rewritten: (await resolution.rewrite(imports.join("\n"), module)).split("\n"),
        refused: await refusal(resolution.rewrite('import "@example/missing";', module)),
    }).toEqual({
        rewritten: [
            `import "${resolution.url(LIBRARY, "index.js")}";`,
            'import "@example/view";',
            'import "destack:package";',
            'import "./later.js";',
        ],
        refused: [
            "BAD_REQUEST",
            "BUILD_INVALID",
            `module '${module}' is invalid: import '@example/missing' is missing from the image`,
        ],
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

test("stop linking at excluded builds", async () => {
    // resolve an entry importing a hosted library and a local chunk
    const resolution = await resolve(DEPENDENCY);
    const entry = resolution.url(ROOT, "view.js");
    const later = resolution.url(ROOT, "later.js");
    const library = resolution.url(LIBRARY, "index.js");
    const loaded: string[] = [];
    const codes = new Map([
        [entry, 'import "@example/library";\nconst later = import("./later.js");\n'],
        [library, 'import "@example/dependency";\n'],
        [later, "export {};\n"],
        [resolution.url(DEPENDENCY, "index.js"), "export {};\n"],
    ]);
    const links = await resolution.links(
        entry,
        async (url) => {
            loaded.push(url);

            return present(codes.get(url), `the module '${url}'`);
        },
        new Set([LIBRARY]),
    );

    // expect the walk to skip the excluded library and its dependency completely
    expect({ loaded, links }).toEqual({
        loaded: [entry, later],
        links: { preloads: [], stylesheets: [], assets: [] },
    });
});
