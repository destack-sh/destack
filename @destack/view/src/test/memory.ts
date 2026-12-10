import { Caller } from "@destack/access";
import { CompilerPool, Linker, outputsOf, Workspace } from "@destack/build";
import { BuildBundle } from "@destack/build/bundle";
import { testStore } from "@destack/build/test";
import { Toolchain } from "@destack/check/toolchain";
import { TelemetryScope } from "@destack/telemetry";
import { Catalog } from "@destack/locale";
import { join } from "node:path";
import { OriginPath, PackageModule, PackageName } from "@destack/package";
import { Resolver } from "@destack/package/resolver";
import { MediaType, type PackageFile } from "@destack/package/file";
import {
    BuildImage,
    BuildManifest,
    type BuildReader,
    ImportMap,
    MODULE_TYPE,
    ModuleResolution,
} from "@destack/package/manifest";
import { type Digest, present, schema } from "@destack/schema";
import type { TestProject } from "@destack/test";
import { OPEN_VARIABLE } from "@destack/test";
import { testHost } from "@destack/test/host";
import { chromium } from "playwright";
import { OpenPath, ViewAddress } from "../declare/address.ts";
import {
    HOST_PARAMETER,
    SCENARIO_ADDRESS,
    SCENARIO_VIEW,
    ViewContext,
} from "../declare/context.ts";
import { AssetIndex, StaticHost } from "../static/host.ts";

/** The caching of a module, whose address carries its build: a year, never revalidated. */
const IMMUTABLE = "public, max-age=31536000, immutable";

/** The space a test scenario page's context names, which no page opens. */
const SPACE = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001");

/** The fields of a package.json the scenario server reads: its name and devDependencies. */
const PackageManifest = schema.looseObject({
    name: schema.string(),
    devDependencies: schema.record(schema.string(), schema.string()).exactOptional(),
});

/** The field of a destack.json the scenario server reads: the package's role. */
const Role = schema.looseObject({ role: schema.string() });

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
    // serve live modules to a run that follows the source, else the bundle a release serves
    const isFollowing =
        project.vitest.config.watch || testHost().process.variables[OPEN_VARIABLE] === "1";
    const serving = isFollowing ? "live" : "bundle";
    const server = await ScenarioServer.open(project.config.root, store, compilers, serving);
    project.onTestsRerun(async () => server.rebuild());

    // serve each app the package develops against at its own origin, as installations of the space
    const host = testHost();
    const apps = new Map<string, string>();
    for (const directory of await ScenarioServer.apps(project.config.root)) {
        const app = await ScenarioServer.open(directory, store, compilers, serving);
        project.onTestsRerun(async () => app.rebuild());
        const served = host.server.http({
            hostname: "127.0.0.1",
            port: 0,
            fetch: async (request) => await app.answer(request),
        });
        started.defer(async () => served.stop(true));
        apps.set(app.installation, served.url.origin);
    }

    // answer the scenario page, the apps' opening, the modules and the package's static site
    const listener = host.server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) =>
            (await server.launch(request, apps)) ?? (await server.answer(request)),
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
        const served = [...apps].map(([name, at]) => `app ${name}: ${at}${OriginPath.scenario}\n`);
        host.process.stderr.writeSync(
            `scenarios: ${origin}${OriginPath.scenario}?name=<scenario>\nsite: ${origin}/\n${served.join("")}`,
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
    /** How the page loads its code: live modules, or the bundle a release loads. */
    readonly code:
        | { readonly kind: "live" }
        | { readonly kind: "bundle"; readonly bundle: BuildBundle };
}

/** How a scenario page loads its code: live modules, or bundled as a release. */
type ScenarioServing = "live" | "bundle";

/** A package's scenario page, built on each change. */
class ScenarioServer {
    /** The installation name the package's app takes in a space: its local name. */
    readonly installation: string;
    /** The package's directory. */
    readonly #root: string;
    /** The store the builds live in. */
    readonly #store: Awaited<ReturnType<typeof testStore>>;
    /** The compilers the builds run on. */
    readonly #compilers: CompilerPool;
    /** How the page loads its code. */
    readonly #serving: ScenarioServing;
    /** Each module read once, as its address names its contents, across builds. */
    readonly #modules = new Map<string, Promise<ScenarioModule>>();
    /** Each build's reader, opened once, as an origin keeps them, so its files are located once. */
    readonly #readers = new Map<Digest, Promise<BuildReader>>();
    /** The latest build, or why it failed. */
    #build: ScenarioBuild | Error | undefined;

