import { PackageModule } from "@destack/package";
import {
    BuildManifest,
    MANIFEST_FORMAT,
    ModuleResolution,
    type PackageOutput,
} from "@destack/package/manifest";
import { Digest, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { BuildLink } from "./link.ts";

/** The prefixes of the builds' files and modules. */
const PREFIXES = { builds: "/.destack/build/", modules: "/.destack/module/" };

/** A list file of a manifest, empty. */
const LIST = { digest: "0".repeat(64), size: 2, mediaType: "application/json" } as const;

/** The manifest of a fixture build, an npm unit importing nothing. */
const MANIFEST = BuildManifest.parse({
    formatVersion: MANIFEST_FORMAT,
    package: { name: "fixture", version: "1.0.0", integrity: "sha512-fixture" },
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
    outputs: {},
});

/** The root package's id. */
const ROOT_ID = "package-01a0c80b-614e-739c-9b50-70e5119010b1";
/** A dependency package's id. */
const DEPENDENCY_ID = schema
    .identifier("package")
    .parse("package-01a0c80b-614f-73f1-896b-bb411e8814d4");
/** The specifier of the root package's module. */
const ROOT_PACKAGE = PackageModule.specifier(ROOT_ID);

/** The image's root build. */
const ROOT = Digest.parse("a".repeat(64));
/** A package whose modules run code on import. */
const EFFECTFUL = Digest.parse("b".repeat(64));
/** A package declaring `"sideEffects": false`. */
const PURE = Digest.parse("c".repeat(64));

/** Each build's one module, logging its name on import and exporting a value. */
const MODULES: ReadonlyMap<Digest, string> = new Map([
    [ROOT, 'import "effectful";\nimport { unused } from "pure";\nexport const root = 1;\n'],
    [EFFECTFUL, 'console.log("effectful");\nexport const effect = 1;\n'],
    [PURE, 'console.log("pure");\nexport const unused = 1;\n'],
]);

/** Describe a browser output whose one export imports a stylesheet and an asset. */
function outputOf(stylesheet: string, asset: string): PackageOutput {
    return {
        runtime: "browser",
        emit: true,
        workloads: {},
        views: {},
        directory: "output/browser",
        exports: {
            ".": { path: "index.js", imports: [], stylesheets: [stylesheet], assets: [asset] },
        },
        peers: {},
    };
}

test("drop pure unused imports", async () => {
    // resolve an image whose root imports two packages, using none of their exports
    const crypto = testHost().crypto;
    const at = (build: Digest) => `${PREFIXES.builds}${build}/index.js`;
    const resolution = await ModuleResolution.of(
        {
            imports: { effectful: at(EFFECTFUL), pure: at(PURE) },
            scopes: Object.fromEntries(
                [EFFECTFUL, PURE].map((build) => [`${PREFIXES.builds}${build}/`, {}]),
            ),
        },
        ROOT,
        PREFIXES,
        async () => MANIFEST,
        async (build) => build,
        crypto,
    );
    const buildOf = (url: string) => resolution.locate(url)?.build;

    // bundle the root, the pure package declared free of side effects
    const bundle = await BuildLink.of(resolution, [resolution.url(ROOT, "index.js")], {
        package: ROOT_PACKAGE,
        directory: "output/browser",
        isMinified: true,
        load: async (url) => MODULES.get(buildOf(url) ?? ROOT),
        map: async () => undefined,
        asset: async () => undefined,
        hasSideEffects: async (url) => buildOf(url) === EFFECTFUL,
    });
    const logged = bundle.chunks.flatMap((chunk) =>
        [...chunk.code.matchAll(/console\.log\(["'`](\w+)["'`]\)/gu)].map((match) => match[1]),
    );

    // expect only the effectful module's code and no imports
    expect({
        logged,
        imports: bundle.chunks.flatMap((chunk) => chunk.imports),
    }).toEqual({ logged: ["effectful"], imports: [] });
});

test("place hashed assets", async () => {
    // resolve an image whose root module names a hashed font in its asset directory and a plain file
    const crypto = testHost().crypto;
    const resolution = await ModuleResolution.of(
        { imports: {}, scopes: {} },
        ROOT,
        PREFIXES,
        async () => MANIFEST,
        async (build) => build,
        crypto,
    );
    const code = [
        'export const font = new URL("./asset/plex-DMJ8VG8y.woff2", import.meta.url).href;',
        'export const icon = new URL("./icon.svg", import.meta.url).href;',
    ].join("\n");
    const bytes = new TextEncoder().encode("bytes");

    // bundle the root with each file's bytes
    const bundle = await BuildLink.of(
        resolution,
        [resolution.url(ROOT, "output/browser/index.js")],
        {
            package: ROOT_PACKAGE,
            directory: "output/browser",
            isMinified: true,
            load: async (url) => (url.endsWith("index.js") ? code : undefined),
            map: async () => undefined,
            asset: async () => bytes,
            hasSideEffects: async () => false,
        },
    );

    // expect the map, the icon under a hashed name and the font under its own
    expect(bundle.assets.map((asset) => asset.path)).toEqual([
        "output/browser/index.js.map",
        "output/browser/asset/icon-SWxIwwnE.svg",
        "output/browser/asset/plex-DMJ8VG8y.woff2",
    ]);
});

test("bundle the package modules of all but the root", async () => {
    // resolve an image whose root and dependency each import their own package's module
    const crypto = testHost().crypto;
    const dependency = PackageModule.specifier(DEPENDENCY_ID);
    const manifest = (build: Digest) =>
        BuildManifest.parse({
            ...MANIFEST,
            package: {
                id: build === ROOT ? ROOT_ID : DEPENDENCY_ID,
                name: build === ROOT ? "@example/root" : "@example/dependency",
                version: "2026.12.0",
            },
        });
    const resolution = await ModuleResolution.of(
        {
            imports: { dependency: `${PREFIXES.builds}${EFFECTFUL}/index.js` },
            scopes: { [`${PREFIXES.builds}${EFFECTFUL}/`]: {} },
        },
        ROOT,
        PREFIXES,
        async (build) => manifest(build),
        async (build) => build,
        crypto,
    );
    const modules: ReadonlyMap<string, string> = new Map([
        [
            resolution.url(ROOT, "index.js"),
            `import own from "${ROOT_PACKAGE}";\nimport { used } from "dependency";\nexport const root = [own, used];\n`,
        ],
        [
            resolution.url(EFFECTFUL, "index.js"),
            `import own from "${dependency}";\nexport const used = own.version;\n`,
        ],
        [
            resolution.url(EFFECTFUL, PackageModule.path),
            PackageModule.source({
                id: DEPENDENCY_ID,
                name: "@example/dependency",
                version: "2026.12.0",
            }),
        ],
    ]);

    // bundle the root
    const bundle = await BuildLink.of(resolution, [resolution.url(ROOT, "index.js")], {
        package: ROOT_PACKAGE,
        directory: "output/browser",
        isMinified: false,
        load: async (url) => modules.get(url),
        map: async () => undefined,
        asset: async () => undefined,
        hasSideEffects: async (url) => {
            // refuse a module outside every output, as a build's manifest lists none for it
            if (url.endsWith(PackageModule.path)) {
                throw new Error(`the output of module '${url}' is missing`);
            }

            return false;
        },
    });

    // expect the root's package module as the one import, the dependency's bundled with its version
    expect({
        imports: bundle.chunks.flatMap((chunk) => chunk.imports),
        isBundled: bundle.chunks.some((chunk) => chunk.code.includes(`"${DEPENDENCY_ID}"`)),
    }).toEqual({ imports: [ROOT_PACKAGE], isBundled: true });
});

test("copy other builds' stylesheets and assets", async () => {
    // resolve an image whose root imports a library, each export with a stylesheet and a font
    const crypto = testHost().crypto;
    const root = outputOf("own.css", "own.woff2");
    const manifests = new Map([
        [ROOT, { ...MANIFEST, outputs: { browser: root } }],
        [
            PURE,
            { ...MANIFEST, outputs: { browser: outputOf("style/prose.css", "font/plex.woff2") } },
        ],
    ]);
    const resolution = await ModuleResolution.of(
        {
            imports: { library: `${PREFIXES.builds}${PURE}/index.js` },
            scopes: { [`${PREFIXES.builds}${PURE}/`]: {} },
        },
        ROOT,
        PREFIXES,
        async (build) => manifests.get(build) ?? MANIFEST,
        async (build) => build,
        crypto,
    );

    // read the root importing the library, and the library's files
    const files = new Map([
        [resolution.url(ROOT, "index.js"), 'import "library";\n'],
        [resolution.url(PURE, "index.js"), "export {};\n"],
        [resolution.url(PURE, "style/prose.css"), "@font-face { src: url(../font/plex.woff2); }"],
        [resolution.url(PURE, "font/plex.woff2"), "font"],
    ]);
    const linked = await BuildLink.files(resolution, ROOT, root, {
        load: async (url) => (url.endsWith(".js") ? files.get(url) : undefined),
        asset: async (url) => new TextEncoder().encode(files.get(url)),
    });

    // keep the root's own files in place, and copy the library's below its build
    const below = `output/browser/asset/${PURE}`;
    expect({
        entries: Object.fromEntries(linked.entries),
        copies: linked.assets.map((asset) => asset.path),
    }).toEqual({
        entries: {
            "index.js": {
                stylesheets: ["own.css", `${below}/style/prose.css`],
                assets: ["own.woff2", `${below}/font/plex.woff2`],
            },
        },
        copies: [`${below}/style/prose.css`, `${below}/font/plex.woff2`],
    });
});
