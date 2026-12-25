import { testSimulation } from "@destack/test/world";
import { expect, refusal, test } from "@destack/test";
import type { Crypto } from "@destack/environment";
import { Digest, present, toJsonShape, Version } from "@destack/schema";
import { PackageId } from "../definition/index.ts";
import { MemoryBuild } from "./memory.ts";
import { BuildImage, IMAGE_FORMAT } from "./image.ts";
import { BuildManifest } from "./manifest.ts";
import { ImportMap, type PackageOutput } from "./output.ts";
import type { BuildReader } from "./reader.ts";

/** The build of an app. */
const APP = Digest.parse("a".repeat(64));

/** The build of a package requiring js-tokens 4. */
const ENVIFY = Digest.parse("b".repeat(64));

/** The build of a package requiring js-tokens 10. */
const TOKENIZER = Digest.parse("c".repeat(64));

/** The build of js-tokens 4. */
const TOKENS_4 = Digest.parse("d".repeat(64));

/** The build of js-tokens 10. */
const TOKENS_10 = Digest.parse("e".repeat(64));

test("digest an image in any order", async () => {
    // describe one image in both orders, each package resolving js-tokens to its own version
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    const forward: BuildImage = {
        format: IMAGE_FORMAT.tag,
        root: APP,
        builds: {
            [APP]: { "loose-envify": ENVIFY, tokenizer: TOKENIZER },
            [ENVIFY]: { "js-tokens": TOKENS_4 },
            [TOKENIZER]: { "js-tokens": TOKENS_10 },
            [TOKENS_4]: {},
            [TOKENS_10]: {},
        },
        builtins: [],
    };
    const backward: BuildImage = {
        ...forward,
        builds: Object.fromEntries(Object.entries(forward.builds).toReversed()),
    };

    // serialize both to one digest, list the root first, and resolve js-tokens per package
    expect([
        (await BuildImage.digest(forward, crypto)) === (await BuildImage.digest(backward, crypto)),
        BuildImage.builds(forward),
        BuildImage.resolve(forward, ENVIFY, "js-tokens"),
        BuildImage.resolve(forward, TOKENIZER, "js-tokens"),
    ]).toEqual([true, [APP, ENVIFY, TOKENIZER, TOKENS_4, TOKENS_10], TOKENS_4, TOKENS_10]);
});

test("refuse unlisted builds", () => {
    // refuse an app resolving js-tokens to an unlisted build
    const parsed = BuildImage.safeParse({
        format: IMAGE_FORMAT.tag,
        root: APP,
        builds: { [APP]: { "js-tokens": TOKENS_4 } },
        builtins: [],
    });

    expect(parsed.error?.issues.map((issue) => [issue.path, issue.message])).toEqual([
        [["builds", TOKENS_4], `build '${TOKENS_4}' is missing: the image resolves to it`],
    ]);
});

test("read images in the format's range", async () => {
    // write the image at a number of its format
    const { current, oldest, stem, tag } = IMAGE_FORMAT;
    const read = (number: number) => {
        const document = {
            root: APP,
            builds: { [APP]: {} },
            builtins: [],
            format: `${stem}/${number}`,
        };

        return BuildImage.deserialize(new TextEncoder().encode(JSON.stringify(document))).format;
    };

    // read the range's ends, and refuse the numbers beside it
    expect([
        read(oldest),
        read(current),
        await refusal(() => read(oldest - 1)),
        await refusal(() => read(current + 1)),
    ]).toEqual([
        `${stem}/${oldest}`,
        tag,
        [
            "BAD_REQUEST",
            "BUILD_INVALID",
            `image is invalid: its format is '${stem}/${oldest - 1}', not '${tag}'`,
        ],
        [
            "BAD_REQUEST",
            "BUILD_INVALID",
            `image is invalid: its format is '${stem}/${current + 1}', not '${tag}'`,
        ],
    ]);
});

test("layer cyclic images", () => {
    // image an app linking a package and its peer, which links the package back
    const image = BuildImage.of(APP, {
        [APP]: { "loose-envify": ENVIFY },
        [ENVIFY]: { tokenizer: TOKENIZER },
        [TOKENIZER]: { "loose-envify": ENVIFY },
    });

    expect(BuildImage.layers(image)).toEqual([[TOKENIZER], [ENVIFY], [APP]]);
});

/** The package the written builds build, unless one names another. */
const ANSWER: BuildManifest["package"] = {
    id: PackageId.parse("package-00000000-0000-7000-8000-00000000a001"),
    name: "@example/answer",
    version: "2026.9.0",
};

/** The source files of an application's build. */
const SOURCES = {
    "src/answer.ts": "export const answer = 42;\n",
    "src/index.ts": 'export * from "./answer.ts";\n',
};

