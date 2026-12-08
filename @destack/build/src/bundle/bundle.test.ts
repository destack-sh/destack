import type { Crypto } from "@destack/environment";
import { PackageId, PackageModule } from "@destack/package";
import {
    BuildImage,
    BuildListCache,
    BuildReader,
    BuildWriter,
    type PackageOutput,
    parseImports,
} from "@destack/package/manifest";
import { type Digest, found, present } from "@destack/schema";
import { Toolchain } from "@destack/check/toolchain";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { join } from "node:path";
import { BuildLayer } from "@destack/package/manifest";
import { LocalBuildStore } from "../store/local.ts";
import type { BuildStore } from "../store/store.ts";
import { TestBuildStore, testSimulation } from "../test/index.ts";
import { Bundle, BundleBlob, type BundleRuntime } from "./bundle.ts";
import { Compatibility } from "./compatibility.ts";
import { Linker } from "./link.ts";

/** The app the tests link over a platform. */
const APP = {
    id: PackageId.parse("package-00000000-0000-7000-8000-00000000b001"),
    name: "@example/app",
    version: "2026.12.0",
};

/** The package id of each fixture library. */
const IDS: ReadonlyMap<string, PackageId> = new Map([
    ["view", PackageId.parse("package-00000000-0000-7000-8000-00000000b002")],
    ["reactive", PackageId.parse("package-00000000-0000-7000-8000-00000000b003")],
    ["cyclic", PackageId.parse("package-00000000-0000-7000-8000-00000000b004")],
    ["worker", PackageId.parse("package-00000000-0000-7000-8000-00000000b005")],
    ["@example/schema", PackageId.parse("package-00000000-0000-7000-8000-00000000b006")],
]);

/** The declaration of a schema library's `present`, by what its second parameter takes. */
const PRESENT = {
    first: "export declare function present<Value>(value: Value | undefined, what: string): Value;\n",
    compatible:
        "export declare function present<Value>(value: Value | undefined, what?: string): Value;\n",
    breaking:
        "export declare function present<Value>(value: Value | undefined, what: { readonly name: string }): Value;\n",
};

/** The source of an app calling a schema library's `present` with a text. */
const PRESENTING =
    'import { present } from "@example/schema";\nexport const app: string = present("a", "a value");\n';

