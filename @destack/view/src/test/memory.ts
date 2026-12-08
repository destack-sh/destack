import { Caller } from "@destack/access";
import { CompilerPool, outputsOf, Workspace } from "@destack/build";
import { testStore } from "@destack/build/test";
import { Toolchain } from "@destack/check/toolchain";
import { Catalog } from "@destack/locale";
import { OriginPath } from "@destack/package";
import type { PackageFile } from "@destack/package/file";
import {
    BuildImage,
    type BuildReader,
    ImportMap,
    MODULE_TYPE,
    ModuleResolution,
} from "@destack/package/manifest";
import { present, schema } from "@destack/schema";
import type { TestProject } from "@destack/test";
import { OPEN_VARIABLE } from "@destack/test";
import { testHost } from "@destack/test/host";
import { chromium } from "playwright";
import { SCENARIO_ADDRESS, SCENARIO_VIEW, ViewContext } from "../declare/context.ts";
import { AssetIndex, StaticHost } from "../static/host.ts";

/** The space a test scenario page's context names, which no page opens. */
const SPACE = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001");

/** Milliseconds per second. */
const MILLISECONDS_PER_SECOND = 1000;

/** The universe a test scenario page's context names, which no page reaches. */
const UNIVERSE = "http://universe.test";

/** Build the package, serve its scenario page as an origin does, and start Chromium. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
    // build the package's scenario page, again before each rerun of a watching run
    const started = new AsyncDisposableStack();
    const store = started.use(await testStore());
    const compilers = started.use(
        await CompilerPool.open(store, async () => Toolchain.workspace()),
    );
    const server = await ScenarioServer.open(project.config.root, store, compilers);
    project.onTestsRerun(async () => server.rebuild());

    // answer the scenario page, the modules and the package's static site
    const host = testHost();
    const listener = host.server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) => await server.answer(request),
    });
    started.defer(async () => listener.stop(true));

    // launch the headless Chromium every scenario of the run connects to
    const browser = await chromium.launchServer({ headless: true });
    started.defer(async () => browser.close());
    project.provide("host", {
        kind: "memory",
        endpoint: browser.wsEndpoint(),
        origin: listener.url.origin,
    });

    // tell an open run where the scenarios and the static site answer, live across its reruns
    if (host.process.variables[OPEN_VARIABLE] === "1") {
        const { origin } = listener.url;
        host.process.stderr.writeSync(
            `scenarios: ${origin}${OriginPath.scenario}?name=<scenario>\nsite: ${origin}/\n`,
        );
    }

    return async () => started.disposeAsync();
}

/** A module the scenario page loads: its bytes and its media type. */
interface ScenarioModule {
    /** The bytes the page loads, a script's imports rewritten to the page's addresses. */
    readonly body: string | Awaited<ReturnType<BuildReader["load"]>>;
    /** The media type. */
    readonly type: string;
}

/** One build of the package as its scenario page serves it. */
interface ScenarioBuild {
    /** The package's build. */
    readonly reader: BuildReader;
    /** The modules' addresses. */
    readonly resolution: ModuleResolution;
    /** The context the page's document carries. */
    readonly context: ViewContext;
    /** The page's entry module. */
    readonly entry: string;
    /** The page's stylesheets, its own and those of the exports it reaches. */
    readonly stylesheets: readonly string[];
    /** The modules the page imports statically, which its document preloads. */
    readonly preloads: readonly string[];
    /** The assets of the package's build and of the builds it imports. */
    readonly assets: AssetIndex;
    /** The package's static site, absent for a package without one. */
    readonly site: StaticHost | undefined;
}

/** A package's scenario page, its builtins built once and the package on each change. */
class ScenarioServer {
    /** The package's directory. */
    readonly #root: string;
    /** The store the builds live in. */
    readonly #store: Awaited<ReturnType<typeof testStore>>;
    /** The compilers the builds run on. */
    readonly #compilers: CompilerPool;
    /** The builtin members' images, which a run builds once, by package name. */
    readonly #linked: ReadonlyMap<string, BuildImage>;
    /** Each module read once, as its address names its contents, across builds. */
    readonly #modules = new Map<string, Promise<ScenarioModule>>();
    /** The latest build, or why it failed. */
    #build: ScenarioBuild | Error | undefined;