/** Write a build of some sources with outputs, as an application or another package. */
function written(
    sources: Readonly<Record<string, string>>,
    crypto: Crypto,
    outputs: Readonly<Record<string, PackageOutput>> = {},
    built: BuildManifest["package"] = ANSWER,
    requires: Readonly<Record<string, string>> = {},
): Promise<BuildReader> {
    // write the sources and view files
    const pages = Object.values(outputs).flatMap((output) =>
        Object.values(output.views).flatMap((view) =>
            view.render.mode === "client"
                ? [view.entrypoint, view.render.module]
                : [view.entrypoint],
        ),
    );
    const modules = Object.fromEntries(pages.map((path) => [path, "export {};\n"]));
    const files = Object.entries({ ...modules, ...sources }).map(
        ([path, text]) => [path, new TextEncoder().encode(text)] as const,
    );

    return MemoryBuild.write(
        new Map(files),
        { role: "app", package: built, outputs, requires },
        crypto,
    );
}

/** Keep written builds in memory by digest, reading each manifest back. */
function stored() {
    const readers = new Map<Digest, BuildReader>();

    return {
        put: async (reader: BuildReader) => {
            const digest = await reader.digest();
            readers.set(digest, reader);

            return digest;
        },
        read: async (digest: Digest) => present(readers.get(digest), `build ${digest}`),
    };
}

/** Place a browser export's file by its subpath. */
function browserPath(subpath: string): string {
    return `browser/${subpath.slice(2) || "index"}.js`;
}

/** Describe a build's browser output with its exports' imports and a view. */
function browserOutputs(
    imports: Readonly<Record<string, readonly string[]>>,
    view?: string,
): Readonly<Record<string, PackageOutput>> {
    // export each subpath at a file of its own, mounting a view at one
    const exports = Object.fromEntries(
        Object.entries(imports).map(([subpath, specifiers]) => [
            subpath,
            { path: browserPath(subpath), imports: [...specifiers], stylesheets: [], assets: [] },
        ]),
    );
    const views =
        view === undefined
            ? {}
            : {
                  main: {
                      entrypoint: browserPath(view),
                      stylesheets: [],
                      sandbox: {},
                      routes: [],
                      panels: [],
                      actions: [],
                      opens: [],
                      categories: [],
                      audience: "person" as const,
                      packages: [],
                      render: { mode: "client" as const, module: browserPath(`${view}-module`) },
                  },
              };

    return {
        browser: {
            runtime: "browser",
            emit: true,
            workloads: {},
            views,
            directory: "browser",
            exports,
            peers: {},
        },
    };
}

/** Make an image of a root build linking each package's build it runs with, which link none. */
function imageOf(root: Digest, builds: Readonly<Record<string, Digest>>): BuildImage {
    const leaves = Object.values(builds).map((build) => [build, {}] as const);

    return BuildImage.of(root, { ...Object.fromEntries(leaves), [root]: builds });
}

test("map browser modules by scope", async () => {
    // store a deep library, a library importing it, and an application whose view imports the library
    const { crypto } = testSimulation().environment("test");
    const { put, read } = stored();
    const deep = await put(
        await written({ "src/deep.ts": "export {};\n" }, crypto, browserOutputs({ ".": [] })),
    );
    const middle = await put(
        await written(
            { "src/middle.ts": "export {};\n" },
            crypto,
            browserOutputs({ ".": ["@example/deep"], "./static": [] }),
        ),
    );
    const application = await put(
        await written(
            SOURCES,
            crypto,
            browserOutputs({ "./view": ["@example/middle/static", "@example/middle"] }, "./view"),
        ),
    );

    // map the application's imports at the root, the library's in its own scope
    const image = BuildImage.of(application, {
        [application]: { "@example/middle": middle },
        [middle]: { "@example/deep": deep },
        [deep]: {},
    });
    const map = await BuildImage.imports(image, "browser", "/.destack/build/", read);

    expect({
        map,
        builds: new Set([application, ...ImportMap.builds(map, "/.destack/build/")]),
    }).toEqual({
        map: {
            imports: {
                "@example/middle": `/.destack/build/${middle}/browser/index.js`,
                "@example/middle/static": `/.destack/build/${middle}/browser/static.js`,
            },
            scopes: {
                [`/.destack/build/${middle}/`]: {
                    "@example/deep": `/.destack/build/${deep}/browser/index.js`,
                },
                [`/.destack/build/${deep}/`]: {},
            },
        },
        builds: new Set([application, middle, deep]),
    });
});

test("scope an image for a shared process", async () => {
    // store a library and an application whose view imports it
    const { crypto } = testSimulation().environment("test");
    const { put, read } = stored();
    const library = await put(
        await written({ "src/library.ts": "export {};\n" }, crypto, browserOutputs({ ".": [] })),
    );
    const application = await put(
        await written(
            SOURCES,
            crypto,
            browserOutputs({ "./view": ["@example/library"] }, "./view"),
        ),
    );

    // map the application's exports at the top and its imports in its own scope
    const image = imageOf(application, { "@example/library": library });
    const map = await BuildImage.scope(image, "browser", "/b/", read);
    expect(map).toEqual({
        imports: { "@example/answer/view": `/b/${application}/browser/view.js` },
        scopes: {
            [`/b/${application}/`]: { "@example/library": `/b/${library}/browser/index.js` },
            [`/b/${library}/`]: {},
        },
    });
});

