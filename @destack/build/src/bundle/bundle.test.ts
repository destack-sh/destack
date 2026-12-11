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
import { canonicalize, Digest, found, JsonValue, nth, present, toJsonShape } from "@destack/schema";
import { MediaType } from "@destack/package/file";
import { expect, refusal, test } from "@destack/test";
import { Failure } from "@destack/error";
import { join } from "node:path";
import { BuildLayer, type BuildLayerMachine } from "@destack/package/manifest";
import { LocalBuildStore } from "../store/local.ts";
import { BuildStore } from "../store/store.ts";
import { BuildObject } from "../store/object.ts";
import { TestBuildStore, testSimulation } from "../test/index.ts";
import { BuildBundle, BUNDLE_FORMAT, BuildBundleForm, type BuildBundleRuntime } from "./bundle.ts";
import { Linker } from "./link.ts";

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
]);

/** A view library's modules, which import a reactive library. */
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
    runtime: BuildBundleRuntime = "browser",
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
    const manifestBytes = await writer.finish({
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
            manifestBytes,
            async (path) => new Blob([found(bytes, path)]).stream(),
            crypto,
            new BuildListCache(),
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

/** Attach a bundle linked in one store to its image in another, as the previous format wrote it. */
async function previous(
    bundle: BuildBundle,
    below: readonly { readonly digest: Digest; readonly packageId: PackageId }[],
    from: BuildStore,
    to: BuildStore,
): Promise<Digest> {
    // write the form at the previous format over the forms below
    const { crypto } = to.environment;
    const form = JsonValue.object(
        JSON.parse(new TextDecoder().decode(await from.bytes(bundle.digest))),
    );
    const tag = `${BUNDLE_FORMAT.stem}/${BUNDLE_FORMAT.current - 1}`;
    const written = { ...form, format: tag, below: below.map((each) => each.digest) };
    const bytes = new TextEncoder().encode(canonicalize(written));
    const digest = await Digest.of(bytes, crypto);

    // copy its chunks and assets, and write the form beside them
    const files = bundle.files().filter((file) => file.digest !== bundle.digest);
    const copied = await Promise.all(
        files.map(async (file) => ({ digest: file.digest, bytes: await from.bytes(file.digest) })),
    );
    await to.write(BuildObject.files([...copied, { digest, bytes }]));

    // attach the form, its files and the forms below in its directory of the previous format
    const directory = `bundle/${String(BUNDLE_FORMAT.current - 1)}/${digest}/`;
    const listed = [
        { path: "bundle.json", digest, size: bytes.byteLength },
        ...files.map((file, index) => ({ ...file, size: nth(copied, index).bytes.byteLength })),
        ...(await Promise.all(
            below.map(async (each) => ({
                path: `below/${each.packageId}/${each.digest}.json`,
                digest: each.digest,
                size: (await to.bytes(each.digest)).byteLength,
            })),
        )),
    ];
    await to.attach(
        present(bundle.images[0], "an image"),
        listed.map((file) => ({
            path: `${directory}${file.path}`,
            digest: file.digest,
            size: file.size,
            mediaType: MediaType.of(file.path),
        })),
    );

    return digest;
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

/** Read a bundle's digest and fields, keyed for comparison. */
function fields(bundle: BuildBundle) {
    return {
        digest: bundle.digest,
        below: bundle.below.map((each) => each.digest),
        chunks: Object.fromEntries(bundle.chunks),
        exports: Object.fromEntries(bundle.exports),
        imports: Object.fromEntries(bundle.imports),
        assets: Object.fromEntries(bundle.assets),
    };
}

test("digest the bundle's form beside its format", async () => {
    // pin the shape's digest beside its tag: a changed shape takes a raised number and a new digest
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    expect(await BUNDLE_FORMAT.describe(toJsonShape(BuildBundleForm), crypto)).toEqual({
        format: "destack.build.bundle/12",
        oldest: 11,
        digest: "dd8ac79a45dd002bd3ae404057f51e375741dfbb1a9e44f21bd866c8df9ac928",
    });
});

test("link an app over the platform", async () => {
    // link a platform, then an app that imports from it
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    const base = await new Linker(store).link("browser", [platformImage], []);
    const release = JSON.stringify(PackageModule.specifier(APP.id));
    const code = `import release from ${release};\nimport { ViewModule } from "@example/view";\nimport { signal } from "@example/reactive";\nexport const app = [release, ViewModule, signal];\n`;
    const linked = await new Linker(store).link(
        "browser",
        [await app(store, code, platformImage, crypto)],
        [base],
    );

    // expect the platform's exports, and the app's imports with its package module beside its chunks
    const view = found(base.exports, "@example/view");
    const reactive = found(base.exports, "@example/reactive");
    const entry = found(linked.exports, "@example/app").chunk;
    expect({
        exported: [...base.exports.keys()].toSorted(),
        names: [view.names, reactive.names],
        imports: Object.fromEntries(linked.imports),
        below: linked.below.map((each) => each.digest),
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
        imports: {
            "@example/reactive": { chunk: reactive.chunk, names: ["signal"] },
            "@example/view": { chunk: view.chunk, names: ["ViewModule"] },
        },
        below: [base.digest],
        chunks: {
            [entry]: [`./${PackageModule.path}`, `./${view.chunk}.js`, `./${reactive.chunk}.js`],
        },
    });
});

test("attach the forms of the bundles below and read them back", async () => {
    // link a platform, then an app over it
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    const base = await new Linker(store).link("browser", [platformImage], []);
    const code = 'import { ViewModule } from "@example/view";\nexport const app = ViewModule;\n';
    const appImage = await app(store, code, platformImage, crypto);
    const linked = await new Linker(store).link("browser", [appImage], [base]);

    // read the app image's attachments below its bundle, their form, and its package
    const directory = await BuildBundle.directory(linked, crypto);
    const attachments = await store.attachments(appImage);
    const below = attachments
        .filter((file) => file.path.startsWith(`${directory}below/`))
        .map((file) => ({ path: file.path, digest: file.digest }));
    const form = await BuildBundle.read(base.digest, store);
    const { package: released } = await store.get((await store.image(platformImage)).root);
    if (!("id" in released)) {
        throw new TypeError(`platform image '${platformImage}' is npm release '${released.name}'`);
    }
    const packageId = released.id;

    // read the app's bundle back with the bundles below it
    const read = (await BuildBundle.read(linked.digest, store)).below.map((each) => each.digest);

    // expect the platform's form under its package beside the app's bundle
    expect({ below, read, images: form.images }).toEqual({
        below: [
            { path: `${directory}below/${packageId}/${base.digest}.json`, digest: base.digest },
        ],
        read: [base.digest],
        images: [platformImage],
    });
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
    const forward = await new Linker(store).link("browser", [platformImage, appImage], []);
    const reversed = await new Linker(store).link("browser", [appImage, platformImage], []);

    // expect one bundle over the images in one order, as builds finish in any order
    expect({ digest: reversed.digest, images: reversed.images }).toEqual({
        digest: forward.digest,
        images: [platformImage, appImage].toSorted(),
    });
});

test("refuse a subpath the platform does not export", async () => {
    // link an app importing a module of the view library outside its exports
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    const base = await new Linker(store).link("browser", [platformImage], []);
    const code =
        'import { extra } from "@example/view/browser/extra.js";\nexport const app = extra;\n';
    const image = await app(store, code, platformImage, crypto);

    // expect the link to refuse the subpath
    await expect(new Linker(store).link("browser", [image], [base])).rejects.toThrow(
        "import '@example/view/browser/extra.js' is invalid: the bundles below do not export it",
    );
});

test("refuse two builds of one package, even with a bundle of the same code cached", async () => {
    // link a platform, then store a newer release of the library it builds over
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    await new Linker(store).link("browser", [platformImage], []);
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
    await expect(new Linker(store).link("browser", images, [])).rejects.toThrow(
        `image of '${reactive}' is invalid: it has two builds of package '${found(IDS, "@example/reactive")}'`,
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
    const first = await new Linker(store).link("browser", [image], []);
    const second = await new Linker(store).link("browser", [image], []);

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
    const linked = await new Linker(store).link("browser", [image], []);
    await store.prune();
    const read = await BuildBundle.read(linked.digest, store);
    const again = await new Linker(store).link("browser", [image], []);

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

test("refuse an attached bundle of an older format", async () => {
    // attach a linked platform's form as the older format would have stored it
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const image = await platform(store, VIEW, crypto);
    const linked = await new Linker(store).link("browser", [image], []);
    const form = BuildBundleForm.parse(
        JSON.parse(new TextDecoder().decode(await store.bytes(linked.digest))),
    );
    const older = `destack.build.bundle/${BUNDLE_FORMAT.oldest - 1}`;
    const bytes = new TextEncoder().encode(JSON.stringify({ ...form, format: older }));
    const path = `bundle/${BUNDLE_FORMAT.oldest - 1}/${linked.digest}/bundle.json`;
    await store.attachBytes(image, [{ path, bytes, mediaType: "application/json" }]);

    // expect the format's refusal, where an unread directory would report no bundle
    const digest = await Digest.of(bytes, crypto);
    const range = `this reads 'destack.build.bundle/${BUNDLE_FORMAT.oldest}' to '${BUNDLE_FORMAT.tag}'`;
    expect((await refusal(BuildBundle.attached(image, store))).slice(1)).toEqual([
        "BUNDLE_INVALID",
        `bundle '${digest}' is invalid: 'format: format '${older}' is not supported: ${range}'`,
    ]);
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

test("link again only when code changes, not when the version does", async () => {
    // link a platform and an app over it at one version, then at the next
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const code = 'import { ViewModule } from "@example/view";\nexport const app = ViewModule;\n';
    const linked = [];
    for (const version of ["2026.12.0", "2026.12.1"]) {
        const platformImage = await platform(store, VIEW, crypto, version);
        const base = await new Linker(store).link("browser", [platformImage], []);
        const appImage = await app(store, code, platformImage, crypto);
        linked.push({ base, top: await new Linker(store).link("browser", [appImage], [base]) });
    }
    const outcomes = simulation.telemetry.spans
        .filter((span) => span.name === "destack.build.link")
        .map((span) => span.attributes["destack.build.link.cache"]);

    // reuse both bundles at the next version, the app bound to the platform bundle of its version
    const [first, next] = [nth(linked, 0), nth(linked, 1)];
    expect({
        outcomes,
        chunks: [next.base, next.top].map((each) => [...each.chunks.keys()].toSorted()),
        below: next.top.below.map((each) => each.digest),
        isRebound: next.base.digest !== first.base.digest,
    }).toEqual({
        outcomes: ["linked", "linked", "cached", "cached"],
        chunks: [first.base, first.top].map((each) => [...each.chunks.keys()].toSorted()),
        below: [next.base.digest],
        isRebound: true,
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
    const base = await new Linker(store).link("browser", [image], []);

    // expect signals and ticker bundled
    expect([...base.exports.keys()].toSorted()).toEqual(["@example/view"]);
});

test("serve an app over the platform it was linked with", async () => {
    // publish an app linked over one platform, then ship a changed platform in a layer
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-bundle-below-");
    await using distributor = await LocalBuildStore.temporary(environment);
    const firstImage = await platform(distributor, VIEW, crypto);
    const first = await new Linker(distributor).link("browser", [firstImage], []);
    const code = 'import { ViewModule } from "@example/view";\nexport const app = ViewModule;\n';
    const appImage = await app(distributor, code, firstImage, crypto);
    const published = await new Linker(distributor).link("browser", [appImage], [first]);
    const changed = {
        ...VIEW,
        "browser/index.js": `${VIEW["browser/index.js"]}export const added = 4;\n`,
    };
    const secondImage = await platform(distributor, changed, crypto);
    const second = await new Linker(distributor).link("browser", [secondImage], []);
    const shipped = join(directory, "layer");
    await distributor.writeLayer([secondImage], [second.digest], shipped, "computer");

    // pull the app into a store over the layer, as a machine does
    await using fresh = await TestBuildStore.create(environment);
    const layered = new BuildStore({
        blobs: fresh.blobs,
        environment,
        layer: await BuildLayer.open(shipped, environment),
    });
    await layered.pull(distributor, { kind: "image", digest: appImage }, "all");

    // read its bundle, pull the missing platform image below it, then list what is missing again
    const bundle = await layered.bundle(appImage, "browser");
    const missing = await bundle.missing(layered);
    for (const each of missing) {
        await layered.pull(distributor, { kind: "image", digest: each.image }, "all");
    }
    const again = await bundle.missing(layered);
    const view = found(first.exports, "@example/view").chunk;
    const { package: released } = await distributor.get((await distributor.image(firstImage)).root);
    if (!("id" in released)) {
        throw new TypeError(`platform image '${firstImage}' is npm release '${released.name}'`);
    }

    // expect the published bundle over the first platform, missing its image once, read whole
    expect({
        bundle: bundle.digest,
        below: bundle.below.map((each) => each.digest),
        missing,
        again,
        code: await nth(bundle.below, 0).code(view),
    }).toEqual({
        bundle: published.digest,
        below: [first.digest],
        missing: [{ packageId: released.id, image: firstImage }],
        again: [],
        code: await first.code(view),
    });
});

test("serve an app linked at the previous bundle format after the platform rolls", async () => {
    // link an app over one platform in a store of the previous release, and copy both at its format
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-bundle-previous-");
    await using linking = await LocalBuildStore.temporary(environment);
    await using distributor = await LocalBuildStore.temporary(environment);
    const code = 'import { ViewModule } from "@example/view";\nexport const app = ViewModule;\n';
    const firstImage = await platform(linking, VIEW, crypto);
    const appImage = await app(linking, code, firstImage, crypto);
    const first = await new Linker(linking).link("browser", [firstImage], []);
    const linked = await new Linker(linking).link("browser", [appImage], [first]);
    await platform(distributor, VIEW, crypto);
    await app(distributor, code, firstImage, crypto);
    const { package: released } = await distributor.get((await distributor.image(firstImage)).root);
    if (!("id" in released)) {
        throw new TypeError(`platform image '${firstImage}' is npm release '${released.name}'`);
    }
    const platformForm = await previous(first, [], linking, distributor);
    const below = [{ digest: platformForm, packageId: released.id }];
    const appForm = await previous(linked, below, linking, distributor);

    // roll the platform: ship a changed one in a layer at the current format
    const changed = {
        ...VIEW,
        "browser/index.js": `${VIEW["browser/index.js"]}export const added = 4;\n`,
    };
    const secondImage = await platform(distributor, changed, crypto);
    const second = await new Linker(distributor).link("browser", [secondImage], []);
    const shipped = join(directory, "layer");
    await distributor.writeLayer([secondImage], [second.digest], shipped, "computer");

    // pull the app and its platform into a store over the layer, as a machine does, and read its bundle
    await using fresh = await TestBuildStore.create(environment);
    const layered = new BuildStore({
        blobs: fresh.blobs,
        environment,
        layer: await BuildLayer.open(shipped, environment),
    });
    await layered.pull(distributor, { kind: "image", digest: appImage }, "all");
    await layered.pull(distributor, { kind: "image", digest: firstImage }, "all");
    const bundle = await layered.bundle(appImage, "browser");
    const view = found(first.exports, "@example/view").chunk;

    // serve the app's published bundle over its own platform
    expect({
        bundle: bundle.digest,
        below: bundle.below.map((each) => each.digest),
        missing: await bundle.missing(layered),
        code: await nth(bundle.below, 0).code(view),
    }).toEqual({
        bundle: appForm,
        below: [platformForm],
        missing: [],
        code: await first.code(view),
    });
});

test("share a layer's parses across its stores", async () => {
    // ship a platform in a layer, then open two stores over it
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-bundle-shared-");
    await using distributor = await LocalBuildStore.temporary(environment);
    const image = await platform(distributor, VIEW, crypto);
    const linked = await new Linker(distributor).link("browser", [image], []);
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

    // expect one parse of each, which both stores share
    expect({
        platform: left?.platform === right?.platform,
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
    const linked = await new Linker(distributor).link("browser", [image], []);
    const mapped = [...linked.chunks].find(([, chunk]) => chunk.map !== undefined);
    const map = `${present(mapped, "a mapped chunk")[0]}.js.map`;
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

        // read the bundle and its source map, which a cloud layer refuses as not found
        const bundle = await BuildBundle.read(linked.digest, layered);
        const source = await present(bundle.file(map), "the source map").then(
            (bytes) => bytes.byteLength,
            (error: unknown) => {
                const { code, reason, message } = Failure.of(error);

                return [code, reason, message];
            },
        );

        return { bundles: layer.bundles, read: fields(bundle), source };
    };

    // expect each layer to list the bundle with its link and give it back, the cloud layer without its maps
    const size = (await present(linked.file(map), "the source map")).byteLength;
    const link = {
        digest: linked.digest,
        runtime: linked.runtime,
        images: linked.images,
        below: [],
    };
    const expected = { bundles: [link], read: fields(linked), source: size };
    expect({
        computer: await read("computer"),
        cloud: await read("cloud"),
    }).toEqual({
        computer: expected,
        cloud: {
            ...expected,
            source: [
                "NOT_FOUND",
                "SOURCE_MAP_NOT_FOUND",
                `source map '${map}' not found: the cloud layer dropped its source maps`,
            ],
        },
    });
});

test("link a layer for the runtimes asked alone", async () => {
    // link a platform layer for browsers alone
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const image = await platform(store, VIEW, crypto);
    const bundles = await new Linker(store).layer([image], ["browser"]);

    // expect the browser platform bundle alone
    expect(bundles.map((bundle) => [bundle.runtime, bundle.below.length])).toEqual([
        ["browser", 0],
    ]);
});

test("link a release app for the layer's runtimes alone", async () => {
    // ship a platform layer bundled for browsers alone, as a development layer is
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files, crypto } = environment;
    const directory = await files.makeTemporaryDirectory("test-bundle-release-");
    await using distributor = await LocalBuildStore.temporary(environment);
    const image = await platform(distributor, VIEW, crypto);
    const bundles = await new Linker(distributor).layer([image], ["browser"]);
    const shipped = join(directory, "layer");
    const digests = bundles.map((bundle) => bundle.digest);
    await distributor.writeLayer([image], digests, shipped, "computer");

    // link a release app with a worker over it
    const fixture = {
        name: APP.name,
        version: APP.version,
        modules: { "workerd/index.js": "export const answer = 42;\n" },
        exports: { ".": "workerd/index.js" },
        imports: [],
        stylesheets: [],
    };
    const build = await stored(distributor, fixture, "app", crypto, "workerd");
    const release = await distributor.putImage(BuildImage.of(build, { [build]: {} }));
    await using fresh = await TestBuildStore.create(environment);
    const layered = new BuildStore({
        blobs: fresh.blobs,
        environment,
        layer: await BuildLayer.open(shipped, environment),
    });

    // expect no bundle, as the layer bundles no runtime the app has code for
    expect(await new Linker(distributor).app(release, layered)).toEqual([]);
});

test("publish the builds' assets by name", async () => {
    // link a platform whose view library emits a font, then an app over it
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const font = { "browser/asset/type-Bq3x9Zk1.woff2": "type" };
    const platformImage = await platform(store, { ...VIEW, ...font }, crypto);
    const base = await new Linker(store).link("browser", [platformImage], []);
    const code = 'import { ViewModule } from "@example/view";\nexport const app = [ViewModule];\n';
    const linked = await new Linker(store).link(
        "browser",
        [await app(store, code, platformImage, crypto)],
        [base],
    );

    // expect the platform to carry the font by its name, which the app leaves to it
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
    const base = await new Linker(store).link("browser", [platformImage], []);
    const code = 'import { ViewModule } from "@example/view";\nexport const app = [ViewModule];\n';
    const linked = await new Linker(store).link(
        "browser",
        [await app(store, code, platformImage, crypto)],
        [base],
    );
    const head = linked.head("@example/app");

    // expect the app's chunk, preloads and stylesheet
    const view = found(base.exports, "@example/view");
    const reactive = found(base.exports, "@example/reactive");
    const stylesheet = present(view.stylesheets[0], "the view's stylesheet");
    const content = await linked.content();
    expect({
        head,
        code: await text(linked.file(`${head.script}.js`)),
        map: await text(linked.file(`${head.script}.js.map`)),
        stylesheet: [await text(linked.file(stylesheet)), await text(base.file(stylesheet))],
        other: linked.file(`${view.chunk}.js`),
    }).toEqual({
        head: {
            script: found(linked.exports, "@example/app").chunk,
            preloads: [view.chunk, reactive.chunk],
            stylesheets: [stylesheet],
        },
        code: found(content.chunks, head.script).code,
        map: found(content.chunks, head.script).map,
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
    // link an app whose module preloads a stylesheet, as Vite writes it
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    const base = await new Linker(store).link("browser", [platformImage], []);
    const code =
        'const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./asset/style-B1.css"])))=>i.map(i=>d[i]);\nexport const deps = () => __vite__mapDeps([0]).map((dep) => new URL(dep, import.meta.url).href);\n';
    const image = await app(store, code, platformImage, crypto, {
        "browser/asset/style-B1.css": ".style { color: red; }\n",
    });
    const linked = await new Linker(store).link("browser", [image], [base]);

    // expect the preloaded path to load the stylesheet from the bundle
    const entry = found(linked.exports, "@example/app").chunk;
    const urls = (await linked.code(entry)).matchAll(/new URL\(`(?<path>[^`]+)`/gu);
    const loaded = await Promise.all(
        [...urls].map((url) => text(linked.file(url.groups?.["path"] ?? ""))),
    );
    expect(loaded).toEqual([".style { color: red; }\n"]);
});

test("leave a stylesheet off a page importing an empty module", async () => {
    // link a platform, then an app that imports only the view's empty types module
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const platformImage = await platform(store, VIEW, crypto);
    const base = await new Linker(store).link("browser", [platformImage], []);
    const code = 'import "@example/view/types";\nexport const app = 1;\n';
    const linked = await new Linker(store).link(
        "browser",
        [await app(store, code, platformImage, crypto)],
        [base],
    );

    // expect no stylesheet
    const head = linked.head("@example/app");
    expect(head.stylesheets).toEqual([]);
});

test("link a worker and refuse one over the limit", async () => {
    // link a small and a 10 MB worker
    await using simulation = testSimulation();
    const { crypto } = simulation.environment("test");
    await using store = await TestBuildStore.create(simulation.environment("test"));
    const worker = async (code: string) => {
        const fixture = {
            name: "@example/worker",
            version: "2026.12.0",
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
    const modules = await small.modules("@example/worker");
    const large = new Linker(store).link(
        "workerd",
        [await worker(`export const text = "${"x".repeat(67_108_864)}";\n`)],
        [],
    );

    // read the small worker's chunk, and refuse the large one
    const { chunk } = present(small.exports.get("@example/worker"), "the worker's export");
    expect(Object.fromEntries(modules)).toEqual({
        [`${chunk}.js`]: await small.code(chunk),
    });
    await expect(large).rejects.toMatchObject({
        message:
            "workload '@example/worker' is invalid: its code of '67108987' bytes exceeds '67108864'",
    });
});
