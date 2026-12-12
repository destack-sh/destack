import { expect, refusal, test, afterAll, beforeAll, onTestFinished } from "@destack/test";
import { present, schema, Version } from "@destack/schema";
import { fileURLToPath } from "node:url";
import { BuildEngine, Linker, Workspace, CompilerPool, type LocalBuildStore } from "@destack/build";
import { copySource, testStore, testSimulation, PackageCopy } from "@destack/build/test";
import { ACTION_KIND } from "@destack/object";
import { VIEW_KIND } from "../declare/view.ts";
import { HEAD_PLACEHOLDER } from "../declare/render.ts";
import { PackageVersion, type DeclarationDescription } from "@destack/package";
import type { Compilation, Plugin, PluginOption } from "@destack/package/build";
import { destackTheme } from "@destack/theme/declare";
import { ICON_KIND } from "@destack/icon/declare";
import { viewExtension } from "./build.ts";
import { viewPlugins } from "./plugin.ts";
import { Toolchain } from "@destack/check/toolchain";
import { linkPackages } from "@destack/check";
import { join, dirname, normalize } from "node:path";
import { testHost } from "@destack/test/host";
import type { Simulation } from "@destack/environment/simulation";

// @vitest-environment node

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

test("split views into chunks", async () => {
    // build the notebook package's browser output in development, at the source version
    await using simulation = testSimulation();
    await using store = await testStore();
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const resolver = await Toolchain.workspace().engine(store.environment.files);
    const workspacePackage = await (
        await Workspace.open(NOTEBOOK, compilers, { resolver })
    ).package(NOTEBOOK, "release");
    const dependencies = await workspacePackage.storeDependencies({});
    const { build } = await compilers.use(NOTEBOOK, (compiler) =>
        compiler.build({
            directory: NOTEBOOK,
            dependencies,
            links: {},
            engine: BuildEngine.of(resolver),
            outputs: { browser: { kind: "module", runtime: "browser" } },
            mode: "development",
            versions: { "@example/notebook": import.meta.destack.package.version },
        }),
    );

    // describe the view's chunk, its export and the scenario page
    const output = await build.output("browser");
    const entrypoint = output.views["notebooks"]?.entrypoint ?? "";

    // list the device worker's own modules
    const workers = (await build.files())
        .map((file) => file.path)
        .filter((path) => path.startsWith("output/browser/asset/") && path.endsWith(".js"))
        .map((path) => path.slice("output/browser/asset/".length).replace(/-[\w-]{8}\.js$/u, ""));
    expect([
        Object.keys(output.views),
        output.scenario !== undefined,
        output.exports["./view/notebooks"]?.path === entrypoint,
        entrypoint === "output/browser/view-notebooks.js",
        workers.toSorted(),
    ]).toEqual([["notebooks"], true, true, true, ["worker"]]);
});

test("derive the view workload", async () => {
    // build the notes app, whose views render on the client
    await using simulation = testSimulation();
    await using store = await testStore();
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    const version = Version.first(simulation.environment("test").clock.now());
    const resolver = await Toolchain.workspace().engine(store.environment.files);
    const workspace = await Workspace.open(NOTES, compilers, { version, resolver });
    const images = await (
        await workspace.package(workspace.directory, "release")
    ).images({}, "root");
    const { image } = present(images.get("@example/notes"), "the app's image");
    const root = await store.root(image);
    const outputs = await Promise.all(
        Object.keys(root.manifest.outputs).map((name) => root.output(name)),
    );

    // expect a view workload on Bun and workerd, and none in the browser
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
        bun: [["view"], ["./workload/view"]],
        workerd: [["view"], ["./workload/view"]],
    });
});

