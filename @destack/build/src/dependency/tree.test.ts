import { join, relative } from "node:path";
import { Digest, present, schema } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { NpmInstallation } from "./npm.ts";
import { testSimulation } from "../test/world.ts";
import { copy, hoisted, writeStore } from "./test/store.ts";
import { BuildTree } from "./tree.ts";
import { LocalBuildStore } from "../store/local.ts";

/** The toolchain identity the packages key by. */
const CONTEXT = Digest.parse("802596258260ddeb8be4565d4ec5b9afd34a32b950022f39c64bcda3ac575316");

/** The default export of a module. */
const DefaultExport = schema.looseObject({ default: schema.unknown() });

/** Encode a value as a JSON file's bytes. */
function encode(value: unknown): Uint8Array {
    return new TextEncoder().encode(JSON.stringify(value));
}

/** Settle a tree's check of a specifier as done or refused. */
function attempt(tree: BuildTree, specifier: string) {
    return refusal(() => tree.refuseInternal(specifier));
}

/** The scope of a compile's tree. */
const COMPILE = { kind: "compile" } as const;

test("place npm packages with peers", async () => {
    // install a renderer
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const { root, locked } = await writeStore(
        {
            renderer: {
                manifest: {
                    main: "index.js",
                    peerDependencies: { core: "1.0.0", theme: "1.0.0" },
                    peerDependenciesMeta: { theme: { optional: true } },
                },
                files: { "index.js": 'module.exports = "rendered with " + require("core");\n' },
            },
            core: {
                manifest: { main: "index.js" },
                files: { "index.js": 'module.exports = "core";\n' },
            },
            styler: {
                manifest: { main: "index.js", peerDependencies: { core: "1.0.0" } },
                files: { "index.js": 'module.exports = "styled with " + require("core");\n' },
                links: ["core"],
            },
            store: {
                manifest: { main: "index.js", dependencies: { lists: "1.0.0" } },
                files: { "index.js": 'module.exports = require("lists");\n' },
                links: ["lists"],
            },
            lists: {
                manifest: { main: "index.js", peerDependencies: { store: "1.0.0" } },
                files: { "index.js": 'module.exports = typeof require("store");\n' },
            },
        },
        files,
    );
    await using store = await LocalBuildStore.temporary(environment);
    const installation = new NpmInstallation(locked, store, CONTEXT, (run) => run(), environment);
    const build = async (name: string) =>
        await installation.store(await installation.open(copy(root, name)), "production");
    const [renderer, core, lists, styler] = [
        await build("renderer"),
        await build("core"),
        await build("store"),
        await build("styler"),
    ];
    const listed = await installation.store(
        await installation.open(copy(root, "lists")),
        "production",
    );

    // place the renderer
    const tree = await BuildTree.materialize(
        store,
        ...hoisted({ renderer, core, store: lists, lists: listed }),
        join(root, "tree"),
        COMPILE,
    );
    const exported = async (name: string) =>
        DefaultExport.parse(await import(join(present(tree.directories[name], name), "index.js")))
            .default;

    // place the styler with its core
    const peered = await BuildTree.materialize(
        store,
        ...hoisted({ styler, core }),
        join(root, "peered"),
        COMPILE,
    );
    const styled = DefaultExport.parse(
        await import(join(present(peered.directories["styler"], "styler"), "index.js")),
    ).default;
    const lacking = await refusal(
        BuildTree.materialize(store, ...hoisted({ renderer }), join(root, "lacking"), COMPILE),
    );
    expect({
        renderer: await exported("renderer"),
        store: await exported("store"),
        styled,
        lacking,
    }).toEqual({
        renderer: "rendered with core",
        store: "object",
        styled: "styled with core",
        lacking: [
            "BAD_REQUEST",
            "DEPENDENCY_INVALID",
            "peer 'core' of 'renderer' is invalid: missing in its dependent",
        ],
    });
});

