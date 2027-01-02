import { BuildOrigin } from "../store/origin.ts";
import type { Crypto } from "@destack/environment";
import type { Runtime } from "@destack/package/runtime";
import { OriginPath, PackageId, PackageModule } from "@destack/package";
import {
    BuildImage,
    BuildFileCache,
    BuildReader,
    BuildWriter,
    type PackageOutput,
    parseImports,
} from "@destack/package/manifest";
import { ne } from "@destack/db";
import { Digest, found, nth, present, toJsonShape } from "@destack/schema";
import { expect, test } from "@destack/test";
import { Failure } from "@destack/error";
import { join } from "node:path";
import { BuildLayer, type BuildLayerMachine } from "@destack/package/manifest";
import { PackageFile } from "@destack/package/file";
import { LocalBuildStore } from "../store/local.ts";
import { BuildObject } from "../store/object.ts";
import { buildAttachment } from "../store/table.ts";
import { BuildStore } from "../store/store.ts";
import { TestBuildStore, testSimulation } from "../test/index.ts";
import { BuildBundle, BUNDLE_FORMAT, BuildBundleManifest } from "./bundle.ts";
import { BuildLinker } from "./link.ts";

/** How long a write or a pull leases its blobs. */
const LEASE_MILLISECONDS = 30 * 60_000;

/** The app the tests link over a platform. */
const APP = {
    id: PackageId.parse("package-00000000-0000-7000-8000-00000000b001"),
    name: "@example/app",
    version: "2026.12.0",
};

/** The package id of each fixture library. */
const IDS: ReadonlyMap<string, PackageId> = new Map([
    ["@example/view", PackageId.parse("package-00000000-0000-7000-8000-00000000b002")],
    ["@example/reactive", PackageId.parse("package-00000000-0000-7000-8000-00000000b003")],
    ["@example/cyclic", PackageId.parse("package-00000000-0000-7000-8000-00000000b004")],
    ["@example/worker", PackageId.parse("package-00000000-0000-7000-8000-00000000b005")],
    ["@destack/environment", PackageId.parse("package-00000000-0000-7000-8000-00000000b006")],
    ["@destack/view", PackageId.parse("package-00000000-0000-7000-8000-00000000b007")],
]);

/** A view library's modules that import a reactive library. */
const VIEW = {
    "browser/index.js":
        'import { signal } from "@example/reactive";\nexport class ViewModule {}\nexport const both = signal;\n',
    "browser/extra.js": "export const extra = 2;\n",
    "browser/view.css": ".view { color: red; }\n",
    "browser/types.js": "export {};\n",
};

/** A reactive library's module. */
const REACTIVE = { "browser/index.js": "export const signal = 3;\n" };

/** A signals release at a version, an npm package. */
function signals(version: string): Fixture {
    return {
        name: "signals",
        version,
        modules: { "browser/index.js": `export const tick = "${version}";\n` },
        exports: { ".": "browser/index.js" },
        imports: [],
        stylesheets: [],
    };
}

/** A fixture package. */
interface Fixture {
    /** The package. */
    readonly name: string;
    /** Its npm version. */
    readonly version: string;
    /** Its modules by path. */
    readonly modules: Readonly<Record<string, string>>;
    /** Its exports' paths by subpath. */
    readonly exports: Readonly<Record<string, string>>;
    /** The specifiers its modules import. */
    readonly imports: readonly string[];
    /** The stylesheets its main export loads. */
    readonly stylesheets: readonly string[];
}

/** Store a fixture's build. */
async function stored(
    store: BuildStore,
    fixture: Fixture,
    role: "app" | "library",
    crypto: Crypto,
    runtime: Runtime = "browser",
    views: PackageOutput["views"] = {},
): Promise<Digest> {
    // write the modules, then the manifest with one output
    const bytes = new Map<string, Uint8Array<ArrayBuffer>>();
    const writer = new BuildWriter(
        { write: async (path, contents) => void bytes.set(path, contents) },
        crypto,
    );
    for (const [path, code] of Object.entries(fixture.modules)) {
        await writer.write(path, new TextEncoder().encode(code));
    }
    const output: PackageOutput = {
        runtime,
        emit: true,
        workloads: {},
        views,
        directory: runtime,
        exports: Object.fromEntries(
            Object.entries(fixture.exports).map(([subpath, path]) => [
                subpath,
                {
                    path,
                    imports: [...fixture.imports],
                    stylesheets: subpath === "." ? [...fixture.stylesheets] : [],
                    assets: [],
                },
            ]),
        ),
        peers: {},
    };
    const manifestBytes = await writer.finish({
        destack: "2026.12.0",
        role,
        sideEffects: false,
        singletons: [],
        package:
            role === "app"
                ? APP
                : IDS.has(fixture.name)
                  ? { id: found(IDS, fixture.name), name: fixture.name, version: fixture.version }
                  : { name: fixture.name, version: fixture.version, integrity: "sha512-test" },
        outputs: { [runtime]: output },
        requires: Object.fromEntries(fixture.imports.map((name) => [name, ">=1.0.0"])),
    });

    // store it from memory
    return await store.put(
        new BuildReader(
            manifestBytes,
            async (path) => new Blob([found(bytes, path)]).stream(),
            crypto,
            new BuildFileCache(),
        ),
    );
}

/** Store a platform of the view library at a version and answer its image. */
async function platform(
    store: BuildStore,
    view: Readonly<Record<string, string>>,
    crypto: Crypto,
    version = "2026.12.0",
): Promise<Digest> {
    const reactive = await stored(
        store,
        {
            name: "@example/reactive",
            version,
            modules: REACTIVE,
            exports: { ".": "browser/index.js" },
            imports: [],
            stylesheets: [],
        },
        "library",
        crypto,
    );
    const viewBuild = await stored(
        store,
        {
            name: "@example/view",
            version,
            modules: view,
            exports: {
                ".": "browser/index.js",
                "./extra": "browser/extra.js",
                "./view.css": "browser/view.css",
                "./types": "browser/types.js",
            },
            imports: ["@example/reactive"],
            stylesheets: ["browser/view.css"],
        },
        "library",
        crypto,
    );

    return await store.putImage(
        BuildImage.of(viewBuild, {
            [viewBuild]: { "@example/reactive": reactive },
            [reactive]: {},
        }),
    );
}

/** Store an app importing names of the view library and answer its image. */
async function app(
    store: BuildStore,
    code: string,
    platformImage: Digest,
    crypto: Crypto,
    files: Readonly<Record<string, string>> = {},
) {
    const { root, builds } = await store.image(platformImage);
    const reactive = present(builds[root]?.["@example/reactive"], "the reactive build");
    const appBuild = await stored(
        store,
        {
            name: APP.name,
            version: APP.version,
            modules: { "browser/index.js": code, ...files },
            exports: { ".": "browser/index.js" },
            imports: ["@example/view", "@example/reactive"],
            stylesheets: [],
        },
        "app",
        crypto,
    );

    return await store.putImage(
        BuildImage.of(appBuild, {
            [appBuild]: { "@example/view": root, "@example/reactive": reactive },
            [root]: { "@example/reactive": reactive },
            [reactive]: {},
        }),
    );
}

/** Publish an app at a value with a chunk that every value shares. */
async function publish(store: BuildStore, value: number, crypto: Crypto): Promise<BuildBundle> {
    const code = `export const value = ${value};\nexport const load = () => import("./shared.js");\n`;
    const files = { "browser/shared.js": "export const shared = 4;\n" };
    const image = await app(store, code, await platform(store, VIEW, crypto), crypto, files);

    return await new BuildLinker(store, "release").link("browser", [image], "dynamic");
}

/** Read the image a bundle links as a root to pull. */
function imageRoot(bundle: BuildBundle) {
    return { kind: "image", digest: nth(bundle.images, 0) } as const;
}

/** Delete the attachments of a bundle's files, all but its manifest's. */
async function loseFiles(store: BuildStore, bundle: BuildBundle): Promise<void> {
    await store.database.transaction(async (transaction) => {
        await transaction.delete(buildAttachment).where(ne(buildAttachment.digest, bundle.digest));
    });
}

/** Retain a bundle's image alone and collect the rest after the leases. */
async function retainAlone(
    store: BuildStore,
    bundle: BuildBundle,
    simulation: ReturnType<typeof testSimulation>,
): Promise<void> {
    await store.retain("space", new Set([nth(bundle.images, 0)]));
    await simulation.jump(simulation.clock.now() + LEASE_MILLISECONDS);
    await store.cache.expire();
    await store.blobs.collect(0);
}