test("bundle an app's image", async () => {
    // build notes and bundle it over its builtins
    await using simulation = testSimulation();
    await using store = await testStore();
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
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
    const platform = await new Linker(store).link("browser", builtins, []);
    const bundle = await new Linker(store).link("browser", [image], [platform]);

    // expect a source map for every chunk except facades
    const facade = /^export\{\w+ as \w+\}from"\.\/[0-9a-f]{64}\.js";$/u;
    const unmapped = [...(await bundle.content()).chunks.values()].filter(
        (chunk) => chunk.map === undefined && !facade.test(chunk.code),
    );
    expect(unmapped).toEqual([]);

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
            "@destack/view/declare",
            "@destack/view/device/browser",
            "@destack/view/runtime",
        ],
    });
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
            screens: [
                {
                    path: "/:note",
                    objects: { note: { packageId: owner.id, type: "note" } },
                    priority: "default",
                },
            ],
            panels: [],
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
    if (viewExtension.compile === undefined || viewExtension.describe === undefined) {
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
    const described = viewExtension.describe(compilation, {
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
    const mounted = JSON.stringify({ actions, icons: [badge], theme: ocean }).replaceAll(
        JSON.stringify(owner),
        "__destackPackage",
    );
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
            'import { BrowserEnvironment, mount } from "@destack/view/browser";',
            'import { view } from "virtual:@destack/view/view/main/module";',
            ``,
            `await mount(view, BrowserEnvironment.system);`,
            ``,
        ],
        [
            'import { ViewModule } from "@destack/view/browser";',
            'import { main as defined } from "/package/src/view.ts";',
            `import __destackPackage from "#destack/package/${owner.id}";`,
            'import device from "virtual:@destack/view/worker?worker&url";',
            ``,
            `const worker = new URL(device, import.meta.url);`,
            `worker.searchParams.set("entry", new URL("./device.js", import.meta.url).href);`,
            `export const view = new ViewModule(defined, ${mounted}, worker);`,
            ``,
        ],
        [
            'import { BrowserEnvironment, serveDevice } from "@destack/view/device/browser";',
            `import __destackPackage from "#destack/package/${owner.id}";`,
            'import { note as module0 } from "/package/src/note.ts";',
            'import { notebook as module1 } from "/package/src/note.ts";',
            'import { objects as module2 } from "@example/social/objects";',
            ``,
            `export function serve(scope, request, loading) {`,
            `    return serveDevice([module0, module1, ...Object.values(module2)], scope, request, __destackPackage, loading, BrowserEnvironment.system);`,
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
            'import { note as module0 } from "/package/src/note.ts";',
            'import { notebook as module1 } from "/package/src/note.ts";',
            'import { objects as module2 } from "@example/social/objects";',
            ``,
            `appendFaces(document, destackFonts);`,
            `const library = {`,
            `};`,
            `const objects = [module0, module1, ...Object.values(module2)];`,
            `const fixtures = new Map([]);`,
            `await ScenarioPage.host(document.body, library, objects, fixtures, ${mounted}, ${JSON.stringify(owner.id)}, BrowserEnvironment.system);`,
            ``,
        ],
        {
            views: {
                main: {
                    entrypoint: "output/browser/view-main.js",
                    stylesheets: ["output/browser/view-main.css"],
                    sandbox: { camera: {} },
                    screens: [
                        {
                            path: "/:note",
                            objects: { note: { packageId: owner.id, type: "note" } },
                            priority: "default",
                        },
                    ],
                    panels: [],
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

test("serve views live", async () => {
    // serve the notes package and load its component, as a page does, in a world traced on failure
    await using simulation = testSimulation();
    await using store = await testStore(simulation.environment("test"));
    await using compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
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

    // expect the component refreshable, the entry's four imports loaded, and one update after the connection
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
        imports: 4,
        messages: [
            ["connected", undefined],
            ["update", [["js-update", "/src/view/app.tsx"]]],
        ],
    });
});

/** The site fixture, a package declaring one static view. */
const SITE = new URL("../../tests/fixture/site/source/", import.meta.url);

/** The outputs a static view's package ships: the browser's, and Bun's rendering its pages. */
const OUTPUTS = {
    browser: { kind: "module", runtime: "browser" },
    bun: { kind: "module", runtime: "bun" },
} as const;

/** The world the test builds in. */
let simulation: Simulation;
/** The checkout's test store. */
let store: LocalBuildStore;
/** The compilers building into the store. */
let compilers: CompilerPool;
/** The site's copy. */
let source: PackageCopy;

beforeAll(async () => {
    simulation = testSimulation();
    store = await testStore();
    compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    source = await PackageCopy.open(SITE, compilers);
});

afterAll(async () => {
    await source[Symbol.asyncDispose]();
    await compilers[Symbol.asyncDispose]();
    await store[Symbol.asyncDispose]();
    await simulation[Symbol.asyncDispose]();
});

/** List the module scripts a page loads. */
function scripts(document: string): string[] {
    return [...document.matchAll(/<script type="module"[^>]* src="([^"]+)"/gu)].map(
        (match) => match[1] ?? "",
    );
}

/** Read a module file's name without its directory, hash or extension. */
function moduleName(path: string): string {
    return path.slice(path.lastIndexOf("/") + 1).replace(/(?:-[\w-]+)?\.js$/u, "");
}

/** List the stylesheets a page links. */
function stylesheets(document: string): string[] {
    return [...document.matchAll(/<link rel="stylesheet" href="([^"]+)"/gu)].map(
        (match) => match[1] ?? "",
    );
}

/** List the font files a page preloads. */
function fonts(document: string): string[] {
    return [...document.matchAll(/<link rel="preload" as="font"[^>]* href="([^"]+)"/gu)].map(
        (match) => match[1] ?? "",
    );
}