/** A view library's modules, which import a reactive library. */
const VIEW = {
    "browser/index.js":
        'import { signal } from "reactive";\nexport class ViewModule {}\nexport const both = signal;\n',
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
    /** Its version, which npm releases tell apart by. */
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
    runtime: BundleRuntime = "browser",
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
    const workload = {
        kind: "call" as const,
        entrypoint: ".",
        packages: [],
        resources: [],
        secrets: [],
        compute: {},
        sandbox: {},
    };
    const output: PackageOutput = {
        runtime,
        emit: true,
        workloads: runtime === "workerd" ? { main: workload } : {},
        views: {},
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
    const manifest = await writer.finish({
        destack: "2026.12.0",
        role,
        sideEffects: false,
        package:
            role === "app"
                ? APP
                : IDS.has(fixture.name)
                  ? { id: found(IDS, fixture.name), name: fixture.name, version: fixture.version }
                  : { name: fixture.name, version: fixture.version, integrity: "sha512-test" },
        outputs: { [runtime]: output },
        requires: Object.fromEntries(fixture.imports.map((name) => [name, "^1.0.0"])),
    });

    // store it from memory
    return await store.put(
        new BuildReader(
            manifest,
            async (path) => new Blob([found(bytes, path)]).stream(),
            crypto,
            new BuildListCache(),
        ),
    );
}

/** Store a platform of the view library and answer its image. */
async function platform(
    store: BuildStore,
    view: Readonly<Record<string, string>>,
    crypto: Crypto,
): Promise<Digest> {
    const reactive = await stored(
        store,
        {
            name: "reactive",
            version: "1.0.0",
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
            name: "view",
            version: "1.0.0",
            modules: view,
            exports: {
                ".": "browser/index.js",
                "./extra": "browser/extra.js",
                "./view.css": "browser/view.css",
                "./types": "browser/types.js",
            },
            imports: ["reactive"],
            stylesheets: ["browser/view.css"],
        },
        "library",
        crypto,
    );

    return await store.putImage(
        BuildImage.of(viewBuild, { [viewBuild]: { reactive }, [reactive]: {} }),
    );
}

/** Store a platform of a schema library shipping a declaration of `present`, and link it. */
async function schemaPlatform(
    store: BuildStore,
    declaration: string,
    crypto: Crypto,
): Promise<{ readonly image: Digest; readonly bundle: Bundle }> {
    // store the library with its declarations under a types export
    const exports = { ".": { types: "./types/index.d.ts", default: "./browser/index.js" } };
    const build = await stored(
        store,
        {
            name: "@example/schema",
            version: "2026.12.0",
            modules: {
                "browser/index.js": "export function present(value) {\n    return value;\n}\n",
                "types/index.d.ts": declaration,
                "package.json": JSON.stringify({
                    name: "@example/schema",
                    type: "module",
                    exports,
                }),
            },
            exports: { ".": "browser/index.js" },
            imports: [],
            stylesheets: [],
        },
        "library",
        crypto,
    );
    const image = await store.putImage(BuildImage.of(build, { [build]: {} }));

    return { image, bundle: await new Linker(store).link("browser", [image], []) };
}

/** Store an app presenting a text with a schema platform's library, linked over the platform. */
async function presentingApp(
    store: BuildStore,
    release: { readonly image: Digest; readonly bundle: Bundle },
    crypto: Crypto,
): Promise<Digest> {
    // store the app's module beside the source it compiled from
    const { root } = await store.image(release.image);
    const build = await stored(
        store,
        {
            name: APP.name,
            version: "1.0.0",
            modules: {
                "browser/index.js": PRESENTING.replace(": string", ""),
                "src/index.ts": PRESENTING,
                "package.json": JSON.stringify({ name: APP.name, type: "module" }),
            },
            exports: { ".": "browser/index.js" },
            imports: ["@example/schema"],
            stylesheets: [],
        },
        "app",
        crypto,
    );
    const image = await store.putImage(
        BuildImage.of(build, { [build]: { "@example/schema": root }, [root]: {} }),
    );
    await new Linker(store).link("browser", [image], [release.bundle]);

    return image;
}

/** Open a store over a layer shipping one platform, with an app's whole image pulled into it. */
async function machineOver(
    distributor: LocalBuildStore,
    release: { readonly image: Digest; readonly bundle: Bundle },
    image: Digest,
    stack: AsyncDisposableStack,
): Promise<LocalBuildStore> {
    // write the platform's layer
    const { environment } = distributor;
    const directory = await environment.files.makeTemporaryDirectory("test-bundle-machine-");
    stack.defer(() => environment.files.remove(directory, { recursive: true }));
    const shipped = join(directory, "layer");
    await distributor.writeLayer(
        [release.image],
        [release.bundle.digest],
        ["browser"],
        shipped,
        "linked",
    );

    // open a fresh store over it and pull the app with its source
    const fresh = stack.use(await LocalBuildStore.temporary(environment));
    const machine = stack.use(
        await LocalBuildStore.of({
            blobs: fresh.blobs,
            directory: join(directory, "store"),
            trees: LocalBuildStore.ownedTrees(join(directory, "store")),
            environment,
            layer: await BuildLayer.open(shipped, environment),
        }),
    );
    await machine.pull(distributor, { kind: "image", digest: image }, "all");

    return machine;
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
    const reactive = present(builds[root]?.["reactive"], "the reactive build");
    const appBuild = await stored(
        store,
        {
            name: APP.name,
            version: "1.0.0",
            modules: { "browser/index.js": code, ...files },
            exports: { ".": "browser/index.js" },
            imports: ["view", "reactive"],
            stylesheets: [],
        },
        "app",
        crypto,
    );

    return await store.putImage(
        BuildImage.of(appBuild, {
            [appBuild]: { view: root, reactive },
            [root]: { reactive },
            [reactive]: {},
        }),
    );
}

/** Refuse to start a process, as a cached check starts no compiler. */
function refuseSpawn(): never {
    throw new Error("a cached check starts no compiler");
}

/** List the specifiers each chunk of a bundle imports, by chunk. */
async function importsOf(bundle: Bundle): Promise<Record<string, string[]>> {
    const entries = await Promise.all(
        [...bundle.chunks].map(async ([digest, chunk]) => {
            const [imports] = await parseImports(await chunk.code.text());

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

/** Read a bundle's digest and fields, keyed for comparison. */
function fields(bundle: Bundle) {
    return {
        digest: bundle.digest,
        below: bundle.below,
        chunks: Object.fromEntries(bundle.chunks),
        exports: Object.fromEntries(bundle.exports),
        imports: Object.fromEntries(bundle.imports),
        assets: Object.fromEntries(bundle.assets),
    };
}

test("link an app over the platform", async () => {
    // link a platform, then an app that imports from it
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    const base = await new Linker(store).link("browser", [platformImage], []);
    const release = JSON.stringify(PackageModule.specifier(APP.id));
    const code = `import release from ${release};\nimport { ViewModule } from "view";\nimport { signal } from "reactive";\nexport const app = [release, ViewModule, signal];\n`;
    const linked = await new Linker(store).link(
        "browser",
        [await app(store, code, platformImage, crypto)],
        [base],
    );

    // expect the platform's exports, and the app's imports with its package module beside its chunks
    const view = found(base.exports, "view");
    const reactive = found(base.exports, "reactive");
    const entry = found(linked.exports, "@example/app").chunk;
    expect({
        exported: [...base.exports.keys()].toSorted(),
        names: [view.names, reactive.names],
        imports: Object.fromEntries(linked.imports),
        below: linked.below,
        chunks: await importsOf(linked),
    }).toEqual({
        exported: ["reactive", "view", "view/extra", "view/types", "view/view.css"],
        names: [["ViewModule", "both"], ["signal"]],
        imports: {
            reactive: { chunk: reactive.chunk, names: ["signal"] },
            view: { chunk: view.chunk, names: ["ViewModule"] },
        },
        below: [base.digest],
        chunks: {
            [entry]: [`./${PackageModule.path}`, `./${view.chunk}.js`, `./${reactive.chunk}.js`],
        },
    });
});

test("relink an app onto another platform and back", async () => {
    // relink an app onto a changed platform and back
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const firstImage = await platform(store, VIEW, crypto);
    const first = await new Linker(store).link("browser", [firstImage], []);
    const changed = {
        ...VIEW,
        "browser/index.js": `${VIEW["browser/index.js"]}export const added = 4;\n`,
    };
    const second = await new Linker(store).link(
        "browser",
        [await platform(store, changed, crypto)],
        [],
    );
    const code = 'import { ViewModule } from "view";\nexport const app = ViewModule;\n';
    const appImage = await app(store, code, firstImage, crypto);
    const linked = await new Linker(store).link("browser", [appImage], [first]);
    const moved = await new Linker(store).relink(linked, [second]);
    const back = await new Linker(store).relink(moved, [first]);

    // expect each relink attached to the app's image
    const entry = found(moved.exports, "@example/app").chunk;
    const attached = await Bundle.attached(appImage, store);
    expect({
        imports: await importsOf(moved),
        below: moved.below,
        isChanged: moved.digest !== linked.digest,
        back: back.digest,
        attached: attached.map((bundle) => bundle.digest).toSorted(),
        moved: (
            await Bundle.find(
                { runtime: "browser", images: [appImage], below: [second.digest] },
                store,
            )
        )?.digest,
    }).toEqual({
        imports: { [entry]: [`./${found(second.exports, "view").chunk}.js`] },
        below: [second.digest],
        isChanged: true,
        back: linked.digest,
        attached: [linked.digest, moved.digest].toSorted(),
        moved: moved.digest,
    });
});

test("relink a chunk past its external imports", async () => {
    // relink an app with a new external import onto another platform
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const firstImage = await platform(store, VIEW, crypto);
    const first = await new Linker(store).link("browser", [firstImage], []);
    const changed = {
        ...VIEW,
        "browser/index.js": `${VIEW["browser/index.js"]}export const added = 4;\n`,
    };
    const second = await new Linker(store).link(
        "browser",
        [await platform(store, changed, crypto)],
        [],
    );
    const code = 'import { ViewModule } from "view";\nexport const app = ViewModule;\n';
    const linked = await new Linker(store).link(
        "browser",
        [await app(store, code, firstImage, crypto)],
        [first],
    );
    const external = 'import "@example/app/package";\n';
    const extended = await Bundle.of(
        {
            runtime: linked.runtime,
            images: linked.images,
            below: linked.below,
            exports: linked.exports,
            imports: linked.imports,
            assets: linked.assets,
            chunks: new Map(
                await Promise.all(
                    [...linked.chunks].map(async ([digest, chunk]) => {
                        const prefixed = `${external}${await chunk.code.text()}`;
                        const blob = await BundleBlob.of(
                            new TextEncoder().encode(prefixed),
                            crypto,
                        );

                        return [digest, { ...chunk, code: blob }] as const;
                    }),
                ),
            ),
        },
        crypto,
    );
    const moved = await extended.relink([second], crypto);

    // expect the external import kept and the platform's chunk moved
    const entry = found(moved.exports, "@example/app").chunk;
    expect(await importsOf(moved)).toEqual({
        [entry]: ["@example/app/package", `./${found(second.exports, "view").chunk}.js`],
    });
});

test("relink an app over a compatible platform and leave it under a breaking one", async () => {
    // publish an app over a first platform, then install it over a compatible and a breaking one
    const environment = testHost();
    const { crypto } = environment;
    await using stack = new AsyncDisposableStack();
    const distributor = stack.use(await LocalBuildStore.temporary(environment));
    const first = await schemaPlatform(distributor, PRESENT.first, crypto);
    const compatible = await schemaPlatform(distributor, PRESENT.compatible, crypto);
    const breaking = await schemaPlatform(distributor, PRESENT.breaking, crypto);
    const presenting = await presentingApp(distributor, first, crypto);
    const checks: Compatibility[] = [];
    const installed = async (release: typeof first) => {
        // relink the app in a store shipping the platform, checking it with the workspace's compiler
        const machine = await machineOver(distributor, release, presenting, stack);
        await machine.relink(presenting, distributor, async (image, bundle) => {
            const toolchain = Toolchain.workspace();
            const check = await Compatibility.check(image, bundle, machine, toolchain, environment);
            checks.push(check);

            return check;
        });
        const bundle = await machine.bundle(presenting, "browser");

        return { below: bundle.below, lower: (await machine.below(bundle)).map(fields) };
    };

    // expect the app over the compatible platform, and over the first under the breaking one
    expect({
        compatible: await installed(compatible),
        breaking: await installed(breaking),
        checks: checks.map((check) => ({
            platform: check.platform,
            isCompatible: check.isCompatible,
            diagnostics: check.diagnostics,
        })),
    }).toEqual({
        compatible: { below: [compatible.bundle.digest], lower: [fields(compatible.bundle)] },
        breaking: { below: [first.bundle.digest], lower: [fields(first.bundle)] },
        checks: [
            { platform: compatible.bundle.digest, isCompatible: true, diagnostics: [] },
            {
                platform: breaking.bundle.digest,
                isCompatible: false,
                diagnostics: [
                    {
                        code: "TS2345",
                        message:
                            "Argument of type 'string' is not assignable to parameter of type '{ readonly name: string; }'.",
                        severity: "error",
                        filename: "src/index.ts",
                        labels: [{ span: { offset: 0, length: 0, line: 2, column: 41 } }],
                    },
                ],
            },
        ],
    });
});

test("read a pair's check from the store's cache", async () => {
    // check an app against a breaking platform twice, the second time without a compiler
    const environment = testHost();
    const { crypto } = environment;
    await using store = await LocalBuildStore.temporary(environment);
    const first = await schemaPlatform(store, PRESENT.first, crypto);
    const breaking = await schemaPlatform(store, PRESENT.breaking, crypto);
    const presenting = await presentingApp(store, first, crypto);
    const toolchain = Toolchain.workspace();
    const checked = await Compatibility.check(
        presenting,
        breaking.bundle,
        store,
        toolchain,
        environment,
    );
    const offline = { ...environment, process: { ...environment.process, spawn: refuseSpawn } };
    const cached = await Compatibility.check(
        presenting,
        breaking.bundle,
        store,
        toolchain,
        offline,
    );

    // expect the same diagnostics for the same pair
    expect({
        pair: [cached.app, cached.platform],
        isCompatible: cached.isCompatible,
        diagnostics: cached.diagnostics,
    }).toEqual({
        pair: [presenting, breaking.bundle.digest],
        isCompatible: false,
        diagnostics: checked.diagnostics,
    });
});

test("refuse a name the platform lacks", async () => {
    // relink an app onto a platform whose view library drops the name it imports
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const fullImage = await platform(store, VIEW, crypto);
    const full = await new Linker(store).link("browser", [fullImage], []);
    const dropped = { ...VIEW, "browser/index.js": "export const both = 1;\n" };
    const lacking = await new Linker(store).link(
        "browser",
        [await platform(store, dropped, crypto)],
        [],
    );
    const code = 'import { ViewModule } from "view";\nexport const app = ViewModule;\n';
    const linked = await new Linker(store).link(
        "browser",
        [await app(store, code, fullImage, crypto)],
        [full],
    );

    // expect the relink to name the missing export
    await expect(new Linker(store).relink(linked, [lacking])).rejects.toThrow(
        `bundle of '${linked.digest}' is invalid: 'view' does not export 'ViewModule'`,
    );
});

test("refuse a subpath the platform does not export", async () => {
    // link an app importing a module of the view library outside its exports
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    const base = await new Linker(store).link("browser", [platformImage], []);
    const code = 'import { extra } from "view/browser/extra.js";\nexport const app = extra;\n';
    const image = await app(store, code, platformImage, crypto);

    // expect the link to refuse the subpath
    await expect(new Linker(store).link("browser", [image], [base])).rejects.toThrow(
        "import 'view/browser/extra.js' is invalid: the bundles below do not export it",
    );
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
            name: "cyclic",
            version: "1.0.0",
            modules: cyclic,
            exports: { ".": "browser/a.js", "./b": "browser/b.js" },
            imports: [],
            stylesheets: [],
        },
        "library",
        crypto,
    );
    const image = await store.putImage(BuildImage.of(build, { [build]: {} }));
    const first = await new Linker(store).link("browser", [image], []);
    const second = await new Linker(store).link("browser", [image], []);

    // expect the chunks to import each other by stable digests
    const left = found(first.exports, "cyclic").chunk;
    const right = found(first.exports, "cyclic/b").chunk;
    expect({ imports: await importsOf(first), digest: second.digest }).toEqual({
        imports: { [left]: [`./${right}.js`], [right]: [`./${left}.js`] },
        digest: first.digest,
    });
});

test("read a stored bundle back whole", async () => {
    // link, prune, read and link a platform again
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const image = await platform(store, VIEW, crypto);
    const linked = await new Linker(store).link("browser", [image], []);
    await store.prune();
    const read = await Bundle.read(linked.digest, store);
    const again = await new Linker(store).link("browser", [image], []);

    // expect the same bundle with one shared stylesheet
    const view = found(linked.exports, "view");
    const stylesheet = present(view.stylesheets[0], "the view's stylesheet");
    expect({
        read: fields(read),
        again: again.digest,
        stylesheet: await found(linked.assets, stylesheet).text(),
        stylesheets: [view.stylesheets, found(linked.exports, "view/view.css").stylesheets],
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
    const first = await new Linker(store).link(
        "browser",
        [await platform(store, VIEW, crypto)],
        [],
    );
    const server = { ...VIEW, "server/index.js": "export const port = 80;\n" };
    const serverImage = await platform(store, server, crypto);
    const reused = await new Linker(store).link("browser", [serverImage], []);
    const again = await new Linker(store).link("browser", [serverImage], []);
    const browser = { ...VIEW, "browser/extra.js": "export const extra = 3;\n" };
    const changed = await new Linker(store).link(
        "browser",
        [await platform(store, browser, crypto)],
        [],
    );

    // expect one link per browser change, the reused bundle bound to its own image
    expect({
        outcomes: outcomes(),
        reused: { ...fields(reused), digest: first.digest },
        images: reused.images,
        again: again.digest,
        extra:
            found(changed.exports, "view/extra").chunk === found(first.exports, "view/extra").chunk,
    }).toEqual({
        outcomes: ["linked", "cached", "attached", "linked"],
        reused: fields(first),
        images: [serverImage],
        again: reused.digest,
        extra: false,
    });
});

test("keep a cached bundle whole across a prune", async () => {
    // link a platform, prune, then link the same browser code under a server change
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const first = await new Linker(store).link(
        "browser",
        [await platform(store, VIEW, crypto)],
        [],
    );
    await store.prune();
    const server = { ...VIEW, "server/index.js": "export const port = 80;\n" };
    const reused = await new Linker(store).link(
        "browser",
        [await platform(store, server, crypto)],
        [],
    );

    // expect the same chunks and assets, read back from the store
    const read = await Bundle.read(reused.digest, store);
    expect({ ...fields(read), digest: first.digest }).toEqual(fields(first));
});

test("share an npm release only at the same version", async () => {
    // link a platform of a view library over signals 2.0.0
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const second = await stored(store, signals("2.0.0"), "library", crypto);
    const first = await stored(store, signals("1.0.0"), "library", crypto);
    const view = await stored(
        store,
        {
            name: "view",
            version: "1.0.0",
            modules: { "browser/index.js": 'export { tick as both } from "signals";\n' },
            exports: { ".": "browser/index.js" },
            imports: ["signals"],
            stylesheets: [],
        },
        "library",
        crypto,
    );
    const platformImage = await store.putImage(
        BuildImage.of(view, { [view]: { signals: second }, [second]: {} }),
    );
    const base = await new Linker(store).link("browser", [platformImage], []);

    // link an app over it with each signals release
    const imported = async (release: Digest) => {
        const appBuild = await stored(
            store,
            {
                name: APP.name,
                version: APP.version,
                modules: {
                    "browser/index.js":
                        'import { tick } from "signals";\nimport { both } from "view";\nexport const pair = [tick, both];\n',
                },
                exports: { ".": "browser/index.js" },
                imports: ["view", "signals"],
                stylesheets: [],
            },
            "app",
            crypto,
        );
        const image = await store.putImage(
            BuildImage.of(appBuild, {
                [appBuild]: { view, signals: release },
                [view]: { signals: second },
                [release]: {},
                [second]: {},
            }),
        );
        const linked = await new Linker(store).link("browser", [image], [base]);

        return [...linked.imports.keys()].toSorted();
    };

    // expect the platform to share signals only at one version
    expect({
        exported: [...base.exports.keys()].toSorted(),
        same: await imported(second),
        other: await imported(first),
    }).toEqual({
        exported: ["signals@2.0.0", "view"],
        same: ["signals@2.0.0", "view"],
        other: ["view"],
    });
});

test("expose the bare imports of the platform's own packages alone", async () => {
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
            name: "view",
            version: "1.0.0",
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
    const base = await new Linker(store).link("browser", [image], []);

    // expect signals exposed, ticker bundled
    expect([...base.exports.keys()].toSorted()).toEqual(["signals@1.0.0", "view"]);
});

test("ship a bundle in each layer layout", async () => {
    // link a platform, then write it in a linked and a packed layer
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-bundle-layer-");
    await using distributor = await LocalBuildStore.temporary(environment);
    const image = await platform(distributor, VIEW, crypto);
    const linked = await new Linker(distributor).link("browser", [image], []);
    const read = async (layout: "linked" | "packed") => {
        const shipped = join(directory, layout);
        await distributor.writeLayer([image], [linked.digest], ["browser"], shipped, layout);

        // read it back through a fresh store over the layer alone
        const layer = await BuildLayer.open(shipped, environment);
        await using fresh = await LocalBuildStore.temporary(environment);
        await using layered = await LocalBuildStore.of({
            blobs: fresh.blobs,
            directory: join(directory, `${layout}-store`),
            trees: LocalBuildStore.ownedTrees(join(directory, `${layout}-store`)),
            environment,
            layer,
        });

        return {
            bundles: layer.bundles,
            read: fields(await Bundle.read(linked.digest, layered)),
        };
    };

    // expect each layer to list the bundle and give it back whole
    const expected = { bundles: [linked.digest], read: fields(linked) };
    expect({ linked: await read("linked"), packed: await read("packed") }).toEqual({
        linked: expected,
        packed: expected,
    });
});

test("serve an app's page over the platform", async () => {
    // link a platform, then an app that imports the view library
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    const base = await new Linker(store).link("browser", [platformImage], []);
    const code = 'import { ViewModule } from "view";\nexport const app = [ViewModule];\n';
    const linked = await new Linker(store).link(
        "browser",
        [await app(store, code, platformImage, crypto)],
        [base],
    );
    const head = await linked.head("@example/app", [base]);

    // expect the app's chunk, preloads and stylesheet
    const view = found(base.exports, "view");
    const reactive = found(base.exports, "reactive");
    const stylesheet = present(view.stylesheets[0], "the view's stylesheet");
    expect({
        head,
        code: await linked.blob(`${head.script}.js`)?.text(),
        map: await linked.blob(`${head.script}.js.map`)?.text(),
        stylesheet: [await linked.blob(stylesheet)?.text(), await base.blob(stylesheet)?.text()],
        other: linked.blob(`${view.chunk}.js`),
    }).toEqual({
        head: {
            script: found(linked.exports, "@example/app").chunk,
            preloads: [view.chunk, reactive.chunk],
            stylesheets: [stylesheet],
        },
        code: await found(linked.chunks, head.script).code.text(),
        map: await found(linked.chunks, head.script).map?.text(),
        stylesheet: [undefined, ".view { color: red; }\n"],
        other: undefined,
    });
});

test("link the modules a page's URLs load", async () => {
    // link an app whose module starts a worker with an entry, as a built view does
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    const base = await new Linker(store).link("browser", [platformImage], []);
    const code =
        'export const worker = new URL("asset/worker.js", import.meta.url).href;\nexport const entry = new URL(`./device.js`, ``+import.meta.url).href;\n';
    const image = await app(store, code, platformImage, crypto, {
        "browser/asset/worker.js": "self.onmessage = () => {};\n",
        "browser/device.js": "export const serve = 1;\n",
    });
    const linked = await new Linker(store).link("browser", [image], [base]);

    // expect each URL to load its module's chunk
    const entry = found(linked.exports, "@example/app").chunk;
    const linkedCode = await found(linked.chunks, entry).code.text();
    const urls = linkedCode.matchAll(/new URL\("\.\/(?<path>[^"]+)"/gu);
    const loaded = await Promise.all(
        [...urls].map(async (url) => await linked.blob(url.groups?.["path"] ?? "")?.text()),
    );
    expect(loaded.map((chunk) => chunk?.split("\n")[0])).toEqual([
        "self.onmessage=()=>{};",
        "const e=1;export{e as serve};",
    ]);
});

test("leave a stylesheet off a page importing an empty module", async () => {
    // link a platform, then an app that imports only the view's empty types module
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    const base = await new Linker(store).link("browser", [platformImage], []);
    const code = 'import "view/types";\nexport const app = 1;\n';
    const linked = await new Linker(store).link(
        "browser",
        [await app(store, code, platformImage, crypto)],
        [base],
    );

    // expect no stylesheet
    const head = await linked.head("@example/app", [base]);
    expect(head.stylesheets).toEqual([]);
});

test("refuse a head over other bundles below", async () => {
    // link an app over one platform, then ask its head over none
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    const base = await new Linker(store).link("browser", [platformImage], []);
    const code = 'import { ViewModule } from "view";\nexport const app = [ViewModule];\n';
    const linked = await new Linker(store).link(
        "browser",
        [await app(store, code, platformImage, crypto)],
        [base],
    );

    // expect the head to refuse the missing platform
    await expect(linked.head("@example/app", [])).rejects.toThrow(
        `head of '${linked.digest}' is invalid: bundled over '${base.digest}', not ''`,
    );
});

test("link a worker and refuse one over the limit", async () => {
    // link a small and a 10 MB worker
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const worker = async (code: string) => {
        const fixture = {
            name: "worker",
            version: "1.0.0",
            modules: { "workerd/index.js": code },
            exports: { ".": "workerd/index.js" },
            imports: [],
            stylesheets: [],
        };
        const build = await stored(store, fixture, "library", crypto, "workerd");

        return await store.putImage(BuildImage.of(build, { [build]: {} }));
    };
    const small = await new Linker(store).link(
        "workerd",
        [await worker("export const answer = 42;\n")],
        [],
    );
    const modules = await small.modules("worker", []);
    const large = new Linker(store).link(
        "workerd",
        [await worker(`export const text = "${"x".repeat(10_000_000)}";\n`)],
        [],
    );

    // read the small worker's chunk, and refuse the large one
    const { chunk } = present(small.exports.get("worker"), "the worker's export");
    expect(Object.fromEntries(modules)).toEqual({
        [`${chunk}.js`]: await present(small.chunks.get(chunk), "the worker's chunk").code.text(),
    });
    await expect(large).rejects.toMatchObject({
        message: "workload 'worker' is invalid: its code of '10000123' bytes exceeds '10000000'",
    });
});
