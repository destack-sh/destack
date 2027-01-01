import { expect, refusal, test, afterAll, beforeAll, onTestFinished } from "@destack/test";
import { present } from "@destack/schema";
import { fileURLToPath } from "node:url";
import { BuildEngine, Workspace, CompilerPool, type PackageBuildOptions } from "@destack/build";
import type { LocalBuildStore } from "@destack/build/store";
import { copySource, testStore, testSimulation } from "@destack/build/test";
import type { BuildReader } from "@destack/package/manifest";
import { HEAD_PLACEHOLDER } from "../../declare/render.ts";
import { Toolchain } from "@destack/check/toolchain";
import { linkPackages } from "@destack/check";
import { join, dirname, normalize } from "node:path";
import type { Simulation } from "@destack/environment/simulation";

// @vitest-environment node

/** The site fixture, a package declaring one static view. */
const SITE = new URL("../../../tests/fixture/site/source/", import.meta.url);

/** The islands fixture, a static view whose counter alone hydrates. */
const ISLANDS = new URL("../../../tests/fixture/islands/source/", import.meta.url);

/** The outputs a static view's package ships: the browser's, and Bun's rendering its pages. */
const OUTPUTS = {
    browser: { kind: "module", runtime: "browser" },
    bun: { kind: "module", runtime: "bun" },
} as const;

/** The workspace lockfile the copied fixtures link beside their sources. */
const LOCKFILE = fileURLToPath(new URL("../../../../../bun.lock", import.meta.url));

/** A copied fixture package and its build helper, removed on dispose. */
interface Fixture extends AsyncDisposable {
    /** The copied fixture's source directory. */
    readonly source: string;
    /** Build the copied fixture against its workspace dependencies. */
    readonly build: (
        request: Omit<PackageBuildOptions, "directory" | "dependencies" | "links" | "engine">,
    ) => Promise<BuildReader>;
}

/** Copy a fixture beside the workspace lockfile and build its workspace dependencies once. */
async function openFixture(fixture: URL): Promise<Fixture> {
    // copy the fixture without its installed tree, beside a link to the workspace lockfile
    const { files } = store.environment;
    const temporary = await files.makeTemporaryDirectory("destack-test-source-");
    const directory = await files.realPath(temporary);
    const source = join(directory, "source");
    await copySource(fileURLToPath(fixture), source, files);
    await files.symlink(LOCKFILE, join(directory, "bun.lock"));

    // link the engine's workspace packages into the copy and store its dependencies in development
    const resolver = await Toolchain.workspace().engine(files);
    for (const [name, target] of resolver.packages) {
        const link = join(source, "node_modules", name);
        await files.mkdir(dirname(link), { recursive: true });
        await files.symlink(target, link);
    }
    const workspace = await Workspace.open(source, compilers, { resolver });
    const workspacePackage = await workspace.package(source, "development");
    const dependencies = await workspacePackage.storeDependencies({});
    const engine = BuildEngine.of(resolver);

    return {
        source,
        build: async (request) => {
            const options = { ...request, directory: source, dependencies, links: {}, engine };
            const built = await compilers.use(source, (compiler) => compiler.build(options));

            return built.build;
        },
        [Symbol.asyncDispose]: async () => {
            await files.remove(directory, { recursive: true });
        },
    };
}

/** The world the test builds in. */
let simulation: Simulation;
/** The checkout's test store. */
let store: LocalBuildStore;
/** The compilers building into the store. */
let compilers: CompilerPool;
/** The site's copy. */
let source: Fixture;