    /** Keep a package's builtins. */
    private constructor(
        root: string,
        store: Awaited<ReturnType<typeof testStore>>,
        compilers: CompilerPool,
        linked: ReadonlyMap<string, BuildImage>,
    ) {
        // keep the package, its builds' store and compilers, and its builtins
        this.#root = root;
        this.#store = store;
        this.#compilers = compilers;
        this.#linked = linked;
    }

    /** Build a package's builtin members into the images a machine links, then its page. */
    static async open(
        root: string,
        store: Awaited<ReturnType<typeof testStore>>,
        compilers: CompilerPool,
    ): Promise<ScenarioServer> {
        // build each builtin member of the package's workspace in one workspace, sharing their closures
        const { clock, process } = testHost();
        const started = clock.now();
        const opened = await Workspace.open(root, compilers);
        const workspace = await opened.package();
        const linked = new Map<string, BuildImage>();
        for (const builtin of workspace.members.filter(
            (each) => each.packageJson.definition.role === "builtin",
        )) {
            const member = await opened.package(builtin.directory);
            const built = await member.build({
                outputs: outputsOf(builtin.packageJson),
                isUnreleased: true,
            });
            linked.set(builtin.name, await store.image(await member.image(await built.digest())));
        }
        process.stderr.writeSync(`scenario page: builtins built in ${secondsSince(started)} s\n`);

        // build the package's page
        const page = new ScenarioServer(root, store, compilers, linked);
        await page.rebuild();

        return page;
    }

    /** Build the package again and serve that build, else its failure until the next build. */
    async rebuild(): Promise<void> {
        // keep the build, or report its failure and answer with it
        try {
            this.#build = await this.#compose();
        } catch (error) {
            const failure = error instanceof Error ? error : new TypeError(String(error));
            testHost().process.stderr.writeSync(
                `scenario page: build failed: ${failure.message}\n`,
            );
            this.#build = failure;
        }
    }