/** List the specifiers each chunk of a bundle imports, by chunk. */
async function importsOf(bundle: BuildBundle): Promise<Record<string, string[]>> {
    const entries = await Promise.all(
        [...bundle.chunks.keys()].map(async (digest) => {
            const [imports] = await parseImports(await bundle.code(digest));

            return [
                digest,
                imports.flatMap((each) =>
                    typeof each.specifier === "string" ? [each.specifier] : [],
                ),
            ] as const;
        }),
    );

    return Object.fromEntries(entries);
}

/** Decode a served file, absent for none. */
async function text(bytes: Promise<Uint8Array> | undefined): Promise<string | undefined> {
    return bytes === undefined ? undefined : new TextDecoder().decode(await bytes);
}

/** Read a read's refusal as its code, reason and message, absent for a read that succeeds. */
async function refusal(reading: Promise<BuildBundle>): Promise<string[] | undefined> {
    return await reading.then(
        () => undefined,
        (error: unknown) => {
            const { code, reason, message } = Failure.of(error);

            return [code, reason, message];
        },
    );
}

/** Read a bundle's digest and fields, keyed for comparison. */
function fields(bundle: BuildBundle) {
    return {
        digest: bundle.digest,
        linkage: bundle.linkage,
        chunks: Object.fromEntries(bundle.chunks),
        exports: Object.fromEntries(bundle.exports),
        imports: Object.fromEntries(bundle.imports),
        assets: Object.fromEntries(bundle.assets),
    };
}

test("digest the bundle's manifest beside its format", async () => {
    // pin the shape's digest beside its tag: a changed shape takes a raised number and a new digest
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    expect(await BUNDLE_FORMAT.describe(toJsonShape(BuildBundleManifest), crypto)).toEqual({
        format: "destack.build.bundle/7",
        oldest: 5,
        digest: "337ad3aeae0d656336c066bfbf1ce15b98776fc2bbd69708090ef9d43c286d69",
    });
});

test("link an app over the platform", async () => {
    // link a platform, then an app that imports from it
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    const base = await new BuildLinker(store, "release").link("browser", [platformImage], "static");
    const release = JSON.stringify(PackageModule.specifier(APP.id));
    const code = `import release from ${release};\nimport { ViewModule } from "@example/view";\nimport { signal } from "@example/reactive";\nexport const app = [release, ViewModule, signal];\n`;
    const linked = await new BuildLinker(store, "release").link(
        "browser",
        [await app(store, code, platformImage, crypto)],
        "dynamic",
    );

    // expect the platform's exports, and the app's host imports beside its package module
    const view = found(base.exports, "@example/view");
    const reactive = found(base.exports, "@example/reactive");
    const entry = found(linked.exports, "@example/app").chunk;
    expect({
        exported: [...base.exports.keys()].toSorted(),
        names: [view.names, reactive.names],
        linkage: [base.linkage, linked.linkage],
        imports: Object.fromEntries(linked.imports),
        chunks: await importsOf(linked),
    }).toEqual({
        exported: [
            "@example/reactive",
            "@example/view",
            "@example/view/extra",
            "@example/view/types",
            "@example/view/view.css",
        ],
        names: [["ViewModule", "both"], ["signal"]],
        linkage: ["static", "dynamic"],
        imports: { "@example/reactive": ["signal"], "@example/view": ["ViewModule"] },
        chunks: {
            [entry]: [
                `./${PackageModule.file(APP.id)}`,
                "./host/@example/view.js",
                "./host/@example/reactive.js",
            ],
        },
    });
});

test("bind an app to a host, refusing one without its imports", async () => {
    // link a platform, and an app importing a name the platform lacks
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    const base = await new BuildLinker(store, "release").link("browser", [platformImage], "static");
    const code =
        'import { ViewModule, added } from "@example/view";\nexport const app = [ViewModule, added];\n';
    const appImage = await app(store, code, platformImage, crypto);
    const linked = await new BuildLinker(store, "release").link("browser", [appImage], "dynamic");

    // link a host of the reactive library alone
    const { root, builds } = await store.image(platformImage);
    const reactive = present(builds[root]?.["@example/reactive"], "the reactive build");
    const reactiveImage = await store.putImage(BuildImage.of(reactive, { [reactive]: {} }));
    const other = await new BuildLinker(store, "release").link(
        "browser",
        [reactiveImage],
        "static",
    );

    // expect both hosts refused, with the specifier or the name they lack
    const refused = (host: BuildBundle) => {
        try {
            linked.bind(host);

            return undefined;
        } catch (error) {
            const { code: status, reason, message } = Failure.of(error);

            return [status, reason, message];
        }
    };
    expect([refused(base), refused(other)]).toEqual([
        [
            "NOT_IMPLEMENTED",
            "BUNDLE_UNSUPPORTED",
            `bundle '${linked.digest}' is not supported: the host's '@example/view' does not export 'added'`,
        ],
        [
            "NOT_IMPLEMENTED",
            "BUNDLE_UNSUPPORTED",
            `bundle '${linked.digest}' is not supported: the host does not export '@example/view'`,
        ],
    ]);
});

test("link a set of images as one bundle in any order", async () => {
    // make a platform and an app on it
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    const code = `import { ViewModule } from "@example/view";\nexport const app = [ViewModule];\n`;
    const appImage = await app(store, code, platformImage, crypto);

    // link both together, then again in the other order
    const forward = await new BuildLinker(store, "release").link(
        "browser",
        [platformImage, appImage],
        "static",
    );
    const reversed = await new BuildLinker(store, "release").link(
        "browser",
        [appImage, platformImage],
        "static",
    );

    // expect one bundle over the images in one order
    expect({ digest: reversed.digest, images: reversed.images }).toEqual({
        digest: forward.digest,
        images: [platformImage, appImage].toSorted(),
    });
});

test("refuse an app importing a subpath the platform does not export", async () => {
    // link a platform, and an app importing a module of the view library outside its exports
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    const base = await new BuildLinker(store, "release").link("browser", [platformImage], "static");
    const code =
        'import { extra } from "@example/view/browser/extra.js";\nexport const app = extra;\n';
    const image = await app(store, code, platformImage, crypto);
    const linked = await new BuildLinker(store, "release").link("browser", [image], "dynamic");

    // expect the platform to refuse the subpath
    expect(() => linked.bind(base)).toThrow(
        `bundle '${linked.digest}' is not supported: the host does not export '@example/view/browser/extra.js'`,
    );
});

test("refuse two builds of one package, even with a bundle of the same code cached", async () => {
    // link a platform, then store a newer release of the library it builds over
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    await new BuildLinker(store, "release").link("browser", [platformImage], "static");
    const reactive = await stored(
        store,
        {
            name: "@example/reactive",
            version: "2099.1.0",
            modules: REACTIVE,
            exports: { ".": "browser/index.js" },
            imports: [],
            stylesheets: [],
        },
        "library",
        crypto,
    );
    const reactiveImage = await store.putImage(BuildImage.of(reactive, { [reactive]: {} }));

    // expect the link of the platform beside the newer release to refuse both builds
    const images = [platformImage, reactiveImage].toSorted();
    await expect(
        new BuildLinker(store, "release").link("browser", images, "static"),
    ).rejects.toThrow(
        `image of '${reactive}' is invalid: it has two builds of package '${found(IDS, "@example/reactive")}'`,
    );
});

test("run the baseline before the core", async () => {
    // link a page and a worker that import the baseline first, and a core reading its global
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const build = await stored(
        store,
        {
            name: "@destack/environment",
            version: "2026.12.0",
            modules: {
                "browser/context/context.js": "export const realm = { name: 'realm' };\n",
                "browser/baseline/install.js":
                    'import { realm } from "../context/context.js";\nglobalThis.installed = realm;\n',
                "browser/core.js":
                    'import { realm } from "./context/context.js";\nexport const core = [globalThis.installed, realm];\n',
                "browser/index.js":
                    'import "./baseline/install.js";\nexport { core } from "./core.js";\n',
                "browser/device.js":
                    'import "./baseline/install.js";\nimport { core } from "./core.js";\nexport const device = [core];\n',
            },
            exports: {
                ".": "browser/index.js",
                "./device": "browser/device.js",
                "./baseline": "browser/baseline/install.js",
            },
            imports: [],
            stylesheets: [],
        },
        "library",
        crypto,
    );
    const image = await store.putImage(BuildImage.of(build, { [build]: {} }));
    const linked = await new BuildLinker(store, "release").link("browser", [image], "static");

    // find the chunk running each, and what the page and the worker import
    const codes = new Map<string, string>();
    for (const digest of linked.chunks.keys()) {
        codes.set(digest, await linked.code(digest));
    }
    const running = (code: string) =>
        [...codes].filter(([, source]) => source.includes(code)).map(([digest]) => digest);
    const baseline = running("globalThis.installed=");
    const core = running("[globalThis.installed,");
    const imports = await importsOf(linked);

    // expect both to import the baseline before the core, so the global is there as it loads
    const orderOf = (key: string) => {
        const { chunk } = found(linked.exports, key);
        const loaded = (imports[chunk] ?? []).map((path) => path.slice(2, -".js".length));

        return loaded.flatMap((digest) =>
            baseline.includes(digest) ? ["baseline"] : core.includes(digest) ? ["core"] : [],
        );
    };
    expect({
        page: orderOf("@destack/environment"),
        worker: orderOf("@destack/environment/device"),
    }).toEqual({ page: ["baseline", "core"], worker: ["baseline", "core"] });
});