/** List the text of a page's headings. */
function headings(document: string): string[] {
    return [...document.matchAll(/<h1[^>]*>([^<]*)<\/h1>/gu)].map((match) => match[1] ?? "");
}

test("prerender static pages", async () => {
    // build the package with no output requested, the view requesting its own
    const build = await source.build({ outputs: OUTPUTS, mode: "release" });
    const distributed = new Set((await build.references()).map((file) => file.path));
    const read = async (path: string) =>
        new TextDecoder().decode(await build.load(`output/browser/view/site/${path}`));

    // read the view, and each page's headings, head placeholder, and the stylesheets and scripts it links
    const view = build.manifest.outputs["browser"]?.views["site"];
    const pages = await Promise.all(
        ["index.html", "about/index.html", "404.html"].map(async (path) => {
            const page = await read(path);

            return {
                path,
                isStandard: page.startsWith("<!doctype html>"),
                headings: headings(page),
                hasPlaceholder: page.includes(HEAD_PLACEHOLDER),
                stylesheets: stylesheets(page),
                scripts: scripts(page),
            };
        }),
    );

    // list the browser scripts carrying the site's origin, which only its build reads
    const browserScripts = [...distributed].filter(
        (path) => path.startsWith("output/browser/") && path.endsWith(".js"),
    );
    const carrying = [];
    for (const path of browserScripts) {
        const text = new TextDecoder().decode(await build.load(path));
        if (text.includes("https://example.test")) {
            carrying.push(path);
        }
    }
    expect({
        outputs: Object.keys(build.manifest.outputs).toSorted(),
        render: view?.render,
        isEntryDistributed: view === undefined ? false : distributed.has(view.entrypoint),
        carrying,
        pages,
        sitemap: await read("sitemap.xml"),
        favicon: new TextDecoder().decode(await build.load("output/browser/public/favicon.svg")),
        logo: (await read("index.html"))
            .match(/<img[^>]* src="([^"]+)"/u)?.[1]
            ?.replace(/-[\w-]+\.png$/u, ".png"),
        fonts: [...new Set(fonts(await read("index.html")).map((href) => dirname(href)))],
    }).toEqual({
        outputs: ["browser", "bun"],
        render: { mode: "static" },
        isEntryDistributed: true,
        carrying: [],
        pages: [
            {
                path: "index.html",
                isStandard: true,
                headings: ["Home"],
                hasPlaceholder: true,
                stylesheets: [],
                scripts: [],
            },
            {
                path: "about/index.html",
                isStandard: true,
                headings: ["About"],
                hasPlaceholder: true,
                stylesheets: [],
                scripts: [],
            },
            {
                path: "404.html",
                isStandard: true,
                headings: ["Missing"],
                hasPlaceholder: true,
                stylesheets: [],
                scripts: [],
            },
        ],
        sitemap: [
            `<?xml version="1.0" encoding="UTF-8"?>`,
            `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`,
            `  <url><loc>https://example.test/</loc></url>`,
            `  <url><loc>https://example.test/about/</loc></url>`,
            `</urlset>`,
            ``,
        ].join("\n"),
        favicon: '<svg xmlns="http://www.w3.org/2000/svg"/>\n',
        logo: "/.destack/asset/logo.png",
        // address the view library's fonts where the origin publishes assets, as the package's own
        fonts: ["/.destack/asset"],
    });
});