    /** Build the package and its page, keeping the modules read before. */
    async #compose(): Promise<ScenarioBuild> {
        // build every output of the package, as `destack dev` does, and its image
        const { clock, crypto, process } = testHost();
        const started = clock.now();
        const store = this.#store;
        const workspace = await (await Workspace.open(this.#root, this.#compilers)).package();
        const reader = await workspace.build({
            outputs: outputsOf(workspace.root.packageJson),
            isUnreleased: true,
        });
        const imageDigest = await workspace.image(await reader.digest());
        const image = await store.image(imageDigest);
        const built = clock.now();

        // resolve the package's modules, builtins at their linked builds
        const base = `${OriginPath.build}/`;
        const map = await BuildImage.imports(image, "browser", base, this.#linked, (digest) =>
            store.get(digest),
        );
        const resolution = await ModuleResolution.of(
            map,
            image.root,
            { builds: base, modules: `${OriginPath.module}/` },
            (build) => store.get(build),
            async (build) => build,
            crypto,
        );

        // describe the page's context
        const page = present(
            reader.manifest.outputs["browser"]?.scenario,
            "the package's scenario page",
        );
        const context = {
            installation: SCENARIO_VIEW,
            space: SPACE,
            account: SPACE,
            address: SCENARIO_ADDRESS,
            view: SCENARIO_VIEW,
            objects: {},
            build: imageDigest,
            base: "",
            user: Caller.anonymous().subject,
            universe: UNIVERSE,
            catalogs: (await reader.files())
                .map((file) => file.path)
                .filter((path) => Catalog.isPath(path)),
        } satisfies ViewContext;

        // preload the page's static imports and link the stylesheets it reaches, as an origin does
        const entry = resolution.url(image.root, page.entrypoint);
        const resolved = clock.now();
        const links = await resolution.links(entry, async (url) => {
            const { body, type } = await this.#module(url, resolution);

            return type === MODULE_TYPE && typeof body === "string" ? body : undefined;
        });
        const own = page.stylesheets.map((path) => `${context.base}/${path}`);

        // index the public files, the assets of every build the page imports, and the static site, as an origin does
        const files = StaticHost.publicFiles(reader.manifest, await reader.files());
        const builds = new Set([image.root, ...ImportMap.builds(map, base)]);
        const assets = await AssetIndex.of(builds, async (digest) => await store.contents(digest));
        const site = await StaticHost.open(reader.manifest, files, undefined, async (file) =>
            reader.load(file.path),
        );
        const build = {
            reader,
            resolution,
            context,
            entry,
            stylesheets: [...own, ...links.stylesheets],
            preloads: links.preloads,
            assets,
            site,
        };
        const phases = `build ${secondsSince(started, built)} s, resolution ${secondsSince(built, resolved)} s`;
        process.stderr.writeSync(
            `scenario page: built in ${secondsSince(started)} s (${phases}, preloads ${secondsSince(resolved)} s)\n`,
        );

        return build;
    }

    /** Answer the scenario page, a module, an asset, or a path of the package's static site. */
    async answer(request: Request): Promise<Response> {
        // read the path's asset and redirect, of the latest build
        const { pathname } = new URL(request.url);
        const build = present(this.#build, "the scenario page's build");
        if (build instanceof Error) {
            throw build;
        }
        const asset = build.assets.find(pathname);
        const redirected = build.site?.redirect(pathname);
        const path = pathname.slice(1);

        // answer the document
        if (pathname === OriginPath.scenario) {
            return ViewContext.document(build.context, {
                script: build.entry,
                stylesheets: build.stylesheets,
                preloads: build.preloads,
            });
        }
        // answer a module
        else if (pathname.startsWith(build.resolution.prefixes.modules)) {
            const { body, type } = await this.#module(pathname, build.resolution);

            return new Response(body, { headers: { "content-type": type } });
        }
        // answer an asset of a build the page imports
        else if (asset !== undefined) {
            return await serve(asset.reader, asset.file.path);
        }
        // send a path the static site redirects
        else if (redirected !== undefined) {
            const { location, status } = redirected;

            return new Response(null, { status, headers: { location } });
        }
        // answer a file of the package's build, such as a catalog the page's context lists
        else if (await build.reader.has(path)) {
            return await serve(build.reader, path);
        }
        // answer a page of the static site, its modules at the server's addresses, or where it moved
        else {
            return await this.#page(pathname, build);
        }
    }

    /** Answer a path of the static site: a page with its modules resolved, a file, or a move. */
    async #page(pathname: string, build: ScenarioBuild): Promise<Response> {
        // answer the site's not-found page, else nothing, for a path the site lacks
        const resolved = build.site?.resolve(pathname);
        if (resolved === undefined) {
            const missing = build.site?.missing;

            return missing === undefined
                ? new Response(null, { status: 404 })
                : await this.#file(missing, build, 404);
        }
        // send a moved path to where it moved
        else if (resolved.kind === "redirect") {
            return new Response(null, { status: 307, headers: { location: resolved.path } });
        }
        // answer the page or file
        else {
            return await this.#file(resolved.file, build, 200);
        }
    }

    /** Answer a site's file, a page's modules resolved to the server's addresses. */
    async #file(file: PackageFile, build: ScenarioBuild, status: number): Promise<Response> {
        // read a page with its modules at the server's addresses, else the file as it is
        const bytes = await build.reader.load(file.path);
        const body = file.path.endsWith(".html")
            ? await build.resolution.document(new TextDecoder().decode(bytes), "")
            : bytes;

        return new Response(body, { status, headers: { "content-type": file.mediaType } });
    }

    /** Read a module once, a script's imports rewritten to the page's addresses. */
    async #module(pathname: string, resolution: ModuleResolution): Promise<ScenarioModule> {
        const read = this.#modules.get(pathname) ?? this.#read(pathname, resolution);
        this.#modules.set(pathname, read);

        return await read;
    }

    /** Read a module's file, rewriting a script's imports and listing its static ones. */
    async #read(pathname: string, resolution: ModuleResolution): Promise<ScenarioModule> {
        // read the file from its build
        const located = present(resolution.locate(pathname), `module '${pathname}'`);
        const build = await this.#store.contents(located.build);
        const file = await build.file(located.path);
        const body = await build.load(located.path);
        const type = file.mediaType;

        // rewrite a script's imports to the page's addresses
        if (type === MODULE_TYPE) {
            const rewritten = await resolution.rewrite(new TextDecoder().decode(body), pathname);

            return { body: rewritten, type };
        }

        return { body, type };
    }
}

/** Read the seconds from a moment of the test host's clock to another, now by default. */
function secondsSince(started: number, ended: number = testHost().clock.now()): string {
    return ((ended - started) / MILLISECONDS_PER_SECOND).toFixed(1);
}

/** Answer a build's file with the media type the build lists for it. */
async function serve(build: BuildReader, path: string): Promise<Response> {
    // answer a path the package does not list as not found, such as a browser's favicon
    if (!(await build.has(path))) {
        return new Response(null, { status: 404 });
    }
    const listed = await build.file(path);
    const headers = { "content-type": listed.mediaType };

    return new Response(await build.load(path), { headers });
}