test("digest chunks that import each other", async () => {
    // link a library whose two exports import each other, twice
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const cyclic = {
        "browser/a.js": 'export const a = 1;\nexport const loadB = () => import("./b.js");\n',
        "browser/b.js": 'import { a } from "./a.js";\nexport const b = a + 1;\n',
    };
    const build = await stored(
        store,
        {
            name: "@example/cyclic",
            version: "2026.12.0",
            modules: cyclic,
            exports: { ".": "browser/a.js", "./b": "browser/b.js" },
            imports: [],
            stylesheets: [],
        },
        "library",
        crypto,
    );
    const image = await store.putImage(BuildImage.of(build, { [build]: {} }));
    const first = await new BuildLinker(store, "release").link("browser", [image], "static");
    const second = await new BuildLinker(store, "release").link("browser", [image], "static");

    // expect the chunks to import each other by stable digests, a dynamically and b statically
    const left = found(first.exports, "@example/cyclic").chunk;
    const right = found(first.exports, "@example/cyclic/b").chunk;
    const recorded = Object.fromEntries(
        [...first.chunks].map(([digest, chunk]) => [
            digest,
            { imports: chunk.imports, dynamicImports: chunk.dynamicImports },
        ]),
    );
    expect({ imports: await importsOf(first), recorded, digest: second.digest }).toEqual({
        imports: { [left]: [`./${right}.js`], [right]: [`./${left}.js`] },
        recorded: {
            [left]: { imports: [], dynamicImports: [right] },
            [right]: { imports: [left], dynamicImports: [] },
        },
        digest: first.digest,
    });
});

test("read a stored bundle back whole", async () => {
    // link, prune, read and link a platform again
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const image = await platform(store, VIEW, crypto);
    const linked = await new BuildLinker(store, "release").link("browser", [image], "static");
    await store.prune(0);
    const read = await BuildBundle.read(linked.digest, store);
    const again = await new BuildLinker(store, "release").link("browser", [image], "static");

    // expect the same bundle with one shared stylesheet
    const view = found(linked.exports, "@example/view");
    const stylesheet = present(view.stylesheets[0], "the view's stylesheet");
    expect({
        read: fields(read),
        again: again.digest,
        stylesheet: await text(linked.file(stylesheet)),
        stylesheets: [
            view.stylesheets,
            found(linked.exports, "@example/view/view.css").stylesheets,
        ],
    }).toEqual({
        read: fields(linked),
        again: linked.digest,
        stylesheet: ".view { color: red; }\n",
        stylesheets: [[stylesheet], [stylesheet]],
    });
});

test("link again only when browser code changes", async () => {
    // link a platform, the same with a server module, then with other browser code
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const outcomes = () =>
        simulation.telemetry.spans
            .filter((span) => span.name === "destack.build.link")
            .map((span) => span.attributes["destack.build.link.cache"]);
    const first = await new BuildLinker(store, "release").link(
        "browser",
        [await platform(store, VIEW, crypto)],
        "static",
    );
    const server = { ...VIEW, "server/index.js": "export const port = 80;\n" };
    const serverImage = await platform(store, server, crypto);
    const reused = await new BuildLinker(store, "release").link("browser", [serverImage], "static");
    const again = await new BuildLinker(store, "release").link("browser", [serverImage], "static");
    const browser = { ...VIEW, "browser/extra.js": "export const extra = 3;\n" };
    const changed = await new BuildLinker(store, "release").link(
        "browser",
        [await platform(store, browser, crypto)],
        "static",
    );

    // expect one link per browser change, the reused bundle bound to its own image
    expect({
        outcomes: outcomes(),
        reused: { ...fields(reused), digest: first.digest },
        images: reused.images,
        again: again.digest,
        extra:
            found(changed.exports, "@example/view/extra").chunk ===
            found(first.exports, "@example/view/extra").chunk,
    }).toEqual({
        outcomes: ["linked", "cached", "attached", "linked"],
        reused: fields(first),
        images: [serverImage],
        again: reused.digest,
        extra: false,
    });
});

test("link an app again only when code changes, the platform at each version too", async () => {
    // link a platform and an app over it at one version, then at the next
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const code = 'import { ViewModule } from "@example/view";\nexport const app = ViewModule;\n';
    const linked = [];
    for (const version of ["2026.12.0", "2026.12.1"]) {
        const platformImage = await platform(store, VIEW, crypto, version);
        const base = await new BuildLinker(store, "release").link(
            "browser",
            [platformImage],
            "static",
        );
        const appImage = await app(store, code, platformImage, crypto);
        linked.push({
            base,
            top: await new BuildLinker(store, "release").link("browser", [appImage], "dynamic"),
        });
    }
    const outcomes = simulation.telemetry.spans
        .filter((span) => span.name === "destack.build.link")
        .map((span) => span.attributes["destack.build.link.cache"]);

    // reuse the app's bundle at the next version, and link the platform that bundles its versions
    const [first, next] = [nth(linked, 0), nth(linked, 1)];
    expect({
        outcomes,
        chunks: [next.base, next.top].map((each) => [...each.chunks.keys()].toSorted()),
        isRebound: next.base.digest !== first.base.digest,
    }).toEqual({
        outcomes: ["linked", "linked", "linked", "cached"],
        chunks: [first.base, first.top].map((each) => [...each.chunks.keys()].toSorted()),
        isRebound: true,
    });
});

test("keep a cached bundle whole across a prune", async () => {
    // link a platform, prune, then link the same browser code under a server change
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const first = await new BuildLinker(store, "release").link(
        "browser",
        [await platform(store, VIEW, crypto)],
        "static",
    );
    await store.prune(0);
    const server = { ...VIEW, "server/index.js": "export const port = 80;\n" };
    const reused = await new BuildLinker(store, "release").link(
        "browser",
        [await platform(store, server, crypto)],
        "static",
    );

    // expect the same chunks and assets, read back from the store
    const read = await BuildBundle.read(reused.digest, store);
    expect({ ...fields(read), digest: first.digest }).toEqual(fields(first));
});

test("bundle an npm import the platform does not share", async () => {
    // link a view over signals over ticker
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const ticker = await stored(
        store,
        {
            name: "ticker",
            version: "1.0.0",
            modules: { "browser/index.js": "export const beat = 1;\n" },
            exports: { ".": "browser/index.js" },
            imports: [],
            stylesheets: [],
        },
        "library",
        crypto,
    );
    const signalsBuild = await stored(
        store,
        {
            ...signals("1.0.0"),
            modules: { "browser/index.js": 'export { beat as tick } from "ticker";\n' },
            imports: ["ticker"],
        },
        "library",
        crypto,
    );
    const view = await stored(
        store,
        {
            name: "@example/view",
            version: "2026.12.0",
            modules: { "browser/index.js": 'export { tick as both } from "signals";\n' },
            exports: { ".": "browser/index.js" },
            imports: ["signals"],
            stylesheets: [],
        },
        "library",
        crypto,
    );
    const image = await store.putImage(
        BuildImage.of(view, {
            [view]: { signals: signalsBuild },
            [signalsBuild]: { ticker },
            [ticker]: {},
        }),
    );
    const base = await new BuildLinker(store, "release").link("browser", [image], "static");

    // expect signals and ticker bundled
    expect([...base.exports.keys()].toSorted()).toEqual(["@example/view"]);
});