    /** Serve a package over its builds' store and compilers. */
    private constructor(
        root: string,
        installation: string,
        store: Awaited<ReturnType<typeof testStore>>,
        compilers: CompilerPool,
        serving: ScenarioServing,
    ) {
        // keep its name in a space, its directory, its builds' store and compilers, and how it serves
        this.installation = installation;
        this.#root = root;
        this.#store = store;
        this.#compilers = compilers;
        this.#serving = serving;
    }

    /** List the directories of the apps a package develops against, its app devDependencies. */
    static async apps(root: string): Promise<readonly string[]> {
        // read the package's devDependencies, each where its node_modules links it
        const { files } = testHost();
        const manifest = PackageManifest.parse(
            JSON.parse(await files.readTextFile(join(root, "package.json"))),
        );
        const directories = await Promise.all(
            Object.keys(manifest.devDependencies ?? {}).map(
                async (name) => await files.realPath(join(root, "node_modules", name)),
            ),
        );

        // keep those an app's definition marks
        const roles = await Promise.all(
            directories.map(async (directory) => {
                const path = join(directory, "destack.json");
                const isDefined = await files.exists(path);

                return isDefined
                    ? Role.parse(JSON.parse(await files.readTextFile(path))).role
                    : undefined;
            }),
        );

        return directories.filter((_, index) => roles[index] === "app");
    }

    /** Launch an app the open path asks for at its scenario page, absent for another path. */
    async launch(
        request: Request,
        apps: ReadonlyMap<string, string>,
    ): Promise<Response | undefined> {
        // take only the open path
        const url = new URL(request.url);
        if (url.pathname !== OriginPath.open) {
            return undefined;
        }

        // find the app of the address's installation
        const address = present(OpenPath.read(url), "the address the open path asks for");
        const parts = present(ViewAddress.parts(address), `the parts of address '${address}'`);
        const origin = apps.get(parts.installation);
        if (origin === undefined) {
            return Response.json(
                { code: "NOT_FOUND", message: `installation '${parts.installation}' not found` },
                { status: 404 },
            );
        }

        // show its first scenario, framed by this page
        // NOTE #Incomplete: the app shows its first scenario, at that scenario's path, whatever view and path the address asks for
        const location = new URL(`${origin}${OriginPath.scenario}`);
        location.searchParams.set(HOST_PARAMETER, url.origin);

        return Response.json({ location: location.href });
    }