test("refuse a page and a public file on one path", async () => {
    // copy the site, adding a public file where its about page renders
    await using copy = await PackageCopy.open(SITE, compilers);
    const { files } = simulation.environment("test");
    await files.mkdir(join(copy.source, "public", "about"), { recursive: true });
    await files.writeTextFile(join(copy.source, "public", "about", "index.html"), "<p/>\n");

    expect(await refusal(async () => copy.build({ outputs: OUTPUTS, mode: "release" }))).toEqual([
        "BAD_REQUEST",
        "PAGE_INVALID",
        "path '/about/index.html' is invalid: published by a page and a public file",
    ]);
});

/** The islands fixture, a static view whose counter alone hydrates. */
const ISLANDS = new URL("../../tests/fixture/islands/source/", import.meta.url);

/** List the package's own chunks a module imports statically, and those it loads on demand. */
async function imported(
    read: (path: string) => Promise<string>,
    entry: string,
): Promise<{ readonly loaded: string[]; readonly deferred: string[] }> {
    // follow each relative static import from the entry, collecting the dynamic ones
    const loaded = new Set<string>();
    const deferred = new Set<string>();
    const pending = [entry];
    for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
        if (!loaded.has(path)) {
            loaded.add(path);
            const code = await read(path);
            const directory = path.slice(0, path.lastIndexOf("/") + 1);
            for (const match of code.matchAll(/(?:from|import)\s*"(\.\.?\/[^"]+\.js)"/gu)) {
                pending.push(normalize(`${directory}${match[1] ?? ""}`));
            }
            for (const match of code.matchAll(/import\(\s*"(\.\.?\/[^"]+\.js)"\s*\)/gu)) {
                deferred.add(normalize(`${directory}${match[1] ?? ""}`));
            }
        }
    }

    return { loaded: [...loaded].toSorted(), deferred: [...deferred].toSorted() };
}

test("prerender browser-only pages", async () => {
    // build the islands fixture unminified, as the test reads its modules' imports as text
    await using islands = await PackageCopy.open(ISLANDS, compilers);
    const build = await islands.build({
        outputs: { browser: { ...OUTPUTS.browser, minify: false } },
        mode: "release",
    });
    const read = async (path: string) => new TextDecoder().decode(await build.load(path));

    // read the page, what its entry loads of the package at once and on demand, and of other packages
    const page = await read("output/browser/view/site/index.html");
    const entry = present(build.manifest.outputs["browser"]?.views["site"], "the site").entrypoint;
    const { loaded, deferred } = await imported(read, entry);
    const exported = (await build.output("browser")).exports["./view/site"];
    const loadedCode = await Promise.all(loaded.map(read));
    const counter = deferred.find((path) => moduleName(path) === "counter") ?? "";
    const counterLoaded = await imported(read, counter);
    const counterCode = (await Promise.all(counterLoaded.loaded.map(read))).join("\n");

    // render the heading as HTML and the counter as an island root, loading no page code at once
    expect({
        headings: headings(page),
        island: page.match(
            /<div data-island="[^"]+" data-island-id="[^"]+" data-island-properties="[^"]+"/u,
        )?.[0],
        isPageLoaded: loadedCode.some((code) => code.includes("Static heading")),
        deferred: deferred.map((path) => moduleName(path)).filter((name) => name === "counter"),
        imports: exported?.imports,
        prerender: build.manifest.outputs["prerender"]?.emit,
        // claim the island's elements from the prerendered page in what its chunk loads, as hydration needs, instead of cloning new ones
        isClaiming: counterCode.includes("getNextElement("),
    }).toEqual({
        headings: ["Static heading"],
        island: '<div data-island="/src/islands/counter.tsx" data-island-id="/src/islands/counter.tsx#0" data-island-properties="{&quot;start&quot;:3}"',
        isPageLoaded: false,
        deferred: ["counter"],
        imports: [
            "@destack/view",
            "@destack/view/baseline",
            "@destack/view/runtime",
            "@destack/view/static/browser",
        ],
        prerender: false,
        isClaiming: true,
    });
});

