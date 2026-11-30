// @vitest-environment node
import { expect, refusal, test } from "@destack/test";
import { present, schema, Version } from "@destack/schema";
import { fileURLToPath } from "node:url";
import { Workspace, CompilerPool } from "@destack/build";
import { testStore, testSimulation } from "@destack/build/test";
import { ACTION_KIND } from "@destack/object";
import { VIEW_KIND } from "../declare/view.ts";
import { PackageVersion, type DeclarationDescription } from "@destack/package";
import type { Compilation, Plugin, PluginOption } from "@destack/package/build";
import { destackTheme } from "@destack/theme/declare";
import { viewExtension } from "./build.ts";
import { viewPlugins } from "./plugin.ts";
import { Toolchain } from "@destack/check/toolchain";
import { join } from "node:path";
import { testHost } from "@destack/test/host";

/** The notebook package, which declares a notebooks view. */
const NOTEBOOK = fileURLToPath(new URL("../../tests/fixture/notebook/", import.meta.url));

/** The notes app, which installs the notebook's views. */
const NOTES = fileURLToPath(new URL("../../tests/fixture/notes/", import.meta.url));

/** The path a page loads development modules below. */
const DEVELOPMENT = "/.destack/development";

/** The token Vite's client sends when it opens its hot update socket. */
const TOKEN_PATTERN = /const wsToken = "([^"]+)"/u;

/** A message on Vite's hot update socket, by its type. */
const HotMessage = schema.looseObject({
    type: schema.string(),
    updates: schema
        .array(schema.looseObject({ type: schema.string(), path: schema.string() }))
        .exactOptional(),
});

/** Flatten plugin options into their plugins, refusing pending ones. */
function flatten(options: readonly PluginOption[]): Plugin[] {
    const plugins: Plugin[] = [];
    for (const option of options) {
        // descend into nested options
        if (Array.isArray(option)) {
            plugins.push(...flatten(option));
        }
        // refuse plugins still loading
        else if (option instanceof Promise) {
            throw new TypeError("plugin is still loading");
        }
        // keep plugins, skipping disabled ones
        else if (option !== false && option !== null && option !== undefined) {
            plugins.push(option);
        }
    }

    return plugins;
}

/** Call a plugin hook's handler outside a bundler, without a plugin context. */
function invoke(
    hook: Plugin["load"] | Plugin["transform"],
    parameters: readonly string[],
): unknown {
    // require an object hook
    if (hook === undefined || typeof hook === "function") {
        throw new TypeError("expected an object hook");
    }

    return Reflect.apply(hook.handler, undefined, parameters);
}

test("split each view into a browser chunk, starting the device worker from its start module alone", async () => {
    // build the notebook package's browser output
    await using simulation = testSimulation();
    await using store = await testStore();
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const workspacePackage = await (await Workspace.open(NOTEBOOK, compilers)).package();
    const dependencies = await workspacePackage.storeDependencies({});
    const { build } = await compilers.use(NOTEBOOK, (compiler) =>
        compiler.build({
            directory: NOTEBOOK,
            dependencies,
            links: {},
            outputs: { browser: { kind: "module", runtime: "browser" } },
        }),
    );

    // describe the view's chunk, its export and the example page
    const output = build.manifest.outputs["browser"];
    if (output === undefined) {
        throw new TypeError("missing browser output");
    }
    const entrypoint = output.views["notebooks"]?.entrypoint ?? "";

    // list the device worker's own modules
    const workers = (await build.files())
        .map((file) => file.path)
        .filter((path) => path.startsWith("output/browser/asset/") && path.endsWith(".js"))
        .map((path) => path.slice("output/browser/asset/".length).replace(/-[\w-]{8}\.js$/u, ""));
    expect([
        Object.keys(output.views),
        output.example !== undefined,
        output.exports["./view/notebooks"]?.path === entrypoint,
        entrypoint === "output/browser/view-notebooks.js",
        workers.toSorted(),
    ]).toEqual([["notebooks"], true, true, true, ["worker"]]);
});

test("derive the view workload rendering an app's client views on each server output", async () => {
    // build the notes app, whose views render on the client
    await using simulation = testSimulation();
    await using store = await testStore();
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const version = Version.first(simulation.environment("test").clock.now());
    const workspace = await Workspace.open(NOTES, compilers, { version });
    const images = await (await workspace.package()).images({});
    const { image } = present(images.get("@example/view-notes"), "the app's image");
    const { manifest } = await store.root(image);

    // expect a view workload on Bun and workerd, and none in the browser
    const workloads = Object.fromEntries(
        Object.values(manifest.outputs).map((output) => [
            output.runtime,
            [
                Object.keys(output.workloads),
                Object.keys(output.exports).filter((subpath) => subpath.startsWith("./workload/")),
            ],
        ]),
    );
    expect(workloads).toEqual({
        browser: [[], []],
        bun: [["view"], ["./workload/view"]],
        workerd: [["view"], ["./workload/view"]],
    });
});