test("serve an app over the platform its layer ships", async () => {
    // link an app over one platform, then ship a changed platform in a layer
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-bundle-host-");
    await using distributor = await LocalBuildStore.temporary(environment);
    const firstImage = await platform(distributor, VIEW, crypto);
    const code = 'import { ViewModule } from "@example/view";\nexport const app = ViewModule;\n';
    const appImage = await app(distributor, code, firstImage, crypto);
    const published = await new BuildLinker(distributor, "release").link(
        "browser",
        [appImage],
        "dynamic",
    );
    const changed = {
        ...VIEW,
        "browser/index.js": `${VIEW["browser/index.js"]}export const added = 4;\n`,
    };
    const secondImage = await platform(distributor, changed, crypto);
    const second = await new BuildLinker(distributor, "release").link(
        "browser",
        [secondImage],
        "static",
    );
    const shipped = join(directory, "layer");
    await distributor.writeLayer([secondImage], [second.digest], shipped, "computer");

    // pull the app into a store over the layer and read its bundle
    await using fresh = await TestBuildStore.create(environment);
    const layered = new BuildStore({
        blobs: fresh.blobs,
        environment,
        layer: await BuildLayer.open(shipped, environment),
    });
    await layered.pull(
        distributor,
        { kind: "image", digest: appImage },
        "all",
        BuildOrigin.machine,
    );
    const bundle = await layered.bundle(appImage, "browser");

    // expect the published bundle bound to the shipped platform, its host module re-exporting the view
    const view = found(second.exports, "@example/view").chunk;
    expect({
        bundle: bundle.digest,
        host: bundle.host?.digest,
        stack: bundle.stack().map((each) => each.digest),
        module: await text(bundle.file("host/@example/view.js")),
    }).toEqual({
        bundle: published.digest,
        host: second.digest,
        stack: [published.digest, second.digest],
        module: `export * from "../../../chunk/${view}.js";\n`,
    });
});

test("load an app over a later platform beside a cache", async () => {
    // link an app, and bind it to a platform and a later one
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const linker = new BuildLinker(store, "release");
    const firstImage = await platform(store, VIEW, crypto);
    const added = `${VIEW["browser/index.js"]}export const added = 4;\n`;
    const secondImage = await platform(store, { ...VIEW, "browser/index.js": added }, crypto);
    const code = 'import { ViewModule } from "@example/view";\nexport const app = ViewModule;\n';
    const image = await app(store, code, firstImage, crypto);
    const linked = await linker.link("browser", [image], "dynamic");
    const first = await linker.link("browser", [firstImage], "static");
    const second = await linker.link("browser", [secondImage], "static");

    // load the entry as a worker does: without an import map, from a cache that never revalidates
    const cache = new Map<string, string | undefined>();
    const load = async (bundle: BuildBundle) => {
        const entry = found(bundle.exports, "@example/app").chunk;
        const loaded = new Set([bundle.pathname(`${entry}.js`, "")]);
        for (const pathname of loaded) {
            // read the file at its address
            const { path } = BuildBundle.locate(pathname) ?? {};
            const chunk = pathname.slice(`${OriginPath.chunk}/`.length);
            const source = path === undefined ? bundle.host?.file(chunk) : bundle.file(path);
            const module = cache.get(pathname) ?? (await text(source));
            cache.set(pathname, module);

            // follow its imports
            const url = new URL(pathname, "https://example.test");
            for (const [, specifier = ""] of module?.matchAll(/(?:from|import)\s*"([^"]+)"/gu) ??
                []) {
                loaded.add(new URL(specifier, url).pathname);
            }
        }

        return [...loaded].filter((pathname) => pathname.startsWith(`${OriginPath.chunk}/`));
    };

    // expect each load to reach the view of its own platform
    const views = [first, second].map((bundle) => {
        const { chunk } = found(bundle.exports, "@example/view");
        const { imports } = found(bundle.chunks, chunk);

        return [chunk, ...imports].map((each) => bundle.pathname(`${each}.js`, ""));
    });
    expect([await load(linked.bind(first)), await load(linked.bind(second))]).toEqual(views);
});

test("serve the files of a replaced layer for three days", async () => {
    // write a layer of one platform, then of a changed one over it after two and after three days
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = join(await files.makeTemporaryDirectory("test-bundle-served-"), "layer");
    const write = async (added: number, days: number) => {
        // write from a store of its own, as a fresh runner does
        await using store = await LocalBuildStore.temporary(environment);
        await simulation.sleep(days * 24 * 60 * 60_000);
        const index = `${VIEW["browser/index.js"]}export const added = ${String(added)};\n`;
        const image = await platform(store, { ...VIEW, "browser/index.js": index }, crypto);
        const bundle = await new BuildLinker(store, "release").link("browser", [image], "static");
        await store.writeLayer([image], [bundle.digest], directory, "computer");
        await store.pruneLayer(directory);

        return { bundle, layer: await BuildLayer.open(directory, environment) };
    };
    const first = await write(1, 0);
    const expected = await Promise.all(
        first.bundle.files().map(async ({ path }) => await text(first.bundle.file(path))),
    );
    const second = await write(2, 2);

    // read every file of the first bundle from the second layer
    const { digest } = first.bundle;
    const { layer } = second;
    const paths = first.bundle.files().map((file) => file.path);
    const contents = async (bundle: BuildBundle) =>
        await Promise.all(paths.map(async (path) => await text(bundle.file(path))));
    const replaced = await contents(await BuildBundle.layered(digest, layer, crypto));

    // write the second platform again after three more days, when the pages closed
    const third = await write(2, 3);

    expect({
        replaced,
        history: [first.layer, second.layer, third.layer].map((each) =>
            each.history.map((entry) => entry.digest),
        ),
        isRemoved: third.layer.size(digest) === undefined,
    }).toEqual({ replaced: expected, history: [[], [digest], []], isRemoved: true });
});

test("serve the files of a replaced layer from another store", async () => {
    // link a path to a layer of one platform
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const path = join(await files.makeTemporaryDirectory("test-bundle-stores-"), "layer");
    const link = async (store: LocalBuildStore, added: number) => {
        const index = `${VIEW["browser/index.js"]}export const added = ${String(added)};\n`;
        const image = await platform(store, { ...VIEW, "browser/index.js": index }, crypto);
        const bundle = await new BuildLinker(store, "release").link("browser", [image], "static");
        await store.linkLayer([image], [bundle.digest], path);

        return bundle;
    };
    await using older = await LocalBuildStore.temporary(environment);
    const first = await link(older, 1);

    // link it to a changed platform's layer from an empty store, as a new compiler key opens
    await using newer = await LocalBuildStore.temporary(environment);
    await link(newer, 2);

    // expect every file of the first bundle in the second layer
    const layer = await BuildLayer.open(path, environment);
    const replaced = await BuildBundle.layered(first.digest, layer, crypto);
    const read = async (bundle: BuildBundle) =>
        await Promise.all(
            first.files().map(async (file) => [file.path, await text(bundle.file(file.path))]),
        );
    expect(await read(replaced)).toEqual(await read(first));
});

test("refuse an app its layer's platform does not host", async () => {
    // link an app over a changed platform, then ship the unchanged one in a layer
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-bundle-unsupported-");
    await using distributor = await LocalBuildStore.temporary(environment);
    const changed = {
        ...VIEW,
        "browser/index.js": `${VIEW["browser/index.js"]}export const added = 4;\n`,
    };
    const nextImage = await platform(distributor, changed, crypto);
    const code = 'import { added } from "@example/view";\nexport const app = added;\n';
    const appImage = await app(distributor, code, nextImage, crypto);
    const linked = await new BuildLinker(distributor, "release").link(
        "browser",
        [appImage],
        "dynamic",
    );
    const platformImage = await platform(distributor, VIEW, crypto);
    const shipping = await new BuildLinker(distributor, "release").link(
        "browser",
        [platformImage],
        "static",
    );
    const shipped = join(directory, "layer");
    await distributor.writeLayer([platformImage], [shipping.digest], shipped, "computer");

    // pull the app into a store over the layer
    await using fresh = await TestBuildStore.create(environment);
    const layered = new BuildStore({
        blobs: fresh.blobs,
        environment,
        layer: await BuildLayer.open(shipped, environment),
    });
    await layered.pull(
        distributor,
        { kind: "image", digest: appImage },
        "all",
        BuildOrigin.machine,
    );

    // expect its bundle refused for the name the platform lacks
    await expect(layered.bundle(appImage, "browser")).rejects.toThrow(
        `bundle '${linked.digest}' is not supported: the host's '@example/view' does not export 'added'`,
    );
});