test("place running trees", async () => {
    // install a store package depending on a list package, each shipping its types beside its module
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const { files } = environment;
    const { root, locked } = await writeStore(
        {
            store: {
                manifest: { main: "index.js", dependencies: { lists: "1.0.0" } },
                files: {
                    "index.js": 'module.exports = require("lists");\n',
                    "index.d.ts": "export declare const lists: string;\n",
                },
                links: ["lists"],
            },
            lists: {
                manifest: { main: "index.js" },
                files: {
                    "index.js": 'module.exports = "lists";\n',
                    "index.d.ts": "export declare const value: string;\n",
                },
            },
        },
        files,
    );
    await using store = await LocalBuildStore.temporary(environment);
    const installation = new NpmInstallation(locked, store, CONTEXT, (run) => run(), environment);
    const opened = await installation.open(copy(root, "store"));
    const npmPackage = await installation.store(opened, "production");
    const lists = await installation.store(
        present(opened.dependencies.get("lists"), "lists"),
        "production",
    );

    // materialize both packages
    const directory = join(root, "run");
    const tree = await BuildTree.materialize(
        store,
        ...hoisted({ store: npmPackage, lists }),
        directory,
        {
            kind: "run",
            runtime: "bun",
            closure: new Set([npmPackage.manifest, lists.manifest]),
        },
    );
    const placed = present(tree.directories["store"], "the store npmPackage");

    // place the module but not its types, under roots named by the runtime, and list both roots
    expect({
        exported: DefaultExport.parse(await import(join(placed, "index.js"))).default,
        isTyped: await files.exists(join(placed, "index.d.ts")),
        roots: (await tree.roots(files)).map((each) => relative(directory, each)),
    }).toEqual({
        exported: "lists",
        isTyped: false,
        roots: [
            `${lists.manifest}.v8.bun`,
            `${npmPackage.manifest}+${await Digest.json([`${npmPackage.manifest} lists ${lists.manifest}`], environment.crypto)}.v8.bun`,
        ].toSorted(),
    });
});

test("guard internal exports", async () => {
    // place a dependency with a public and an internal export
    await using simulation = testSimulation();
    const { files } = simulation.environment("test");
    const directory = await files.makeTemporaryDirectory("tree-");
    await files.writeFile(
        join(directory, "package.json"),
        encode({
            name: "@example/store",
            exports: { ".": { bun: "./index.js" }, "./server": { bun: "./server.js" } },
        }),
    );
    await files.writeFile(
        join(directory, "destack.json"),
        encode({
            $schema: "https://destack.app/schemas/2026.11.0/destack.json",
            id: "package-01996ab0-0000-7000-8000-0000000000a1",
            role: "library",
            language: "typescript",
            runtimes: ["bun"],
            exports: { "./server": { internal: true } },
        }),
    );

    // read the tree from outside the dependency's workspace, and from within it
    const directories = { "@example/store": directory };
    const outside = await BuildTree.read(directories, files);
    const within = await BuildTree.read(directories, files, ["@example/store"]);
    // refuse the internal export from outside alone
    expect({
        public: await attempt(outside, "@example/store"),
        outside: await attempt(outside, "@example/store/server"),
        within: await attempt(within, "@example/store/server"),
    }).toEqual({
        public: "done",
        outside: [
            "BAD_REQUEST",
            "DEPENDENCY_INVALID",
            "dependency '@example/store/server' is invalid: internal to the platform",
        ],
        within: "done",
    });
});

test("read authored and emitted export runtimes", async () => {
    // place a source package declaring runtimes per export, beside a workload export its build adds
    await using simulation = testSimulation();
    const { files } = simulation.environment("test");
    const directory = await files.makeTemporaryDirectory("tree-");
    await files.writeFile(
        join(directory, "package.json"),
        encode({
            name: "@example/notes",
            exports: {
                ".": { bun: "./index.js" },
                "./workload/view": { bun: "./view.js", workerd: "./view.worker.js" },
            },
        }),
    );
    await files.writeFile(
        join(directory, "destack.json"),
        encode({
            $schema: "https://destack.app/schemas/2026.11.0/destack.json",
            id: "package-01996ab0-0000-7000-8000-0000000000a2",
            role: "app",
            language: "typescript",
            exports: { ".": { runtimes: ["bun", "browser"] } },
        }),
    );

    // read the authored export, the entrypoint an extension emits, and an export none declares
    const tree = await BuildTree.read({ "@example/notes": directory }, files);
    const entrypoints = { "./objects": ["browser"] } as const;
    expect({
        authored: tree.runtimes("@example/notes", entrypoints),
        emitted: tree.runtimes("@example/notes/objects", entrypoints),
        undeclared: await refusal(() => tree.runtimes("@example/notes/workload/view", entrypoints)),
    }).toEqual({
        authored: ["bun", "browser"],
        emitted: ["browser"],
        undeclared: [
            "BAD_REQUEST",
            "DEPENDENCY_INVALID",
            "subpath './workload/view' is invalid: missing export in '@example/notes'",
        ],
    });
});