test("link an app's image, inlining the builtins it runs with", async () => {
    // build and link the notes app
    await using simulation = testSimulation();
    await using store = await testStore();
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const version = Version.first(simulation.environment("test").clock.now());
    const workspace = await Workspace.open(NOTES, compilers, { version });
    const images = await (await workspace.package()).images({});
    const { image } = present(images.get("@example/view-notes"), "the app's image");
    const root = await store.root(image);

    // read the linked root's browser modules and source maps
    const scripts = (await root.files()).filter(
        (file) => file.path.startsWith("output/browser/") && /\.[cm]?js$/u.test(file.path),
    );
    const mapped = new Set((await root.sourceMaps()).map((each) => each.generated));
    const unmapped = scripts
        .filter((file) => file.size > 0 && !mapped.has(file.path))
        .map((file) => file.path);
    // expect source maps for all but the facades and the worker start
    expect(unmapped).toEqual([
        "output/browser/asset/worker-CkluHXXU.js",
        "output/browser/shared/P3Pd_6ND.js",
        "output/browser/src/object/index.js",
        "output/browser/src/view/index.js",
    ]);

    // expect the exports to import nothing, every builtin inlined
    const output = present(root.manifest.outputs["browser"], "the browser output");
    const imported = Object.values(output.exports).flatMap((each) => each.imports);
    expect({
        exports: Object.keys(output.exports).toSorted(),
        imported: [...new Set(imported)].toSorted(),
    }).toEqual({
        exports: ["./device", "./object", "./objects", "./package", "./view", "./view/notebooks"],
        imported: [],
    });
});

test("generate a view's mount with its theme, actions and capabilities", async () => {
    // compile a package with a view, a theme, three actions, the network and the camera
    const owner = PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-00000000000c",
        name: "@example/app",
        version: "2026.9.0",
    });
    const kind = PackageVersion.parse({
        id: VIEW_KIND.packageId,
        name: "@destack/view",
        version: "2026.9.0",
    });
    const objects = PackageVersion.parse({
        id: ACTION_KIND.packageId,
        name: "@destack/object",
        version: "2026.9.0",
    });
    const view: DeclarationDescription = {
        name: "main",
        kind: "view",
        package: kind,
        symbol: { package: owner, symbol: { module: "src/view.ts", name: "main" } },
        source: { file: "src/view.ts", line: 0, column: 0 },
        description: {
            presents: [{ packageId: owner.id, type: "note", priority: "default" }],
            opens: [{ packageId: owner.id, type: "note" }],
            categories: ["home"],
            audience: "person",
            packages: [],
            render: { mode: "client" },
        },
    };
    const declared = (
        declaration: "theme" | "action",
        declaring: PackageVersion,
        name: string,
        description: DeclarationDescription["description"],
    ): DeclarationDescription => ({
        ...view,
        name,
        kind: declaration,
        package: declaration === "theme" ? destackTheme.package : objects,
        symbol: { package: declaring, symbol: { module: "src/view.ts", name } },
        description,
    });
    const action = (
        name: string,
        declaring: PackageVersion,
        keybinding?: string,
        isCall = true,
    ) => ({
        package: declaring,
        name,
        title: { package: declaring.id, id: name, source: name, values: {} },
        ...(keybinding === undefined
            ? {}
            : { keybinding: { key: [keybinding], mac: [keybinding] } }),
        focus: "page",
        ...(isCall
            ? { call: { packageId: owner.id, type: "note", method: name, input: {}, inputs: [] } }
            : {}),
    });
    const ocean = { name: "ocean", package: owner };
    const entries = new Map<string, string>();
    const compilation: Compilation = {
        package: owner,
        directory: "/package",
        exports: {},
        requires: new Set(),
        packages: new Map(),
        runtime: "browser",
        sandbox: { network: { connect: ["api.github.com"] }, camera: {} },
        declarations: [
            view,
            {
                ...view,
                name: "note",
                kind: "object",
                package: objects,
                symbol: { package: owner, symbol: { module: "src/note.ts", name: "note" } },
                description: {},
            },
            declared("theme", owner, "ocean", ocean),
            declared("action", owner, "complete", action("complete", owner, "mod+enter")),
            declared("action", owner, "archive", action("archive", owner)),
            declared("action", owner, "zoom", action("zoom", owner, "mod+=", false)),
            declared("action", kind, "pin", action("pin", kind)),
        ],
        locate: (declaration) =>
            declaration.kind === "object"
                ? { file: "/package/src/note.ts", export: "note" }
                : { file: "/package/src/view.ts", export: "main" },
        definitions: async () => [],
        entry: (entrypoint, module) => entries.set(entrypoint, module),
    };
    if (viewExtension.compile === undefined || viewExtension.describe === undefined) {
        throw new TypeError("expected the view build to compile and describe");
    }
    const plugins = flatten(viewExtension.compile(compilation));

    // load the entry's module through the view's plugin
    const mount = plugins.find((plugin) => plugin.name === "@destack/view");
    const module = entries.get("./view/main");
    const loaded: unknown = await invoke(mount?.load, [`\0${module}`]);
    const device: unknown = await invoke(mount?.load, ["\0virtual:@destack/view/device"]);
    if (typeof loaded !== "string" || typeof device !== "string") {
        throw new TypeError("expected the view's and the device's module sources");
    }

    // expect the view to use only the camera
    const described = viewExtension.describe(compilation, {
        exports: { "./view/main": "output/browser/view-main.js" },
        declarations: () => [],
        stylesheets: () => ["output/browser/view-main.css"],
    });

    // expect the mount's theme, actions and device worker
    const actions = [
        {
            packageId: owner.id,
            name: "complete",
            description: action("complete", owner, "mod+enter"),
        },
        { packageId: owner.id, name: "archive", description: action("archive", owner) },
    ];
    expect([[...entries.keys()], loaded.split("\n"), device.split("\n"), described]).toEqual([
        ["./view/main", "./device"],
        [
            'import "@destack/view/baseline";',
            'import "@destack/view/styles.css";',
            'import "virtual:stylex.css";',
            'import { BrowserEnvironment, mount } from "@destack/view/browser";',
            'import { main as view } from "/package/src/view.ts";',
            'import device from "virtual:@destack/view/worker?worker&url";',
            ``,
            `const worker = new URL(device, import.meta.url);`,
            `worker.searchParams.set("entry", new URL("./device.js", import.meta.url).href);`,
            `await mount(view, ${JSON.stringify({ actions, theme: ocean })}, BrowserEnvironment.system, worker);`,
            ``,
        ],
        [
            'import { BrowserEnvironment, serveDevice } from "@destack/view/device/browser";',
            'import { note as module0 } from "/package/src/note.ts";',
            ``,
            `export function serve(scope, request, loading) {`,
            `    serveDevice([module0], scope, request, ${JSON.stringify(owner)}, loading, BrowserEnvironment.system);`,
            `}`,
            ``,
        ],
        {
            views: {
                main: {
                    entrypoint: "output/browser/view-main.js",
                    stylesheets: ["output/browser/view-main.css"],
                    sandbox: { camera: {} },
                    presents: [{ packageId: owner.id, type: "note", priority: "default" }],
                    opens: [{ packageId: owner.id, type: "note" }],
                    categories: ["home"],
                    audience: "person",
                    packages: [],
                    render: { mode: "client" },
                },
            },
        },
    ]);
});