    /** Build a package's page. */
    static async open(
        root: string,
        store: Awaited<ReturnType<typeof testStore>>,
        compilers: CompilerPool,
        serving: ScenarioServing,
    ): Promise<ScenarioServer> {
        // call it by its package's local name, as an installation is by default
        const { files } = testHost();
        const manifest = PackageManifest.parse(
            JSON.parse(await files.readTextFile(join(root, "package.json"))),
        );
        const installation = PackageName.split(manifest.name).local;
        const page = new ScenarioServer(root, installation, store, compilers, serving);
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
        // build in a span, with each phase's seconds on it
        const scope = TelemetryScope.of(import.meta.destack.package, testHost().telemetry);

        return await scope.span("destack.test.page.build", {}, async (span) => {
            // build every output of the package, as `destack dev` does, and its image
            const { clock, crypto, process } = testHost();
            const started = clock.now();
            const store = this.#store;
            const resolver = await Resolver.host(
                testHost().files,
                import.meta.destack.package.version,
            );
            const opened = await Workspace.open(this.#root, this.#compilers, { resolver });
            const workspace = await opened.package();
            const reader = await workspace.build({
                outputs: outputsOf(workspace.root.packageJson),
                mode: "development",
            });
            const stored = await store.image(
                await workspace.image(await reader.digest(), { mode: "development" }),
            );

            // link the builtins the image leaves to its host, as a machine does from its layer
            const host = await workspace.host({ mode: "development" });
            const image = await host.link(stored, (digest) => store.get(digest));
            const imageDigest = await store.putImage(image);
            const built = clock.now();

            // resolve the package's modules
            const base = `${OriginPath.build}/`;
            const map = await BuildImage.imports(image, "browser", base, (digest) =>
                store.contents(digest),
            );
            const resolution = await ModuleResolution.of(
                map,
                image.root,
                { builds: base, modules: `${OriginPath.module}/` },
                (build) => store.contents(build),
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

            // load the page's code, its preloads and stylesheets, as an origin does
            const resolved = clock.now();
            const head = await this.#head(imageDigest, page, resolution, context.base);
            const linked = clock.now();

            // index the public files, the assets of every build the page imports, and the static site, as an origin does
            const files = StaticHost.publicFiles(reader.manifest, await reader.files());
            const builds = new Set([image.root, ...ImportMap.builds(map, base)]);
            const assets = await AssetIndex.of(
                builds,
                async (digest) => await store.contents(digest),
            );
            const indexed = clock.now();
            const site = await StaticHost.open(reader.manifest, files, undefined, async (file) =>
                reader.load(file.path),
            );
            const build = {
                reader,
                resolution,
                context,
                ...head,
                assets,
                site,
            };
            const phases = [
                `build ${secondsSince(started, built)} s`,
                `resolution ${secondsSince(built, resolved)} s`,
                `${this.#serving} ${secondsSince(resolved, linked)} s (${head.preloads.length} preloads)`,
                `assets ${secondsSince(linked, indexed)} s`,
                `site ${secondsSince(indexed)} s`,
            ];
            process.stderr.writeSync(
                `scenario page: built in ${secondsSince(started)} s (${phases.join(", ")})\n`,
            );
            span.setAttributes({
                "destack.test.page.compile": secondsSince(started, built),
                "destack.test.page.resolution": secondsSince(built, resolved),
                "destack.test.page.code": this.#serving,
                "destack.test.page.code.duration": secondsSince(resolved, linked),
                "destack.test.page.preloads": head.preloads.length,
                "destack.test.page.assets": secondsSince(linked, indexed),
                "destack.test.page.site": secondsSince(indexed),
            });

            return build;
        });
    }

    /** Read the page's code: its bundle as a release loads it, else its live modules. */
    async #head(
        image: Digest,
        page: { readonly entrypoint: string; readonly stylesheets: readonly string[] },
        resolution: ModuleResolution,
        base: string,
    ): Promise<Pick<ScenarioBuild, "entry" | "stylesheets" | "preloads" | "code">> {
        // link the image's bundle and read the page's export from it, as an origin does for a release
        if (this.#serving === "bundle") {
            const store = this.#store;
            const bundle = await new Linker(store).link("browser", [image], []);
            const root = await store.contents((await store.image(image)).root);
            const key = BuildBundle.path(
                BuildManifest.package(root.manifest).name,
                page.entrypoint,
            );
            const head = bundle.head(key);
            const chunks = `${OriginPath.chunk}/`;

            return {
                entry: `${chunks}${head.script}.js`,
                stylesheets: head.stylesheets.map((path) => `${chunks}${path}`),
                preloads: head.preloads.map((digest) => `${chunks}${digest}.js`),
                code: { kind: "bundle", bundle },
            };
        }
        // else preload the live modules' static imports and link the stylesheets they reach
        else {
            const entry = resolution.url((await this.#store.image(image)).root, page.entrypoint);
            const links = await resolution.links(entry, async (url) => {
                const { body, type } = await this.#module(url, resolution);

                return type === MODULE_TYPE && typeof body === "string" ? body : undefined;
            });
            const own = page.stylesheets.map((path) => `${base}/${path}`);

            return {
                entry,
                stylesheets: [...own, ...links.stylesheets],
                preloads: links.preloads,
                code: { kind: "live" },
            };
        }
    }

    /** Answer a file of the page's bundle, unchanging under its digest. */
    async #chunk(path: string, bundle: BuildBundle): Promise<Response> {
        // refuse a path outside the bundle
        const file = bundle.file(path);
        if (file === undefined) {
            return new Response(null, { status: 404 });
        }

        // answer it by its type
        const type = MediaType.of(path);
        const headers = { "content-type": type, "cache-control": IMMUTABLE };

        return new Response(await file, { headers });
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
        // answer the package module a bundle leaves to its installation, as an origin does
        else if (
            build.code.kind === "bundle" &&
            pathname === `${OriginPath.chunk}/${PackageModule.path}`
        ) {
            return await serve(build.reader, PackageModule.path);
        }
        // answer a file of the page's bundle
        else if (build.code.kind === "bundle" && pathname.startsWith(`${OriginPath.chunk}/`)) {
            return await this.#chunk(
                pathname.slice(`${OriginPath.chunk}/`.length),
                build.code.bundle,
            );
        }
        // answer a module
        else if (pathname.startsWith(build.resolution.prefixes.modules)) {
            const { body, type } = await this.#module(pathname, build.resolution);
            const headers = { "content-type": type, "cache-control": IMMUTABLE };

            return new Response(body, { headers });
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
        const opening = this.#readers.get(located.build) ?? this.#store.contents(located.build);
        this.#readers.set(located.build, opening);
        const build = await opening;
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
