import { expect, refusal, test, afterAll, beforeAll, onTestFinished } from "@destack/test";
import { nth, present, schema, Version } from "@destack/schema";
import { fileURLToPath } from "node:url";
import { BuildLinker, Workspace, CompilerPool } from "@destack/build";
import type { LocalBuildStore } from "@destack/build/store";
import { testStore, testSimulation } from "@destack/build/test";
import { ACTION_KIND } from "@destack/object";
import { VIEW_KIND } from "../declare/view.ts";
import { PackageVersion, type DeclarationDescription } from "@destack/package";
import type { Compilation, Plugin, PluginOption } from "@destack/package/build";
import { DEFAULT_DISPLAY } from "@destack/theme";
import { destackTheme } from "@destack/theme/declare";
import { ICON_KIND } from "@destack/icon/declare";
import { viewExtension } from "./build.ts";
import { viewPlugins } from "./plugin.ts";
import { Toolchain } from "@destack/check/toolchain";
import { join } from "node:path";
import { parseSync } from "rolldown/utils";
import { testHost } from "@destack/test/host";

// @vitest-environment node

/** The notes app, which installs the notebook's views. */
const NOTES = fileURLToPath(new URL("../../tests/fixture/notes/", import.meta.url));

/** The path a page loads development modules below. */
const DEVELOPMENT = "/.destack/development";

/** The token Vite's client sends when it opens its hot update socket. */
const TOKEN_PATTERN = /const wsToken = "([^"]+)"/u;

/** How many modules a page loads at once, below the 128 connections a socket queues. */
const LOADED_MODULES = 32;