test("refuse Solid server functions in a browser output", async () => {
    // transform a module declaring a server function through the framework plugin
    const [framework] = flatten(viewPlugins(false));

    // report the module and the directive's offset
    expect(
        await refusal(() =>
            invoke(framework?.transform, [
                '"use server";\nexport const note = 1;\n',
                "/package/src/note.ts",
            ]),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "SERVER_FUNCTION_INVALID",
        "source '/package/src/note.ts' at offset 0 is invalid: solid server functions are unsupported",
    ]);
});

test("serve a view live, sending a component's hot update when it is saved", async () => {
    // serve the notes package and load its component, as a page does
    await using store = await testStore();
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const workspace = await Workspace.open(NOTES, compilers, {});
    await using server = await (await workspace.package()).serve({ isUnreleased: true });
    const { network, files } = testHost();
    const fetch = (path: string) =>
        network.fetch(new Request(`http://localhost${DEVELOPMENT}${path}`), {
            unix: server.socket,
        });
    const component = await (await fetch("/src/view/app.tsx")).text();
    const client = await (await fetch("/@vite/client")).text();

    // open the hot update socket, then save the component
    const token = TOKEN_PATTERN.exec(client)?.[1];
    const socket = network.websocket(`ws+unix://${server.socket}:${DEVELOPMENT}/?token=${token}`, [
        "vite-hmr",
    ]);
    const messages: schema.Infer<typeof HotMessage>[] = [];
    const connected = Promise.withResolvers<void>();
    const updated = Promise.withResolvers<void>();
    socket.addEventListener("message", (event) => {
        // keep each message, resolving once connected and at the first update
        const message = HotMessage.parse(JSON.parse(String(event.data)));
        messages.push(message);
        if (message.type === "connected") {
            connected.resolve();
        } else if (message.type === "update") {
            updated.resolve();
        }
    });

    // wait for the connection, as Vite sends updates to connected clients alone
    await connected.promise;

    // save the component, restoring it after its update
    const path = join(NOTES, "src/view/app.tsx");
    const source = await files.readTextFile(path);
    try {
        await files.writeTextFile(path, `${source}\n`);
        await updated.promise;
    } finally {
        await files.writeTextFile(path, source);
        socket.close();
    }

    // expect the component refreshable, and one update of it after the connection
    expect({
        isRefreshable: component.includes("import.meta.hot"),
        messages: messages.map((message) => [
            message.type,
            message.updates?.map((update) => [update.type, update.path]),
        ]),
    }).toEqual({
        isRefreshable: true,
        messages: [
            ["connected", undefined],
            ["update", [["js-update", "/src/view/app.tsx"]]],
        ],
    });
});