test("read shared files after a prune", async () => {
    // publish an app and its update, which share a chunk
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using source = await TestBuildStore.create(environment);
    await using target = await TestBuildStore.create(environment);
    const first = await publish(source, 1, environment.crypto);
    const second = await publish(source, 2, environment.crypto);

    // pull both, counting the files the update brings
    await target.pull(source, imageRoot(first), "all", BuildOrigin.machine);
    const sent: string[] = [];
    const counted: Pick<BuildStore, "closure"> = {
        async *closure(root, pull) {
            for await (const entry of source.closure(root, pull)) {
                sent.push(entry.path);
                yield entry;
            }
        },
    };
    await target.pull(counted, imageRoot(second), "all", BuildOrigin.machine, [imageRoot(first)]);

    // prune the app's first image
    await retainAlone(target, second, simulation);
    const updated = new Set(second.files().map((file) => file.digest));
    const shared = first.files().filter((file) => updated.has(file.digest));

    // expect the update whole, without a second transfer of the shared chunk
    expect({
        shared: shared.length,
        resent: shared.filter(({ digest }) =>
            sent.includes(BuildObject.path({ kind: "file", digest })),
        ),
        first: await target.contains(nth(first.images, 0)),
        attachments: await target.attachments(nth(second.images, 0)),
        content: await (await BuildBundle.newest(second, target)).content(),
    }).toEqual({
        shared: 1,
        resent: [],
        first: false,
        attachments: await source.attachments(nth(second.images, 0)),
        content: await second.content(),
    });
});

test("pull a damaged image again", async () => {
    // pull an app, then lose every attached file but its bundle's manifest
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using source = await TestBuildStore.create(environment);
    await using target = await TestBuildStore.create(environment);
    const bundle = await publish(source, 1, environment.crypto);
    const image = nth(bundle.images, 0);
    const root = imageRoot(bundle);
    const outcomes: unknown[] = [];
    for (const runtimes of ["all", ["browser"]] as const) {
        await target.pull(source, root, runtimes, BuildOrigin.machine);
        await loseFiles(target, bundle);
        await retainAlone(target, bundle, simulation);
        const isEarly = await target.isLoadable(root, runtimes);

        // pull it again
        await target.pull(source, root, runtimes, BuildOrigin.machine);
        outcomes.push({
            isEarly,
            isLoadable: await target.isLoadable(root, runtimes),
            attachments: await target.attachments(image),
            content: await (await BuildBundle.newest(bundle, target)).content(),
        });
    }

    // expect it whole after each pull
    const whole = {
        isEarly: false,
        isLoadable: true,
        attachments: await source.attachments(image),
        content: await bundle.content(),
    };
    expect(outcomes).toEqual([whole, whole]);
});

test("refuse an incomplete image", async () => {
    // publish an app, then lose every attached file but its bundle's manifest
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    await using source = await TestBuildStore.create(environment);
    await using target = await TestBuildStore.create(environment);
    const bundle = await publish(source, 1, environment.crypto);
    await loseFiles(source, bundle);

    // expect the pull refused and the image not loadable
    const root = imageRoot(bundle);
    const pulling = target.pull(source, root, "all", BuildOrigin.machine);
    const refused = await pulling.then(
        () => undefined,
        (error: unknown) => Failure.of(error).message,
    );
    expect({ refused, isLoadable: await target.isLoadable(root, "all") }).toEqual({
        refused: `files of image '${nth(bundle.images, 0)}' not found: its source lacks files of an attached bundle`,
        isLoadable: false,
    });
});

test("refuse bundles of another link or format as unsupported", async () => {
    // attach a manifest of the old format to an app below an older link key
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const code = 'import { ViewModule } from "@example/view";\nexport const app = ViewModule;\n';
    const image = await app(store, code, await platform(store, VIEW, crypto), crypto);
    const bytes = new TextEncoder().encode('{"format":"destack.build.bundle/1"}');
    const old = await PackageFile.describe(
        `bundle/15/${"0".repeat(64)}/manifest.json`,
        "application/json",
        bytes,
        crypto,
    );
    await store.write(BuildObject.files([{ digest: old.digest, bytes }]), BuildOrigin.machine);
    await store.attach(image, [old]);

    // expect the app's dynamic link and the old manifest refused as unsupported
    const link = { runtime: "browser", linkage: "dynamic", images: [image] } as const;
    expect([
        await refusal(BuildBundle.newest(link, store)),
        await refusal(BuildBundle.read(old.digest, store)),
    ]).toEqual([
        [
            "NOT_IMPLEMENTED",
            "BUNDLE_UNSUPPORTED",
            `bundle of image '${image}' for 'browser' is not supported: its publisher linked it another way`,
        ],
        [
            "NOT_IMPLEMENTED",
            "BUNDLE_UNSUPPORTED",
            `bundle '${old.digest}' is not supported: its format 'destack.build.bundle/1' is outside 'destack.build.bundle/7'`,
        ],
    ]);
});

test("share a layer's parses across its stores", async () => {
    // ship a platform in a layer, then open two stores over it
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-bundle-shared-");
    await using distributor = await LocalBuildStore.temporary(environment);
    const image = await platform(distributor, VIEW, crypto);
    const linked = await new BuildLinker(distributor, "release").link("browser", [image], "static");
    const shipped = join(directory, "layer");
    await distributor.writeLayer([image], [linked.digest], shipped, "computer");
    const layer = await BuildLayer.open(shipped, environment);
    await using first = await TestBuildStore.create(environment);
    await using second = await TestBuildStore.create(environment);
    const stores = [first, second].map(
        (each) => new BuildStore({ blobs: each.blobs, environment, layer }),
    );

    // read the platform bundle and the root's manifest and lists through each
    const root = (await distributor.image(image)).root;
    const read = await Promise.all(
        stores.map(async (store) => {
            const reader = await store.contents(root);

            return {
                platform: await store.platform("browser"),
                manifest: reader.manifest,
                files: await reader.files(),
            };
        }),
    );
    const [left, right] = read;

    // expect one parse of each, shared by both stores
    expect({
        platform: left?.platform.chunks === right?.platform.chunks,
        digest: left?.platform.digest,
        manifest: left?.manifest === right?.manifest,
        files: left?.files === right?.files,
    }).toEqual({ platform: true, digest: linked.digest, manifest: true, files: true });
});

test("ship a bundle in each machine's layer", async () => {
    // link a platform, then write it in each machine's layer
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-bundle-layer-");
    await using distributor = await LocalBuildStore.temporary(environment);
    const image = await platform(distributor, VIEW, crypto);
    const linked = await new BuildLinker(distributor, "release").link("browser", [image], "static");
    const [chunk] = [...linked.chunks.keys()];
    const map = `${present(chunk, "a chunk")}.js.map`;
    const read = async (machine: BuildLayerMachine) => {
        const shipped = join(directory, machine);
        await distributor.writeLayer([image], [linked.digest], shipped, machine);

        // read it back through a fresh store over the layer alone
        const layer = await BuildLayer.open(shipped, environment);
        await using fresh = await LocalBuildStore.temporary(environment);
        await using layered = await LocalBuildStore.of({
            blobs: fresh.blobs,
            directory: join(directory, `${machine}-store`),
            trees: LocalBuildStore.ownedTrees(join(directory, `${machine}-store`)),
            environment,
            layer,
        });

        // read the bundle and verify no source map is served
        const bundle = await BuildBundle.read(linked.digest, layered);

        return { bundles: layer.bundles, read: fields(bundle), map: bundle.file(map) };
    };

    // expect each layer to list the bundle with its link and omit source maps
    const link = {
        digest: linked.digest,
        runtime: linked.runtime,
        linkage: linked.linkage,
        images: linked.images,
    };
    const expected = { bundles: [link], read: fields(linked), map: undefined };
    expect({
        computer: await read("computer"),
        application: await read("application"),
    }).toEqual({
        computer: expected,
        application: expected,
    });
});

test("link a layer for the runtimes asked alone", async () => {
    // link a platform layer for browsers alone
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const image = await platform(store, VIEW, crypto);
    const bundles = await new BuildLinker(store, "release").layer([image], ["browser"]);

    // expect the browser platform bundle alone
    expect(bundles.map((bundle) => [bundle.runtime, bundle.linkage])).toEqual([
        ["browser", "static"],
    ]);
});