beforeAll(async () => {
    simulation = testSimulation();
    store = await testStore();
    compilers = await CompilerPool.open(store, async () => Toolchain.workspace());
    source = await openFixture(SITE);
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

test("prerender static pages", async () => {
    // build the package with no output requested, the view requesting its own
    const build = await source.build({ outputs: OUTPUTS, mode: "release" });
    const distributed = new Set((await build.references()).map((file) => file.path));
    const read = async (path: string) =>
        new TextDecoder().decode(await build.load(`output/browser/view/site/${path}`));

    // read the view, and each page's headings, head placeholder, and the stylesheets and scripts it links
    const view = build.manifest.outputs["browser"]?.views["site"];
    const pages = await Promise.all(
        [
            "index.html",
            "about/index.html",
            "404.html",
            "de/index.html",
            "de/about/index.html",
            "de/404.html",
        ].map(async (path) => {
            const page = await read(path);

            return {
                path,
                lang: /<html lang="([^"]+)"/u.exec(page)?.[1],
                isStandard: page.startsWith("<!doctype html>"),
                headings: headings(page),
                hasPlaceholder: page.includes(HEAD_PLACEHOLDER),
                stylesheets: stylesheets(page),
                scripts: scripts(page),
            };
        }),
    );

    // list the browser scripts that contain the site's origin
    const browserScripts = [...distributed].filter(
        (path) => path.startsWith("output/browser/") && path.endsWith(".js"),
    );
    const withOrigin = [];
    for (const path of browserScripts) {
        const text = new TextDecoder().decode(await build.load(path));
        if (text.includes("https://example.test")) {
            withOrigin.push(path);
        }
    }
    expect({
        outputs: Object.keys(build.manifest.outputs).toSorted(),
        render: view?.render,
        isEntryDistributed: view === undefined ? false : distributed.has(view.entrypoint),
        withOrigin,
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
        withOrigin: [],
        // render each page again in German below /de
        pages: [
            {
                path: "index.html",
                lang: "en",
                isStandard: true,
                headings: ["Home"],
                hasPlaceholder: true,
                stylesheets: [],
                scripts: [],
            },
            {
                path: "about/index.html",
                lang: "en",
                isStandard: true,
                headings: ["About"],
                hasPlaceholder: true,
                stylesheets: [],
                scripts: [],
            },
            {
                path: "404.html",
                lang: "en",
                isStandard: true,
                headings: ["Page not found"],
                hasPlaceholder: true,
                stylesheets: [],
                scripts: [],
            },
            {
                path: "de/index.html",
                lang: "de",
                isStandard: true,
                headings: ["Home"],
                hasPlaceholder: true,
                stylesheets: [],
                scripts: [],
            },
            {
                path: "de/about/index.html",
                lang: "de",
                isStandard: true,
                headings: ["Über uns"],
                hasPlaceholder: true,
                stylesheets: [],
                scripts: [],
            },
            {
                path: "de/404.html",
                lang: "de",
                isStandard: true,
                headings: ["Seite nicht gefunden"],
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
    await using copy = await openFixture(SITE);
    const { files } = simulation.environment("test");
    await files.mkdir(join(copy.source, "public", "about"), { recursive: true });
    await files.writeTextFile(join(copy.source, "public", "about", "index.html"), "<p/>\n");

    expect(await refusal(async () => copy.build({ outputs: OUTPUTS, mode: "release" }))).toEqual([
        "BAD_REQUEST",
        "PAGE_INVALID",
        "path '/about/index.html' is invalid: published by a page and a public file",
    ]);
});

test("prerender browser-only pages", async () => {
    // build the islands fixture unminified, as the test reads its modules' imports as text
    await using islands = await openFixture(ISLANDS);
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
            "@destack/view/static/schedule",
            "@destack/view/styles",
        ],
        prerender: false,
        isClaiming: true,
    });
});

test("load only the islands below a package's sources", async () => {
    // copy the islands fixture with a nested package's island, importing a module no build resolves
    await using islands = await openFixture(ISLANDS);
    const { files } = simulation.environment("test");
    const nested = join(islands.source, "tests", "fixture", "nested", "src", "islands");
    await files.mkdir(nested, { recursive: true });
    await files.writeTextFile(
        join(nested, "stray.tsx"),
        `import "@example/absent";\nexport default function Stray() {\n    return null;\n}\n`,
    );

    // build it unminified, reading which modules the page loads on demand
    const build = await islands.build({
        outputs: { browser: { ...OUTPUTS.browser, minify: false } },
        mode: "release",
    });
    const read = async (path: string) => new TextDecoder().decode(await build.load(path));
    const entry = present(build.manifest.outputs["browser"]?.views["site"], "the site").entrypoint;
    const { deferred } = await imported(read, entry);

    // load the package's own counter alone, the nested package's island staying out of the build
    expect(deferred.map((path) => moduleName(path))).toEqual(["counter"]);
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
    ).package(reader, "development");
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