/** A file a module names by its address, such as a worker's module. */
const MODULE_ADDRESS =
    /new URL\(\s*(?:\/\*.*?\*\/\s*)?(["'])([^"']+)\1\s*,[^)]*?import\.meta\.url\s*\)/gu;

/** A quoted string, as a dynamic import names its module. */
const STRING_LITERAL = /^(["'])(.*)\1$/u;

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

/** A module a page loads: the names it exports, and those it imports by URL. */
interface PageModule {
    /** The names it exports itself. */
    readonly exports: ReadonlySet<string>;
    /** The URLs whose every export it exports. */
    readonly stars: readonly string[];
    /** The names it imports from each URL. */
    readonly imports: ReadonlyMap<string, readonly string[]>;
}

/** Read a module's exports and imports from its code. */
function readModule(url: URL, code: string): PageModule {
    // parse the module, reading an import's URL as the browser does
    const parsed = parseSync(url.pathname, code, { lang: "js", sourceType: "module" });
    const { staticImports, staticExports, dynamicImports } = parsed.module;
    const imports = new Map<string, string[]>();
    const add = (specifier: string, names: readonly string[]): string => {
        const from = new URL(specifier, url).href;
        imports.set(from, [...(imports.get(from) ?? []), ...names]);

        return from;
    };

    // read its exports, its own and other modules'
    const exports = new Set<string>();
    const stars: string[] = [];
    for (const { exportName, importName, moduleRequest } of staticExports.flatMap(
        ({ entries }) => entries,
    )) {
        const names = importName.kind === "Name" ? [present(importName.name, "its name")] : [];
        const from = moduleRequest === null ? undefined : add(moduleRequest.value, names);
        if (from !== undefined && exportName.kind === "None") {
            stars.push(from);
        } else {
            exports.add(exportName.name ?? "default");
        }
    }

    // read its imports, static and dynamic
    for (const { moduleRequest, entries } of staticImports) {
        const named = entries.filter(({ importName }) => importName.kind !== "NamespaceObject");
        add(
            moduleRequest.value,
            named.map(({ importName }) => importName.name ?? "default"),
        );
    }
    for (const { moduleRequest } of dynamicImports) {
        const literal = STRING_LITERAL.exec(code.slice(moduleRequest.start, moduleRequest.end));
        if (literal?.[2] !== undefined) {
            add(literal[2], []);
        }
    }

    // read what it loads by address, such as a worker
    for (const [, , address] of code.matchAll(MODULE_ADDRESS)) {
        add(present(address, "its address"), []);
    }

    return { exports, stars, imports };
}

/** Report whether an answer is JavaScript. */
function isScript({ headers }: Response): boolean {
    return headers.get("content-type")?.includes("javascript") === true;
}

/** Load a page's modules by URL, each once, or the status refusing one. */
async function loadModules(
    entry: string,
    fetch: (url: URL) => Promise<Response>,
): Promise<Map<string, PageModule | number>> {
    // load the entry, then the modules loaded ones import, a few at a time
    const loaded = new Map<string, PageModule | number>();
    const pending = new Set([new URL(entry, "http://localhost").href]);
    while (pending.size > 0) {
        const batch = [...pending].slice(0, LOADED_MODULES);
        const modules = await Promise.all(
            batch.map(async (href) => {
                const response = await fetch(new URL(href));
                const code = await response.text();

                return response.ok
                    ? readModule(new URL(href), isScript(response) ? code : "")
                    : response.status;
            }),
        );

        // record them and find the modules still to load
        for (const [index, href] of batch.entries()) {
            pending.delete(href);
            loaded.set(href, nth(modules, index));
        }
        for (const module of modules) {
            for (const from of typeof module === "number" ? [] : module.imports.keys()) {
                if (!loaded.has(from)) {
                    pending.add(from);
                }
            }
        }
    }

    return loaded;
}

/** List the imports of loaded modules a browser refuses: failed modules and absent names. */
function brokenImports(loaded: ReadonlyMap<string, PageModule | number>): string[] {
    // find a name among a module's exports and the modules it exports from
    const has = (url: string, name: string, seen: ReadonlySet<string> = new Set()): boolean => {
        const module = loaded.get(url);
        if (typeof module !== "object" || seen.has(url)) {
            return false;
        }

        return (
            module.exports.has(name) ||
            (name !== "default" &&
                module.stars.some((each) => has(each, name, new Set([...seen, url]))))
        );
    };

    return [...loaded].flatMap(([url, module]) =>
        typeof module === "number"
            ? [`${url} answers ${module}`]
            : [...module.imports].flatMap(([from, names]) =>
                  typeof loaded.get(from) === "number"
                      ? []
                      : names
                            .filter((name) => !has(from, name))
                            .map((name) => `${url} imports '${name}' from ${from}`),
              ),
    );
}

/** The checkout's test store, shared across the file's build tests. */
let store: LocalBuildStore;
/** The compilers building into the store. */
let compilers: CompilerPool;

beforeAll(async () => {
    store = await testStore();
    compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
});

afterAll(async () => {
    await compilers[Symbol.asyncDispose]();
    await store[Symbol.asyncDispose]();
});

test("derive no view workload for an app", async () => {
    // build the notes app, whose views render in the browser
    await using simulation = testSimulation();
    const version = Version.first(simulation.environment("test").clock.now());
    const resolver = await Toolchain.workspace().engine(store.environment.files);
    const workspace = await Workspace.open(NOTES, compilers, { version, resolver });
    const images = await (
        await workspace.package(workspace.directory, "development")
    ).images({}, "root");
    const { image } = present(images.get("@example/notes"), "the app's image");
    const root = await store.root(image);
    const outputs = await Promise.all(
        Object.keys(root.manifest.outputs).map((name) => root.output(name)),
    );

    // expect no view workload on any runtime
    const workloads = Object.fromEntries(
        outputs.map((output) => [
            output.runtime,
            [
                Object.keys(output.workloads),
                Object.keys(output.exports).filter((subpath) => subpath.startsWith("./workload/")),
            ],
        ]),
    );
    expect(workloads).toEqual({
        browser: [[], []],
        bun: [[], []],
    });
});

test("bundle an app's image", async () => {
    // build notes and bundle it over its builtins
    await using simulation = testSimulation();
    const version = Version.first(simulation.environment("test").clock.now());
    const resolver = await Toolchain.workspace().engine(store.environment.files);
    const workspace = await Workspace.open(NOTES, compilers, { version, resolver });
    const images = await (
        await workspace.package(workspace.directory, "release")
    ).images({}, "root");
    const { image } = present(images.get("@example/notes"), "the app's image");
    const builtins = [...images.values()].flatMap((each) =>
        each.image === image ? [] : [each.image],
    );
    const platform = await new BuildLinker(store, "release").link("browser", builtins, "static");
    const linked = await new BuildLinker(store, "release").link("browser", [image], "dynamic");
    const bundle = linked.bind(platform);

    // expect linked browser chunks without source map footers, and maps attached to the root build
    const root = (await store.image(image)).root;
    const footers = [...(await bundle.content()).chunks.values()].filter((chunk) =>
        chunk.code.includes("sourceMappingURL"),
    );
    expect({ footers, hasMaps: await store.hasMaps(root) }).toEqual({
        footers: [],
        hasMaps: true,
    });

    // expect the app over the platform
    expect({
        exports: [...bundle.exports.keys()].toSorted(),
        imports: [...bundle.imports.keys()].toSorted(),
    }).toEqual({
        exports: [
            "@example/notes/device",
            "@example/notes/object",
            "@example/notes/objects",
            "@example/notes/output/browser/view-notebooks-module.js",
            "@example/notes/output/browser/view-notebooks.js",
            "@example/notes/package",
            "@example/notes/view",
            "@example/notes/view/notebooks",
            "@example/notes/view/notebooks/module",
        ],
        imports: [
            "@destack/account/object",
            "@destack/locale",
            "@destack/object",
            "@destack/schema",
            "@destack/view",
            "@destack/view/baseline",
            "@destack/view/browser",
            "@destack/view/browser/device",
            "@destack/view/declare",
            "@destack/view/device/browser",
            "@destack/view/runtime",
        ],
    });

    // expect the client page to load Destack's theme once among its sheets, as notes declares none
    const loaded = bundle.loads("@example/notes/view/notebooks");
    const sheets = await Promise.all(
        loaded
            .filter((path) => path.endsWith(".css"))
            .map(async (path) => {
                const files = bundle.stack().map((each) => each.file(path));
                const bytes = await present(files.find(Boolean), `stylesheet '${path}'`);

                return new TextDecoder().decode(bytes);
            }),
    );
    expect(sheets.map((sheet) => sheet === destackTheme.stylesheet(DEFAULT_DISPLAY))).toEqual([
        false,
        true,
        false,
    ]);
});

test("generate a view's mount", async () => {
    // compile a package with a view, a theme, three actions, a dependency's icon, the network and the camera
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
    const social = PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-00000000000d",
        name: "@example/social",
        version: "2026.9.0",
    });
    const objects = PackageVersion.parse({
        id: ACTION_KIND.packageId,
        name: "@destack/object",
        version: "2026.9.0",
    });
    const icons = PackageVersion.parse({
        id: ICON_KIND.packageId,
        name: "@destack/icon",
        version: "2026.9.0",
    });
    const view: DeclarationDescription = {
        name: "main",
        kind: "view",
        package: kind,
        symbol: { package: owner, symbol: { module: "src/view.ts", name: "main" } },
        source: { file: "src/view.ts", line: 0, column: 0 },
        description: {
            routes: [
                {
                    path: "/:note",
                    search: "view",
                    objects: { note: { packageId: owner.id, type: "note" } },
                    priority: "default",
                    collection: null,
                    title: null,
                },
            ],
            panels: [],
            actions: [],
            opens: [
                { packageId: owner.id, type: "note" },
                { packageId: social.id, type: "comment" },
            ],
            categories: ["home"],
            audience: "person",
            packages: [],
            keys: {},
            render: { mode: "client" },
        },
    };
    const declared = (
        declaration: "theme" | "action" | "icon",
        declaring: PackageVersion,
        name: string,
        description: DeclarationDescription["description"],
    ): DeclarationDescription => ({
        ...view,
        name,
        kind: declaration,
        package:
            declaration === "theme"
                ? destackTheme.package
                : declaration === "icon"
                  ? icons
                  : objects,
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
        icon: "zap",
        ...(keybinding === undefined
            ? {}
            : {
                  keybindings: [
                      {
                          action: { packageId: declaring.id, name },
                          key: [keybinding],
                          mac: [keybinding],
                          input: {},
                          focus: "page",
                      },
                  ],
              }),
        focus: "page",
        ...(isCall
            ? { call: { packageId: owner.id, type: "note", method: name, input: {}, inputs: [] } }
            : {}),
    });
    const ocean = { name: "ocean", package: owner };
    const badge = {
        package: social,
        name: "badge",
        drawing: { body: "<path/>" },
    };
    const entries = new Map<string, string>();
    const compilation: Compilation = {
        package: owner,
        directory: "/package",
        exports: {},
        requires: new Set(),
        packages: new Map([[social.id, "@example/social"]]),
        fixtures: new Set(),
        runtime: "browser",
        mode: "release",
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
            {
                ...view,
                name: "notebook",
                kind: "object",
                package: objects,
                symbol: { package: owner, symbol: { module: "src/note.ts", name: "notebook" } },
                description: {},
            },
            declared("theme", owner, "ocean", ocean),
            declared("action", owner, "complete", action("complete", owner, "mod+enter")),
            declared("action", owner, "archive", action("archive", owner)),
            declared("action", owner, "zoom", action("zoom", owner, "mod+=", false)),
            declared("action", kind, "pin", action("pin", kind)),
            declared("icon", social, "badge", badge),
        ],
        locate: (declaration) =>
            declaration.kind === "object"
                ? { file: "/package/src/note.ts", export: declaration.name }
                : { file: "/package/src/view.ts", export: "main" },
        definitions: async () => [],
        entry: (entrypoint, module) => entries.set(entrypoint, module),
    };
    if (viewExtension.compile === undefined || viewExtension.describeOutput === undefined) {
        throw new TypeError("expected the view build to compile and describe");
    }
    const plugins = flatten(viewExtension.compile(compilation));

    // load the entry's module through the view's plugin
    const mount = plugins.find((plugin) => plugin.name === "@destack/view");
    const module = entries.get("./view/main");
    const loaded: unknown = await invoke(mount?.load, [`\0${module}`]);
    const viewModule: unknown = await invoke(mount?.load, [
        `\0${entries.get("./view/main/module")}`,
    ]);
    const device: unknown = await invoke(mount?.load, ["\0virtual:@destack/view/device"]);
    const example: unknown = await invoke(mount?.load, ["\0virtual:@destack/view/scenario"]);
    if (
        typeof loaded !== "string" ||
        typeof viewModule !== "string" ||
        typeof device !== "string" ||
        typeof example !== "string"
    ) {
        throw new TypeError("expected the view's, the device's and the example's module sources");
    }

    // expect the view to use only the camera
    const described = viewExtension.describeOutput(compilation, {
        exports: {
            "./view/main": "output/browser/view-main.js",
            "./view/main/module": "output/browser/view-main-module.js",
        },
        declarations: () => [],
        stylesheets: () => ["output/browser/view-main.css"],
    });

    // expect the mount's theme, actions, icons and device worker
    const actions = [
        {
            packageId: owner.id,
            name: "complete",
            description: action("complete", owner, "mod+enter"),
        },
        { packageId: owner.id, name: "archive", description: action("archive", owner) },
    ];
    // take the package from its release module wherever the mount names it
    const mounted = JSON.stringify({
        package: null,
        actions,
        icons: [badge],
        theme: ocean,
    }).replaceAll(JSON.stringify(owner), "__destackPackage");
    // expect the device and the examples to store every type of the packages the view opens
    expect([
        [...entries.keys()],
        loaded.split("\n"),
        viewModule.split("\n"),
        device.split("\n"),
        example.split("\n"),
        described,
    ]).toEqual([
        ["./view/main", "./view/main/module", "./device"],
        [
            'import "@destack/view/baseline";',
            'import "virtual:stylex.css";',
            `const worker = new URL("./device.js", import.meta.url);`,
            ``,
            `const { user } = JSON.parse(document.getElementById("destack-view").textContent);`,
            `const thread = user.type === "anonymous" ? undefined : new Worker(worker, { type: "module" });`,
            `const failure = thread && new Promise((resolve) => {`,
            `    thread.addEventListener("error", resolve, { once: true });`,
            `});`,
            `const device = import("@destack/view/browser/device").then(({ BrowserEnvironment, PageDevice }) => ({`,
            `    device: PageDevice.read(worker, BrowserEnvironment.system, thread, failure),`,
            `    environment: BrowserEnvironment.system,`,
            `}));`,
            `const [{ device: page, environment }, { mount }, { view }] = await Promise.all([`,
            `    device,`,
            `    import("@destack/view/browser"),`,
            `    import("virtual:@destack/view/view/main/module"),`,
            `]);`,
            `await mount(view, page, environment);`,
            ``,
        ],
        [
            'import { ViewModule } from "@destack/view/browser";',
            'import { main as defined } from "/package/src/view.ts";',
            `import __destackPackage from "#destack/package/${owner.id}";`,
            `const worker = new URL("./device.js", import.meta.url);`,
            `export const view = new ViewModule(defined, ${mounted}, worker);`,
            ``,
        ],
        [
            'import "@destack/view/baseline";',
            'import { BrowserEnvironment, preloadDevice, serveDevice } from "@destack/view/device/browser";',
            `import __destackPackage from "#destack/package/${owner.id}";`,
            'import { objects as module0 } from "virtual:@destack/object/objects";',
            'import { objects as module1 } from "@example/social/objects";',
            ``,
            `const loaded = performance.timeOrigin + performance.now();`,
            ``,
            `export function serve(scope, request, loading) {`,
            `    return serveDevice([...Object.values(module0), ...Object.values(module1)], scope, request, __destackPackage, loading, BrowserEnvironment.system);`,
            `}`,
            ``,
            `if (typeof self !== "undefined" && typeof document === "undefined" && "addEventListener" in self) {`,
            `    preloadDevice(BrowserEnvironment.system);`,
            `    self.addEventListener("message", (event) => void serve(self, event.data, { start: performance.timeOrigin, end: loaded }), { once: true });`,
            `}`,
            ``,
        ],
        [
            'import "@destack/view/baseline";',
            'import "virtual:stylex.css";',
            'import { BrowserEnvironment } from "@destack/view/browser";',
            'import { appendFaces, destackFonts } from "@destack/view/document";',
            'import { ScenarioPage } from "@destack/view/scenario/page";',
            `import __destackPackage from "#destack/package/${owner.id}";`,
            'import { objects as module0 } from "virtual:@destack/object/objects";',
            'import { objects as module1 } from "@example/social/objects";',
            ``,
            `appendFaces(document, destackFonts);`,
            `const library = {`,
            `};`,
            `const views = {`,
            `    "main": { load: async () => (await import("/src/view.ts"))["main"] },`,
            `};`,
            `const objects = [...Object.values(module0), ...Object.values(module1)];`,
            `const fixtures = new Map([]);`,
            `await ScenarioPage.host(document.body, library, views, objects, fixtures, ${mounted}, ${JSON.stringify(owner.id)}, BrowserEnvironment.system);`,
            ``,
        ],
        {
            views: {
                main: {
                    entrypoint: "output/browser/view-main.js",
                    stylesheets: ["output/browser/view-main.css"],
                    sandbox: { camera: {} },
                    routes: [
                        {
                            path: "/:note",
                            search: "view",
                            objects: { note: { packageId: owner.id, type: "note" } },
                            priority: "default",
                            collection: null,
                            title: null,
                        },
                    ],
                    panels: [],
                    actions: [],
                    opens: [
                        { packageId: owner.id, type: "note" },
                        { packageId: social.id, type: "comment" },
                    ],
                    categories: ["home"],
                    audience: "person",
                    packages: [],
                    render: { mode: "client", module: "output/browser/view-main-module.js" },
                },
            },
        },
    ]);
});

test("refuse server functions in browsers", async () => {
    // transform a module declaring a server function through the framework plugin
    const [framework] = flatten(viewPlugins(false, "release"));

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

test("load every module of a live page", async () => {
    // serve the notes package
    await using _simulation = testSimulation();
    const resolver = await Toolchain.workspace().engine(store.environment.files);
    const workspace = await Workspace.open(NOTES, compilers, { resolver });
    await using server = await (
        await workspace.package(workspace.directory, "development")
    ).serve();
    const { network } = testHost();

    // load its entry and every module below it
    const entry = `${DEVELOPMENT}/@id/virtual:@destack/view/view/notebooks`;
    const loaded = await loadModules(entry, (url) =>
        network.fetch(new Request(url), { unix: server.socket }),
    );
    const paths = [...loaded.keys()].map((each) => new URL(each).pathname);
    const repeated = paths.filter((path, index) => paths.indexOf(path) !== index);

    // expect every import to load, each module once, and the device's module among them
    const device = `${DEVELOPMENT}/@id/virtual:@destack/view/device`;
    expect({
        broken: brokenImports(loaded),
        repeated,
        hasDevice: paths.includes(device),
    }).toEqual({ broken: [], repeated: [], hasDevice: true });
});

// NOTE #Robustness: failed once among 24 parallel files, passing alone and its file whole
test("serve views live", async () => {
    // serve the notes package and load its component, as a page does, in a world traced on failure
    await using _simulation = testSimulation();
    const resolver = await Toolchain.workspace().engine(store.environment.files);
    const workspace = await Workspace.open(NOTES, compilers, { resolver });
    await using server = await (
        await workspace.package(workspace.directory, "development")
    ).serve();
    const { network, files } = testHost();
    const fetch = (path: string) =>
        network.fetch(new Request(`http://localhost${DEVELOPMENT}${path}`), {
            unix: server.socket,
        });
    const component = await (await fetch("/src/view/app.tsx")).text();
    const client = await (await fetch("/@vite/client")).text();

    // load the generated entry's imports at the URLs a browser resolves them to
    const entry = await (await fetch("/@id/virtual:@destack/view/view/notebooks")).text();
    const imports = [...entry.matchAll(/^import (?:[^"]+ from )?"([^"]+)";$/gmu)].map(
        (match) => match[1] ?? "",
    );
    const loaded = await Promise.all(
        imports.map(async (path) => {
            const request = new Request(new URL(path, "http://localhost"));
            const response = await network.fetch(request, { unix: server.socket });
            await response.body?.cancel();

            return response.status;
        }),
    );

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

    // save the component, restoring it once the test ends, even past its timeout
    const path = join(NOTES, "src/view/app.tsx");
    const text = await files.readTextFile(path);
    onTestFinished(async () => {
        socket.close();
        await files.writeTextFile(path, text);
    });
    await files.writeTextFile(path, `${text}\n`);
    await updated.promise;

    // expect the component refreshable, the entry's one static import loaded, and one update after the connection
    expect({
        isRefreshable: component.includes("import.meta.hot"),
        loaded,
        imports: imports.length,
        messages: messages.map((message) => [
            message.type,
            message.updates?.map((update) => [update.type, update.path]),
        ]),
    }).toEqual({
        isRefreshable: true,
        loaded: imports.map(() => 200),
        imports: 2,
        messages: [
            ["connected", undefined],
            ["update", [["js-update", "/src/view/app.tsx"]]],
        ],
    });
});