test("build a static view package as a workspace dependency", async () => {
    // copy the site into a new workspace, as a package on the engine
    const { files, process } = store.environment;
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-view-site-"));
    onTestFinished(() => files.remove(root, { recursive: true }));
    const site = join(root, "site");
    const reader = join(root, "reader");
    await copySource(fileURLToPath(SITE), site, files);
    const engines = { destack: ">=2026.12.0" };
    await files.writeTextFile(
        join(site, "package.json"),
        JSON.stringify({
            name: "@example/site",
            type: "module",
            exports: { ".": "./src/view.ts" },
            engines,
        }),
    );

    // write a reader importing the site
    await files.mkdir(join(reader, "src"), { recursive: true });
    await files.writeTextFile(
        join(reader, "package.json"),
        JSON.stringify({
            name: "@example/reader",
            type: "module",
            exports: { ".": "./src/index.ts" },
            dependencies: { "@example/site": "workspace:*" },
            engines,
        }),
    );
    await files.writeTextFile(
        join(reader, "destack.json"),
        JSON.stringify({
            $schema: "https://destack.app/schemas/destack.json",
            id: "package-01a10a00-0000-7000-8000-000000000041",
            role: "library",
            language: "typescript",
            runtimes: ["bun"],
        }),
    );
    await files.writeTextFile(
        join(reader, "src", "index.ts"),
        'export { site } from "@example/site";\n',
    );

    // make the workspace a checkout listing both members
    const workspaces = { site: { name: "@example/site" }, reader: { name: "@example/reader" } };
    await files.writeTextFile(
        join(root, "bun.lock"),
        JSON.stringify({ lockfileVersion: 2, workspaces, packages: {} }),
    );
    await files.writeTextFile(join(root, ".gitignore"), "node_modules/\n");
    expect((await process.spawn(["git", "init", "--quiet", root]).output()).code).toBe(0);

    // link both to the engine, and the reader to the site
    const resolver = await Toolchain.workspace().engine(files);
    await linkPackages(site, resolver);
    await linkPackages(reader, resolver);
    await files.mkdir(join(reader, "node_modules", "@example"), { recursive: true });
    await files.symlink(site, join(reader, "node_modules", "@example", "site"));

    // build the site as the reader's dependency, with every output its pages read
    const workspacePackage = await (
        await Workspace.open(reader, compilers, { resolver })
    ).package(reader, "release");
    const dependencies = await workspacePackage.storeDependencies({});
    const built = present(dependencies["@example/site"], "the site's build");
    const manifest = built.kind === "destack" ? await store.get(built.manifest) : undefined;

    // build it as a Destack package with both outputs, the browser's describing the site's view
    expect({
        kind: built.kind,
        outputs: Object.keys(manifest?.outputs ?? {}).toSorted(),
        views: Object.keys(manifest?.outputs["browser"]?.views ?? {}),
    }).toEqual({ kind: "destack", outputs: ["browser", "bun"], views: ["site"] });
});