test("link a release app for the layer's runtimes alone", async () => {
    // ship a platform layer bundled for browsers only
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-bundle-release-");
    await using distributor = await LocalBuildStore.temporary(environment);
    const image = await platform(distributor, VIEW, crypto);
    const bundles = await new BuildLinker(distributor, "release").layer([image], ["browser"]);
    const shipped = join(directory, "layer");
    const digests = bundles.map((bundle) => bundle.digest);
    await distributor.writeLayer([image], digests, shipped, "computer");

    // link a release app with a Bun output over it
    const fixture = {
        name: APP.name,
        version: APP.version,
        modules: { "bun/index.js": "export const answer = 42;\n" },
        exports: { ".": "bun/index.js" },
        imports: [],
        stylesheets: [],
    };
    const build = await stored(distributor, fixture, "app", crypto, "bun");
    const release = await distributor.putImage(BuildImage.of(build, { [build]: {} }));
    await using fresh = await TestBuildStore.create(environment);
    const layered = new BuildStore({
        blobs: fresh.blobs,
        environment,
        layer: await BuildLayer.open(shipped, environment),
    });

    // expect no bundle for a runtime the app lacks
    expect(await new BuildLinker(distributor, "release").app(release, layered)).toEqual([]);
});

test("publish the builds' assets by name", async () => {
    // link a platform whose view library emits a font, then an app over it
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const font = { "browser/asset/type-Bq3x9Zk1.woff2": "type" };
    const platformImage = await platform(store, { ...VIEW, ...font }, crypto);
    const base = await new BuildLinker(store, "release").link("browser", [platformImage], "static");
    const code = 'import { ViewModule } from "@example/view";\nexport const app = [ViewModule];\n';
    const linked = await new BuildLinker(store, "release").link(
        "browser",
        [await app(store, code, platformImage, crypto)],
        "dynamic",
    );

    // expect the platform to publish the font by its name
    const path = BuildBundle.published("type-Bq3x9Zk1.woff2");
    expect({
        platform: await text(base.file(path)),
        app: linked.has(path),
    }).toEqual({ platform: "type", app: false });
});

test("serve an app's page over the platform", async () => {
    // link a platform, then an app that imports the view library
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    const base = await new BuildLinker(store, "release").link("browser", [platformImage], "static");
    const code = 'import { ViewModule } from "@example/view";\nexport const app = [ViewModule];\n';
    const image = await app(store, code, platformImage, crypto);
    const unbound = await new BuildLinker(store, "release").link("browser", [image], "dynamic");
    const linked = unbound.bind(base);
    const directory = `bundle.${image}.${base.digest}`;
    const head = linked.head("@example/app", "/base", "static");

    // expect the app's chunk, preloads, import map and stylesheet at their addresses below the base
    const view = found(base.exports, "@example/view");
    const viewImports = found(base.chunks, view.chunk).imports;
    const entry = found(linked.exports, "@example/app").chunk;
    const stylesheet = present(view.stylesheets[0], "the view's stylesheet");
    const content = await linked.content();
    expect({
        head,
        location: BuildBundle.locate(linked.pathname(`${entry}.js`, "")),
        host: await text(linked.file(BuildBundle.hostModule("@example/view"))),
        code: await text(linked.file(`${entry}.js`)),
        map: linked.file(`${entry}.js.map`),
        stylesheet: [await text(linked.file(stylesheet)), await text(base.file(stylesheet))],
        other: linked.file(`${view.chunk}.js`),
    }).toEqual({
        head: {
            script: `/base/.destack/${directory}/${entry}.js`,
            preloads: [view.chunk, ...viewImports].map((each) => `/base/.destack/chunk/${each}.js`),
            stylesheets: [base.pathname(stylesheet, "/base")],
            imports: {
                [`/base/.destack/${directory}/host/@example/view.js`]: `/base/.destack/chunk/${view.chunk}.js`,
            },
        },
        location: { image, host: base.digest, path: `${entry}.js` },
        host: `export * from "../../../chunk/${view.chunk}.js";\n`,
        code: found(content.chunks, entry).code,
        map: undefined,
        stylesheet: [undefined, ".view { color: red; }\n"],
        other: undefined,
    });
});

test("link the modules a page's URLs load", async () => {
    // link an app whose module starts a worker
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    const code =
        'export const worker = new URL("asset/worker.js", import.meta.url).href;\nexport const entry = new URL(`./device.js`, ``+import.meta.url).href;\n';
    const image = await app(store, code, platformImage, crypto, {
        "browser/asset/worker.js": "self.onmessage = () => {};\n",
        "browser/device.js": "export const serve = 1;\n",
    });
    const linked = await new BuildLinker(store, "release").link("browser", [image], "dynamic");

    // expect each URL to load its module's chunk
    const entry = found(linked.exports, "@example/app").chunk;
    const urls = (await linked.code(entry)).matchAll(/new URL\("\.\/(?<path>[^"]+)"/gu);
    const loaded = await Promise.all(
        [...urls].map((url) => text(linked.file(url.groups?.["path"] ?? ""))),
    );
    expect(loaded.map((chunk) => chunk?.split("\n")[0])).toEqual([
        "self.onmessage=()=>{};",
        "const e=1;export{e as serve};",
    ]);
});

