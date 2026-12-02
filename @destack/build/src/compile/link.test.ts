import { BuildManifest, MANIFEST_FORMAT, ModuleResolution } from "@destack/package/manifest";
import { Digest } from "@destack/schema";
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