test("map npm packages to units", async () => {
    // store an npm unit the application links, and the platform's unit of the same package a builtin links
    const { crypto } = testSimulation().environment("test");
    const { put, read } = stored();
    const tiny = { name: "tiny", version: "1.0.0", integrity: "sha512-tiny" };
    const own = await put(
        await written({ "src/own.ts": "export {};\n" }, crypto, browserOutputs({ ".": [] }), tiny),
    );
    const platform = await put(
        await written(
            { "src/platform.ts": "export {};\n" },
            crypto,
            browserOutputs({ ".": [] }),
            tiny,
        ),
    );
    const builtin = {
        id: PackageId.parse("package-00000000-0000-7000-8000-00000000a006"),
        name: "@example/builtin",
        version: "2026.11.0",
    };
    const linked = await put(
        await written(
            { "src/builtin.ts": "export {};\n" },
            crypto,
            browserOutputs({ ".": ["tiny"] }),
            builtin,
        ),
    );
    const application = (range: string) =>
        written(
            SOURCES,
            crypto,
            browserOutputs({ "./view": ["tiny", "@example/builtin"] }, "./view"),
            ANSWER,
            { tiny: range },
        );
    const accepting = await put(await application("^1.0.0"));
    const refusing = await put(await application("^2.0.0"));

    // map each application's npm import: the builtin's unit where its range accepts it, else its own
    const mapped = (root: typeof accepting) =>
        BuildImage.imports(
            BuildImage.of(root, {
                [root]: { tiny: own, [builtin.name]: linked },
                [own]: {},
                [linked]: { tiny: platform },
                [platform]: {},
            }),
            "browser",
            "/.destack/build/",
            read,
        );
    const [accepted, refused] = await Promise.all([mapped(accepting), mapped(refusing)]);

    expect({ accepted: accepted.imports["tiny"], refused: refused.imports["tiny"] }).toEqual({
        accepted: `/.destack/build/${platform}/browser/index.js`,
        refused: `/.destack/build/${own}/browser/index.js`,
    });
});

test("skip unloadable npm units", async () => {
    // store a unit that links a Bun-only addon
    const { crypto } = testSimulation().environment("test");
    const { put, read } = stored();
    const tool = { name: "tool", version: "1.0.0", integrity: "sha512-tool" };
    const binding = { name: "tool-binding", version: "1.0.0", integrity: "sha512-binding" };
    const bun = { ...present(browserOutputs({ ".": [] })["browser"], "the browser output") };
    const addon = await put(
        await written(
            { "src/addon.ts": "export {};\n" },
            crypto,
            {
                bun: { ...bun, runtime: "bun", directory: "bun" },
            },
            binding,
        ),
    );
    const unit = await put(
        await written({ "src/tool.ts": "export {};\n" }, crypto, browserOutputs({ ".": [] }), tool),
    );
    const root = await put(
        await written(SOURCES, crypto, browserOutputs({ "./view": ["tool"] }, "./view")),
    );

    // skip the addon on the browser
    const image = BuildImage.of(root, {
        [root]: { tool: unit },
        [unit]: { "tool-binding": addon },
        [addon]: {},
    });
    const loaded = await BuildImage.loads(image, "browser", read);
    expect([...loaded].toSorted()).toEqual([root, unit].toSorted());
});

test("digest the image beside its format", async () => {
    // compare the digest beside the tag: a changed shape takes a raised number and a new digest
    const { crypto } = testSimulation().environment("test");
    expect(await IMAGE_FORMAT.describe(toJsonShape(BuildImage), crypto)).toEqual({
        format: "destack.package.image/1",
        oldest: 1,
        digest: "eb2d30f9d82bb348c3370db723e9102cedbc74ef7631c337c0b2f1503ed1c4c0",
    });
});

test("digest an image at another package version", async () => {
    // build the same package content at two versions with the same dependency
    const { crypto } = testSimulation().environment("test");
    const { put, read } = stored();
    const dep = await put(await written({ "src/dep.ts": "export {};\n" }, crypto));
    const v1Reader = await written(SOURCES, crypto);
    const v1Root = await put(v1Reader);
    const v1Image = BuildImage.of(v1Root, { [v1Root]: { "@example/dep": dep }, [dep]: {} });
    const v1Digest = await BuildImage.digest(v1Image, crypto);

    // stamp the root manifest at a second version and compare via atVersion
    const v2Manifest = {
        ...v1Reader.manifest,
        package: {
            ...BuildManifest.package(v1Reader.manifest),
            version: Version.parse("2026.10.2"),
        },
    };
    const v2Root = await Digest.json(v2Manifest, crypto);
    const v2Image = BuildImage.reroot(v1Image, v2Root);
    const v1FromV2 = await BuildImage.atVersion(
        v2Image,
        v2Manifest,
        BuildManifest.package(v1Reader.manifest).version,
        crypto,
    );
    const same = await read(v1Root);
    expect({ v1FromV2, hasSame: same.manifest.format === v1Reader.manifest.format }).toEqual({
        v1FromV2: v1Digest,
        hasSame: true,
    });
});