test("link the files Vite preloads before a dynamic import", async () => {
    // link an app whose module preloads a stylesheet
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    const code =
        'const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./asset/style-B1.css"])))=>i.map(i=>d[i]);\nexport const deps = () => __vite__mapDeps([0]).map((dep) => new URL(dep, import.meta.url).href);\n';
    const image = await app(store, code, platformImage, crypto, {
        "browser/asset/style-B1.css": ".style { color: red; }\n",
    });
    const linked = await new BuildLinker(store, "release").link("browser", [image], "dynamic");

    // expect the preloaded path to load the published stylesheet
    const entry = found(linked.exports, "@example/app").chunk;
    const urls = (await linked.code(entry)).matchAll(/new URL\(`(?<path>[^`]+)`/gu);
    const published = BuildBundle.published("style-B1.css");
    expect({
        urls: [...urls].map((url) => url.groups?.["path"]),
        assets: found(linked.chunks, entry).assets,
        loads: linked.loads("@example/app"),
        stylesheet: await text(linked.file(published)),
    }).toEqual({
        urls: ["../asset/style-B1.css"],
        assets: [published],
        loads: [`${entry}.js`, published],
        stylesheet: ".style { color: red; }\n",
    });
});

test("leave a missing file out of a chunk", async () => {
    // link an app whose module loads a file its package does not have
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    const code = 'export const load = () => new URL("./missing.js", import.meta.url).href;\n';
    const image = await app(store, code, platformImage, crypto);
    const linked = await new BuildLinker(store, "release").link("browser", [image], "dynamic");

    // expect the chunk alone, at its address
    const entry = found(linked.exports, "@example/app").chunk;
    expect({
        assets: found(linked.chunks, entry).assets,
        loads: linked.loads("@example/app"),
        addresses: linked.addresses("@example/app", ""),
    }).toEqual({
        assets: [],
        loads: [`${entry}.js`],
        addresses: [`/.destack/chunk/${entry}.js`],
    });
});

test("leave a stylesheet off a page importing an empty module", async () => {
    // link a platform, then an app that imports only the view's empty types module
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    const base = await new BuildLinker(store, "release").link("browser", [platformImage], "static");
    const code = 'import "@example/view/types";\nexport const app = 1;\n';
    const linked = await new BuildLinker(store, "release").link(
        "browser",
        [await app(store, code, platformImage, crypto)],
        "dynamic",
    );

    // expect no stylesheet
    const head = linked.bind(base).head("@example/app", "", "static");
    expect(head.stylesheets).toEqual([]);
});

/** Read the code of an export's reachable chunks by file name. */
async function codeOf(bundle: BuildBundle, key: string): Promise<Map<string, string>> {
    const exported = present(bundle.exports.get(key), `export '${key}' of '${bundle.digest}'`);
    const seen = new Set<Digest>();
    const queue: Digest[] = [exported.chunk];
    const modules = new Map<string, string>();
    while (queue.length > 0) {
        const digest = queue.shift();
        if (digest === undefined || seen.has(digest)) {
            continue;
        }
        seen.add(digest);
        const chunk = present(bundle.chunks.get(digest), `chunk '${digest}'`);
        modules.set(`${digest}.js`, await bundle.code(digest));
        queue.push(...chunk.imports);
    }

    return modules;
}

test("keep app device workers out of the views shared chunk", async () => {
    // link an app with a device worker and two views sharing an object schema and a view helper
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const build = await stored(
        store,
        {
            name: "@example/app",
            version: "2026.12.0",
            modules: {
                "browser/object/item.js": 'export const item = "item";\n',
                "browser/view/shared.js":
                    'import { item } from "../object/item.js";\nexport const uiOnly = "UI_ONLY_MARKER" + item;\n',
                "browser/device.js": 'import { item } from "./object/item.js";\nexport { item };\n',
                "browser/view-a.js":
                    'import { item } from "./object/item.js";\nimport { uiOnly } from "./view/shared.js";\nexport const a = item + uiOnly;\n',
                "browser/view-b.js":
                    'import { item } from "./object/item.js";\nimport { uiOnly } from "./view/shared.js";\nexport const b = item + uiOnly;\n',
            },
            exports: {
                "./device": "browser/device.js",
                "./view/a": "browser/view-a.js",
                "./view/device": "browser/view-b.js",
            },
            imports: [],
            stylesheets: [],
        },
        "app",
        crypto,
    );
    const image = await store.putImage(BuildImage.of(build, { [build]: {} }));
    const linked = await new BuildLinker(store, "release").link("browser", [image], "dynamic");

    // confirm the device worker never reaches the views' shared UI helper
    const deviceModules = await codeOf(linked, "@example/app/device");
    const deviceCode = [...deviceModules.values()].join("\n");
    const viewCode = [...(await codeOf(linked, "@example/app/view/a")).values()].join("\n");
    expect({
        hasUiInDevice: deviceCode.includes("UI_ONLY_MARKER"),
        hasUiInView: viewCode.includes("UI_ONLY_MARKER"),
    }).toEqual({ hasUiInDevice: false, hasUiInView: true });
});

/** Write the sorted addresses of some chunks at an origin's root. */
function chunkPaths(chunks: readonly Digest[]): string[] {
    return [...new Set(chunks)].map((each) => `/.destack/chunk/${each}.js`).toSorted();
}

/** Write a view's module, importing a loader and a value its package shares. */
function sharing(name: string): string {
    return `import { load } from "./load.js";\nimport { shared } from "./shared.js";\nexport const ${name} = [load, shared];\n`;
}

test("start a page before the code its views share", async () => {
    // link an app whose page and two views share a loader
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const fixture = {
        name: APP.name,
        version: APP.version,
        modules: {
            "browser/load.js": "export const load = (start) => start();\n",
            "browser/shared.js": 'export const shared = "SHARED_MARKER";\n',
            "browser/page.js":
                'import { load } from "./load.js";\nawait load(() => import("./main.js"));\n',
            "browser/main.js": sharing("main"),
            "browser/other.js": sharing("other"),
        },
        exports: { "./view/main": "browser/page.js", "./view/other": "browser/other.js" },
        imports: [],
        stylesheets: [],
    };
    const view = {
        entrypoint: "browser/page.js",
        stylesheets: [],
        sandbox: {},
        routes: [],
        panels: [],
        actions: [],
        opens: [],
        categories: [],
        audience: "person" as const,
        packages: [],
        render: { mode: "client" as const, module: "browser/main.js" },
    };
    const build = await stored(store, fixture, "app", crypto, "browser", { main: view });
    const image = await store.putImage(BuildImage.of(build, { [build]: {} }));
    const linked = await new BuildLinker(store, "release").link("browser", [image], "dynamic");

    // follow the page's static imports, then read the view's
    const read = async (key: string) => {
        const { chunk } = found(linked.exports, key);
        const chunks = [chunk, ...found(linked.chunks, chunk).imports];

        return (await Promise.all(chunks.map((each) => linked.code(each)))).join("\n");
    };
    expect({
        page: (await read("@example/app/view/main")).includes("SHARED_MARKER"),
        view: (await read("@example/app/view/other")).includes("SHARED_MARKER"),
    }).toEqual({ page: false, view: true });

    // preload the view the entry starts, which its static imports leave out
    const entry = found(linked.exports, "@example/app/browser/page.js").chunk;
    const { imports, dynamicImports } = found(linked.chunks, entry);
    const started = dynamicImports.flatMap((each) => [each, ...found(linked.chunks, each).imports]);
    const preloads = (each: "static" | "mount" | "start") =>
        linked.head("@example/app/browser/page.js", "", each).preloads.toSorted();
    expect({
        started: dynamicImports.length,
        static: preloads("static"),
        mount: preloads("mount"),
        start: preloads("start"),
    }).toEqual({
        started: 1,
        static: chunkPaths(imports),
        mount: chunkPaths([...imports, ...started]),
        start: chunkPaths([...imports, ...started]),
    });
});

test("preload URL-loaded worker chunks only on start", async () => {
    // build an app whose entry references a worker chunk
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { crypto } = environment;
    await using store = await TestBuildStore.create(environment);
    const fixture = {
        name: "@example/app",
        version: "2026.12.0",
        modules: {
            "browser/page.js": [
                'const worker = new URL("./worker.js", import.meta.url);',
                'export const open = async () => [worker, await import("./main.js")];',
            ].join("\n"),
            "browser/main.js": 'export const mounted = "main";\n',
            "browser/worker.js": 'export const device = "worker";\n',
        },
        exports: {
            "./browser/page.js": "browser/page.js",
            "./browser/main.js": "browser/main.js",
            "./browser/worker.js": "browser/worker.js",
        },
        imports: [],
        stylesheets: [],
    };
    const build = await stored(store, fixture, "app", crypto, "browser");
    const image = await store.putImage(BuildImage.of(build, { [build]: {} }));
    const linked = await new BuildLinker(store, "release").link("browser", [image], "dynamic");

    // expect only start to include the worker chunk in preloads
    const entry = found(linked.exports, "@example/app/browser/page.js").chunk;
    const { imports, dynamicImports, urlImports = [] } = found(linked.chunks, entry);
    const started = dynamicImports.flatMap((each) => [each, ...found(linked.chunks, each).imports]);
    const worker = urlImports.flatMap((each) => [each, ...found(linked.chunks, each).imports]);
    const preloads = (each: "static" | "mount" | "start") =>
        linked.head("@example/app/browser/page.js", "", each).preloads.toSorted();
    expect({
        workers: urlImports.length,
        static: preloads("static"),
        mount: preloads("mount"),
        start: preloads("start"),
    }).toEqual({
        workers: 1,
        static: chunkPaths(imports),
        mount: chunkPaths([...imports, ...started]),
        start: chunkPaths([...imports, ...started, ...worker]),
    });
});

test("cache static bundles without attaching them to their first image", async () => {
    // link a static platform bundle and a dynamic app bundle
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { crypto } = environment;
    await using store = await TestBuildStore.create(environment);
    const platformImage = await platform(store, VIEW, crypto);
    const code = 'import { ViewModule } from "@example/view";\nexport const app = ViewModule;\n';
    const appImage = await app(store, code, platformImage, crypto);
    const linker = new BuildLinker(store, "release");
    const host = await linker.link("browser", [platformImage], "static");
    const dynamic = await linker.link("browser", [appImage], "dynamic");

    // confirm the static bundle is found via cache without polluting image attachments
    const refound = await BuildBundle.find(
        { runtime: "browser", linkage: "static", images: [platformImage] },
        store,
    );
    const platformAttachments = await store.attachments(platformImage);
    const appAttachments = await store.attachments(appImage);
    expect({
        refound: refound?.digest,
        platformAttachmentCount: platformAttachments.length,
        hasAppBundle: appAttachments.some((file) => BuildBundle.isKeyedPath(file.path)),
        dynamicDigest: dynamic.digest,
    }).toEqual({
        refound: host.digest,
        platformAttachmentCount: 0,
        hasAppBundle: true,
        dynamicDigest: dynamic.digest,
    });
});

test("import a grouped chunk of the host directly", async () => {
    // build six modules sharing one, two of them with an export of the same name
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { crypto } = environment;
    await using store = await TestBuildStore.create(environment);
    const long = JSON.stringify("x".repeat(5000));
    const short = JSON.stringify("x".repeat(2500));
    const shown = (name: string, other: string) =>
        `import { shared } from "./shared.js";\n${other}\nconst text = ${short};\nexport const ${name} = () => shared(text);\n`;
    const modules = {
        "browser/shared.js": `const text = ${long};\nexport const shared = (tag) => text + tag;\n`,
        "browser/button.js": shown("Button", 'export const Root = "button";'),
        "browser/dialog.js": shown("Dialog", 'export const Root = "dialog";'),
        "browser/bar.js": shown("Bar", 'export { Button } from "./button.js";'),
        "browser/sheet.js": shown("Sheet", 'export { Dialog } from "./dialog.js";'),
        "browser/list.js": shown("List", ""),
        "browser/table.js": shown("Table", ""),
    };
    const names = ["button", "dialog", "bar", "sheet", "list", "table"];
    const kit = await stored(
        store,
        {
            name: "@example/view",
            version: "2026.9.0",
            modules,
            exports: Object.fromEntries(names.map((name) => [`./${name}`, `browser/${name}.js`])),
            imports: [],
            stylesheets: [],
        },
        "library",
        crypto,
    );

    // build an app using the two exports of the same name
    const user = await stored(
        store,
        {
            name: "@example/app",
            version: "2026.9.0",
            modules: {
                "browser/index.js": [
                    'import { Button, Root } from "@example/view/button";',
                    'import { Dialog, Root as Other } from "@example/view/dialog";',
                    "export const result = [Button(), Root, Dialog(), Other];",
                    "",
                ].join("\n"),
            },
            exports: { ".": "browser/index.js" },
            imports: ["@example/view/button", "@example/view/dialog"],
            stylesheets: [],
        },
        "app",
        crypto,
    );

    // bind the app to the kit
    const linker = new BuildLinker(store, "release");
    const kitImage = await store.putImage(BuildImage.of(kit, { [kit]: {} }));
    const appImage = await store.putImage(
        BuildImage.of(user, { [user]: { "@example/view": kit }, [kit]: {} }),
    );
    const host = await linker.link("browser", [kitImage], "static");
    const bound = (await linker.link("browser", [appImage], "dynamic")).bind(host);

    // read what the app's chunk imports
    const { chunk } = found(bound.exports, "@example/app");
    const bytes = await present(bound.file(`${chunk}.js`), "the app's chunk");
    const imported = [...new TextDecoder().decode(bytes).matchAll(/from\s*["'](?<path>[^"']+)/gu)];

    // expect one chunk for both exports, imported and preloaded with its imports, without a map
    const target = found(host.exports, "@example/view/button").facade?.target;
    const { imports, preloads } = bound.head("@example/app", "", "static");
    const chunks = present(
        [...host.chunks].find(([digest]) => digest === target),
        "the chunk",
    )[1].imports;
    expect({
        targets: ["button", "dialog"].map(
            (name) => found(host.exports, `@example/view/${name}`).facade?.target,
        ),
        imported: imported.map((match) => match.groups?.["path"]),
        imports,
        preloads,
    }).toEqual({
        targets: [target, target],
        imported: [`../chunk/${target}.js`, `../chunk/${target}.js`],
        imports: undefined,
        preloads: [target, ...chunks].map((digest) => `/.destack/chunk/${digest}.js`),
    });
});

test("merge the stylesheets of a host", async () => {
    // build an export with two stylesheets, and one without
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { crypto } = environment;
    await using store = await TestBuildStore.create(environment);
    const build = await stored(
        store,
        {
            name: "@example/view",
            version: "2026.9.0",
            modules: {
                "browser/index.js": 'export const button = "ok";\n',
                "browser/empty.js": "export const empty = true;\n",
                "browser/theme.css": ".theme { color: black; }",
                "browser/ui.css": ".ui { padding: 4px; }",
            },
            exports: { ".": "browser/index.js", "./empty": "browser/empty.js" },
            imports: [],
            stylesheets: ["browser/theme.css", "browser/ui.css"],
        },
        "library",
        crypto,
    );
    const image = await store.putImage(BuildImage.of(build, { [build]: {} }));
    const host = await new BuildLinker(store, "release").link("browser", [image], "static");

    // expect one file with both, in order
    const { stylesheets } = found(host.exports, "@example/view");
    const sheets = await Promise.all(
        stylesheets.map(async (path) =>
            new TextDecoder().decode(await present(host.file(path), `file '${path}'`)),
        ),
    );
    expect({
        sheets,
        assets: [...host.assets.keys()],
        empty: found(host.exports, "@example/view/empty").stylesheets,
    }).toEqual({
        sheets: [".theme { color: black; }\n.ui { padding: 4px; }\n"],
        assets: stylesheets,
        empty: [],
    });
});

test("link @destack/view/service alone without shared chunk imports", async () => {
    // build a platform package whose service worker shares a helper with the main entry
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { crypto } = environment;
    await using store = await TestBuildStore.create(environment);
    const build = await stored(
        store,
        {
            name: "@destack/view",
            version: "2026.9.0",
            modules: {
                "browser/shared.js": 'export const shared = "shared-value";\n',
                "browser/index.js":
                    'import { shared } from "./shared.js";\nexport const view = shared;\n',
                "browser/service.js":
                    'import { shared } from "./shared.js";\nexport const worker = shared;\n',
            },
            exports: { ".": "browser/index.js", "./service": "browser/service.js" },
            imports: [],
            stylesheets: [],
        },
        "library",
        crypto,
    );
    const image = await store.putImage(BuildImage.of(build, { [build]: {} }));
    const host = await new BuildLinker(store, "release").link("browser", [image], "static");

    // read the service worker chunk
    const { chunk } = found(host.exports, "@destack/view/service");
    const { imports } = found(host.chunks, chunk);
    const code = await host.code(chunk);

    // expect one chunk with no relative chunk imports
    expect({
        imports,
        hasShared: code.includes("shared-value"),
        hasRelativeImport: /from\s*["']\.\//u.test(code),
    }).toEqual({
        imports: [],
        hasShared: true,
        hasRelativeImport: false,
    });
});

test("link @destack/view/baseline into a separate chunk", async () => {
    // build a shared runtime package with a baseline shim and a heavy sibling, plus view and a worker
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { crypto } = environment;
    await using store = await TestBuildStore.create(environment);
    const heavyPadding = "x".repeat(8_192);
    const runtime = await stored(
        store,
        {
            name: "@destack/environment",
            version: "2026.9.0",
            modules: {
                "browser/shim.js": 'export const baselineShim = "baseline-shim-marker";\n',
                "browser/heavy.js": `import { baselineShim } from "./shim.js";\nexport const heavySibling = baselineShim + "${heavyPadding}";\n`,
            },
            exports: {
                "./shim": "browser/shim.js",
                "./heavy": "browser/heavy.js",
            },
            imports: [],
            stylesheets: [],
        },
        "library",
        crypto,
    );
    const view = await stored(
        store,
        {
            name: "@destack/view",
            version: "2026.9.0",
            modules: {
                "browser/baseline.js":
                    'import { baselineShim } from "@destack/environment/shim";\nexport const baselineReady = baselineShim;\n',
                "browser/index.js":
                    'import { baselineReady } from "./baseline.js";\nimport { heavySibling } from "@destack/environment/heavy";\nexport const app = baselineReady + heavySibling;\n',
                "browser/worker.js":
                    'import { baselineReady } from "./baseline.js";\nexport const thread = baselineReady;\n',
            },
            exports: {
                ".": "browser/index.js",
                "./baseline": "browser/baseline.js",
                "./worker": "browser/worker.js",
            },
            imports: ["@destack/environment/shim", "@destack/environment/heavy"],
            stylesheets: [],
        },
        "library",
        crypto,
    );
    const runtimeImage = await store.putImage(BuildImage.of(runtime, { [runtime]: {} }));
    const viewImage = await store.putImage(
        BuildImage.of(view, {
            [view]: { "@destack/environment": runtime },
            [runtime]: {},
        }),
    );
    const host = await new BuildLinker(store, "release").link(
        "browser",
        [runtimeImage, viewImage],
        "static",
    );

    // read the baseline chunk, the worker entry, and every chunk's code
    const baseline = found(host.exports, "@destack/view/baseline");
    const target = baseline.facade?.target ?? baseline.chunk;
    const worker = found(host.exports, "@destack/view/worker");
    const targetChunk = found(host.chunks, target);
    const workerChunk = found(host.chunks, worker.chunk);
    const allCodes = await Promise.all(
        [...host.chunks.keys()].map(async (digest) => ({
            digest,
            code: await host.code(digest),
        })),
    );
    const targetCode = await host.code(target);
    const shimOwners = allCodes
        .filter(({ code }) => code.includes("baseline-shim-marker"))
        .map(({ digest }) => digest);

    // expect one chunk with the baseline and its shim alone, which the worker imports
    expect({
        baselineImports: targetChunk.imports,
        baselineHasShim: targetCode.includes("baseline-shim-marker"),
        baselineHasHeavy: targetCode.includes(heavyPadding),
        shimOwners,
        workerImportsBaseline: worker.chunk === target || workerChunk.imports.includes(target),
    }).toEqual({
        baselineImports: [],
        baselineHasShim: true,
        baselineHasHeavy: false,
        shimOwners: [target],
        workerImportsBaseline: true,
    });
});
