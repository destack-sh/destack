import { InstallationOrigin, SpaceAddress } from "@destack/account/address";
import { Caller } from "@destack/access";
import { CompilerPool, BuildLinker, outputsOf, Workspace } from "@destack/build";
import type { LocalBuildStore } from "@destack/build/store";
import { BuildBundle } from "@destack/build/bundle";
import type { Environment } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import { Catalog, SOURCE_LOCALE } from "@destack/locale";
import { join } from "node:path";
import {
    OriginPath,
    PackageModule,
    PackageName,
    PackageRole,
    SessionToken,
} from "@destack/package";
import type { Resolver } from "@destack/package/resolver";
import { FileResponse, MediaType, type PackageFile } from "@destack/package/file";
import {
    BuildImage,
    BuildManifest,
    type BuildReader,
    MANIFEST_PATH,
    ViewDescription,
} from "@destack/package/manifest";
import { Digest, present, schema } from "@destack/schema";
import {
    CatalogSet,
    HOST_PARAMETER,
    HOSTED_PARAMETERS,
    SCENARIO_ADDRESS,
    SCENARIO_VIEW,
    ViewContext,
} from "../declare/context.ts";
import { FrameFailure, PageHead } from "../declare/render.ts";
import { ViewState } from "../declare/state.ts";
import { FailurePage } from "../static/failure.ts";
import { AssetIndex, StaticHost } from "../static/host.ts";
import { VIEW_PARAMETER } from "./page/address.ts";
import { ViewError } from "../error/error.ts";
import { CallError } from "@destack/object";
import { Failure } from "@destack/error";

/** The path prefix for shared post-setup memory space snapshots across tabs. */
const SNAPSHOT_PATH = `${OriginPath.scenario}/snapshot/`;

/** The session a scenario page answers token exchanges with. */
const SCENARIO_SESSION = "scenario";

/** The space a test scenario page's context names, opened by no page. */
const SPACE = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001");

/** The installation a test scenario page's context names, held by no space. */
const INSTALLATION = schema
    .identifier("installation")
    .parse("installation-01996ab0-0000-7000-8000-000000000002");

/** The account of the test scenario page's space. */
const ACCOUNT = schema.identifier("account").parse("account-01996ab0-0000-7000-8000-000000000003");

/** The field of a package.json the scenario server reads: its name. */
const PackageManifest = schema.looseObject({ name: schema.string() });

/** Milliseconds per second. */
const MILLISECONDS_PER_SECOND = 1000;

/** Bun's maximum HTTP idle timeout in seconds, covering a cold first-request scenario build. */
const MAX_IDLE_SECONDS = 255;

/** The universe a test scenario page's context names, reached by no page. */
const UNIVERSE = "http://universe.test";

/** The host environment required to build and serve a scenario origin. */
export type ScenarioEnvironment = Environment<"files" | "server" | "process">;

/** Options for serving a package's scenarios over an HTTP origin. */
export interface ScenarioOriginOptions {
    /** The package's directory. */
    readonly root: string;
    /** The build store serving builds and blobs. */
    readonly store: LocalBuildStore;
    /** The compiler pool compiling the package and its fixture apps. */
    readonly compilers: CompilerPool;
    /** The host environment providing files, HTTP server, clock, process, and telemetry. */
    readonly environment: ScenarioEnvironment;
    /** Whether to build before the first request, with warm bundles. */
    readonly isEager?: boolean;
    /** Whether to reuse warm compiler bundles across rebuilds. */
    readonly isWarm?: boolean;
    /** Relative scenario files to include in the scenario page, all scenarios when absent. */
    readonly scenarios?: readonly string[];
    /** Report build phases to a watchdog or logger. */
    readonly onProgress?: (phase: string) => void;
}

/** A local HTTP origin serving a package's scenario page and its fixture apps. */
export class ScenarioOrigin implements AsyncDisposable {
    /** The package's scenario origin URL. */
    readonly origin: string;
    /** The interactive scenario preview URL. */
    readonly previewUrl: string;
    /** The package's installation name. */
    readonly installation: string;
    /** The root package's scenario server. */
    readonly #server: ScenarioServer;
    /** The shared workspaces across the package and its fixture apps. */
    readonly #workspaces: ScenarioWorkspace;
    /** The fixture apps registered for this package, by hostname label. */
    readonly #apps: Map<string, ScenarioServer>;
    /** All opened fixture app servers. */
    readonly #appServers: ScenarioServer[];
    /** The local HTTP listener serving the origin. */
    readonly #listener: ReturnType<ScenarioEnvironment["server"]["http"]>;
    /** Whether the initial build has been prepared. */
    #isPrepared: boolean;

    /** Create a running scenario HTTP origin and its servers. */
    private constructor(
        origin: string,
        server: ScenarioServer,
        workspaces: ScenarioWorkspace,
        apps: Map<string, ScenarioServer>,
        appServers: ScenarioServer[],
        listener: ReturnType<ScenarioEnvironment["server"]["http"]>,
        isPrepared: boolean,
    ) {
        // store the origin, its scenario servers, and its listener
        this.origin = origin;
        this.previewUrl = `${origin}${OriginPath.scenario}`;
        this.installation = server.installation;
        this.#server = server;
        this.#workspaces = workspaces;
        this.#apps = apps;
        this.#appServers = appServers;
        this.#listener = listener;
        this.#isPrepared = isPrepared;
    }

    /** Open an HTTP origin serving a package's scenarios and fixture apps. */
    static async open(options: ScenarioOriginOptions): Promise<ScenarioOrigin> {
        // open the root scenario server and its shared workspace cache
        const host = options.environment;
        const isEager = options.isEager === true;
        const workspaces = new ScenarioWorkspace(options.compilers, host, options.onProgress);
        const server = await ScenarioServer.open(
            options.root,
            options.store,
            options.compilers,
            isEager,
            workspaces,
            isEager || options.isWarm === true,
            options.scenarios,
            host,
        );

        // start fixture apps once the package builds
        const apps = new Map<string, ScenarioServer>();
        const appServers: ScenarioServer[] = [];
        let prepared: Promise<void> | undefined;
        let isPrepared = false;
        const prepare = async (): Promise<void> => {
            prepared ??= openFixtures(
                server,
                apps,
                appServers,
                options.store,
                options.compilers,
                isEager,
                workspaces,
                host,
            )
                .then(() => {
                    isPrepared = true;
                })
                .catch((error: unknown) => {
                    prepared = undefined;
                    throw error;
                });

            return await prepared;
        };
        if (isEager) {
            await prepare();
        }

        // answer the scenario page, the apps' opening, the modules and the package's static site
        const answer = async (request: Request): Promise<Response> => {
            // answer a probe once prepared
            await prepare();
            if (request.method === "HEAD") {
                return new Response(null, { status: 204 });
            }

            // refuse a frame of an installation without a build
            const [label = ""] = new URL(request.url).hostname.split(".");
            const app = apps.get(label);
            const isBuilt =
                app !== undefined || label === ScenarioServer.label(server.installation);
            if (!isBuilt && ViewState.navigation(request) === "frame") {
                return refuse(request, label, host.telemetry);
            }

            // send a frame of a view to its scenario, the package's own and a fixture app's alike
            const framed = (app ?? server).frame(request);
            if (framed !== undefined) {
                return framed;
            }

            // answer a fixture app at its origin, else the page
            return app === undefined
                ? await server.answer(request)
                : ScenarioServer.share(await app.answer(request));
        };

        // serve the answers, refusing with the call error of any failure
        const listener = host.server.http({
            hostname: "127.0.0.1",
            port: 0,
            idleTimeout: MAX_IDLE_SECONDS,
            fetch: async (request) => {
                try {
                    return await answer(request);
                } catch (error) {
                    return CallError.response(error, host.telemetry);
                }
            },
        });
        const origin = `http://${ScenarioServer.label(server.installation)}.localhost:${listener.url.port}`;

        return new ScenarioOrigin(
            origin,
            server,
            workspaces,
            apps,
            appServers,
            listener,
            isPrepared,
        );
    }

    /** List the scenario preview URLs of the registered fixture apps. */
    apps(): readonly string[] {
        return [...this.#apps.keys()].map(
            (label) => `http://${label}.localhost:${this.#listener.url.port}${OriginPath.scenario}`,
        );
    }

    /** List the directories of the packages the latest builds compiled. */
    directories(): readonly string[] {
        const servers = [this.#server, ...this.#appServers];

        return [...new Set(servers.flatMap((server) => server.directories))];
    }

    /** Rebuild the root package and any built fixture apps after source edits. */
    async rebuild(): Promise<void> {
        // drop cached workspaces so reruns pick up edits, then rebuild built servers in parallel
        if (!this.#isPrepared && !this.#server.isBuilt) {
            return;
        }
        this.#workspaces.reset();
        await Promise.all([
            this.#server.rebuild(),
            ...this.#appServers.map((app) => app.rebuild()),
        ]);
    }

    /** Stop the HTTP listener serving this scenario origin. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#listener.stop(true);
    }
}

/** A running headless Chromium server exposing a Playwright WebSocket endpoint. */
export interface ScenarioBrowser {
    /** Return the WebSocket endpoint Playwright clients connect to. */
    readonly wsEndpoint: () => string;
    /** Close the headless Chromium server. */
    readonly close: () => Promise<void>;
    /** Register a listener called when the browser server closes. */
    readonly on: (event: "close", listener: () => void) => void;
}

/** Launch a headless Chromium server for browser scenarios. */
export async function launchBrowser(): Promise<ScenarioBrowser> {
    const { chromium } = await import("playwright");

    return await chromium.launchServer({ headless: true });
}

/** One build of the package as its scenario page serves it. */
interface ScenarioBuild {
    /** The package's build. */
    readonly reader: BuildReader;
    /** The page's image: the package build and its dependency builds. */
    readonly image: BuildImage;
    /** The context the page's document carries. */
    readonly context: ViewContext;
    /** What the scenario page's head links. */
    readonly head: PageHead;
    /** What the static site's pages link, absent for a package without one. */
    readonly siteHead: PageHead | undefined;
    /** The assets of the package's build and of the builds it imports. */
    readonly assets: AssetIndex;
    /** The package's static site, absent for a package without one. */
    readonly site: StaticHost | undefined;
    /** The linked bundle the page loads. */
    readonly bundle: BuildBundle;
    /** Cached bundle chunk bytes by path, avoiding repeated store reads across concurrent tabs. */
    readonly chunks: Map<string, Promise<Uint8Array<ArrayBuffer>>>;
}

/** Shared resolver, opened workspaces, and progress hook across scenario servers of one run. */
class ScenarioWorkspace {
    /** The compilers workspaces build on. */
    readonly #compilers: CompilerPool;
    /** The host environment providing files. */
    readonly #environment: ScenarioEnvironment;
    /** The progress callback, absent outside a watchdog-tracked run. */
    readonly #onProgress: ((phase: string) => void) | undefined;
    /** The resolver of the toolchain's engine, opened once. */
    #resolver: Promise<Resolver> | undefined;
    /** Opened workspaces for the current build wave, reused across sibling fixture apps. */
    readonly #opened: Workspace[] = [];

    /** Share workspaces across scenario servers of one run. */
    constructor(
        compilers: CompilerPool,
        environment: ScenarioEnvironment,
        onProgress?: (phase: string) => void,
    ) {
        this.#compilers = compilers;
        this.#environment = environment;
        this.#onProgress = onProgress;
    }

    /** Open the workspace owning a package directory, reusing one opened for its root. */
    async open(root: string): Promise<Workspace> {
        // reuse an already-opened workspace whose root encloses this package
        const existing = this.#opened.find(
            (workspace) =>
                root === workspace.directory || root.startsWith(`${workspace.directory}/`),
        );
        if (existing !== undefined) {
            return existing;
        }

        // open the engine of the compilers' toolchain
        const { files } = this.#environment;
        this.#resolver ??= this.#compilers.toolchain().then((toolchain) => toolchain.engine(files));
        const resolver = await this.#resolver;

        // refuse a package of another engine, whose dependencies would come from this one
        const { name } = PackageManifest.parse(
            JSON.parse(await files.readTextFile(join(root, "package.json"))),
        );
        const own = resolver.packages.get(name);
        if (own !== undefined && (await files.realPath(own)) !== (await files.realPath(root))) {
            throw ViewError.of(
                "SOURCE_INVALID",
                `source '${root}' is invalid: the running engine has '${name}' at '${own}'`,
            );
        }

        // open a fresh workspace
        const opened = await Workspace.open(root, this.#compilers, { resolver });
        this.#opened.push(opened);

        return opened;
    }

    /** Drop cached workspaces before a rerun so source edits re-read cleanly. */
    reset(): void {
        this.#opened.length = 0;
    }

    /** Report a build phase to the run's watchdog. */
    note(phase: string): void {
        this.#onProgress?.(phase);
    }
}

/** A package's scenario page, built on each change. */
export class ScenarioServer {
    /** The installation name the package's app takes in a space: its local name. */
    readonly installation: string;
    /** The package's directory. */
    readonly #root: string;
    /** The store the builds live in. */
    readonly #store: LocalBuildStore;
    /** The host environment providing files, clock, process, and telemetry. */
    readonly #environment: ScenarioEnvironment;
    /** Shared workspaces and progress hook for the run. */
    readonly #workspaces: ScenarioWorkspace;
    /** Whether to keep the compiler's warm Vite bundle across rebuilds. */
    readonly #isWarm: boolean;
    /** Relative scenario files to include in the scenario page, all scenarios when absent. */
    readonly #scenarios: readonly string[] | undefined;
    /** The directories of the packages the latest build compiled, its own before the first. */
    #directories: readonly string[];
    /** The latest build, or why it failed. */
    #build: ScenarioBuild | Error | undefined;
    /** An in-flight initial build, coalesced across concurrent requests. */
    #building: Promise<void> | undefined;
    /** Serialized post-setup memory space snapshots shared across tabs, cleared on rebuild. */
    readonly #snapshots = new Map<string, Uint8Array<ArrayBuffer>>();

    /** Serve a package over its builds' store and workspaces. */
    private constructor(
        root: string,
        installation: string,
        store: LocalBuildStore,
        environment: ScenarioEnvironment,
        workspaces: ScenarioWorkspace,
        isWarm: boolean,
        scenarios: readonly string[] | undefined,
    ) {
        // store its name in a space, its directory, and its builds' store and workspaces
        this.installation = installation;
        this.#root = root;
        this.#directories = [root];
        this.#store = store;
        this.#environment = environment;
        this.#workspaces = workspaces;
        this.#isWarm = isWarm;
        this.#scenarios = scenarios;
    }

    /** The directories of the packages the latest build compiled, its own before the first. */
    get directories(): readonly string[] {
        return this.#directories;
    }

    /** Report whether this server has completed at least one build. */
    get isBuilt(): boolean {
        return this.#build !== undefined;
    }

    /** List the directories of the fixture apps in the build. */
    async fixtures(): Promise<readonly string[]> {
        // read the fixture apps of the scenario page, and fail on a failed build
        const build = present(this.#build, "the package's build");
        if (build instanceof Error) {
            throw build;
        }
        const page = present(
            build.reader.manifest.outputs["browser"]?.scenario,
            "the package's scenario page",
        );

        // resolve each app through node_modules
        const { files } = this.#environment;

        return await Promise.all(
            page.fixtures.map(
                async (name) => await files.realPath(join(this.#root, "node_modules", name)),
            ),
        );
    }

    /** Allow any origin to read a response. */
    static share(answer: Response): Response {
        const shared = new Response(answer.body, answer);
        shared.headers.set("access-control-allow-origin", "*");

        return shared;
    }

    /** Write the hostname label of an installation of the scenario page's space. */
    static label(installation: string): string {
        return InstallationOrigin.format({
            ...SpaceAddress.origin(SCENARIO_ADDRESS),
            name: installation,
        });
    }

    /** Send a frame of a view's path to the scenario page, which opens the view alone. */
    frame(request: Request): Response | undefined {
        // take only frames
        const url = new URL(request.url);
        if (
            request.headers.get("sec-fetch-dest") !== "iframe" ||
            url.pathname.startsWith(OriginPath.root)
        ) {
            return undefined;
        }

        // read the path's view
        const build = present(this.#build, "the scenario page's build");
        if (build instanceof Error) {
            throw build;
        }
        const views = ViewDescription.list(build.reader.manifest);
        const [label = ""] = url.hostname.split(".");
        const name = present(
            InstallationOrigin.parse(label)?.name,
            `the installation of '${url.hostname}'`,
        );
        const { view, path } = ViewDescription.read(views, url.pathname);

        // open the view at its path
        const location = new URL(OriginPath.scenario, url);
        location.search = url.search;
        location.searchParams.set(
            VIEW_PARAMETER,
            present(
                view ?? ViewDescription.main(views),
                `a view of '${name}' at '${url.pathname}'`,
            ),
        );

        // keep the view's own query in its path
        const query = new URLSearchParams(url.search);
        for (const parameter of HOSTED_PARAMETERS) {
            query.delete(parameter);
        }
        const at = query.size === 0 ? path : `${path}?${query.toString()}`;
        location.searchParams.set("properties", JSON.stringify({ path: at }));

        return Response.redirect(location.href, 303);
    }

    /** Open a package's scenario server, building eagerly when requested. */
    static async open(
        root: string,
        store: LocalBuildStore,
        compilers: CompilerPool,
        isEager = false,
        workspaces?: ScenarioWorkspace,
        isWarm = false,
        scenarios?: readonly string[],
        environment?: ScenarioEnvironment,
    ): Promise<ScenarioServer> {
        // call it by its package's local name
        const host = present(environment, "the scenario environment");
        const resolvedWorkspaces = workspaces ?? new ScenarioWorkspace(compilers, host);
        const { files } = host;
        const manifest = PackageManifest.parse(
            JSON.parse(await files.readTextFile(join(root, "package.json"))),
        );
        const installation = PackageName.split(manifest.name).local;
        const page = new ScenarioServer(
            root,
            installation,
            store,
            host,
            resolvedWorkspaces,
            isWarm,
            scenarios,
        );
        if (isEager) {
            await page.rebuild();
        }

        return page;
    }

    /** Build the package again and serve that build, else its failure until the next build. */
    async rebuild(): Promise<void> {
        // coalesce concurrent rebuilds triggered by file-watch and open-session reruns
        this.#building ??= this.#rebuildOnce().finally(() => {
            this.#building = undefined;
        });

        await this.#building;
    }

    /** Run one build pass and store either the built page or its failure. */
    async #rebuildOnce(): Promise<void> {
        // drop snapshots from the previous build, then keep the build or its failure
        this.#snapshots.clear();
        try {
            this.#build = await this.#compose();
        } catch (error) {
            const failure = error instanceof Error ? error : new TypeError(String(error));
            this.#environment.process.stderr.writeSync(
                `scenario page: build failed: ${failure.message}\n`,
            );
            this.#build = failure;
        }
    }

    /** Build the package and its page, keeping the modules read before. */
    async #compose(): Promise<ScenarioBuild> {
        // build in a span, with each phase's seconds on it
        const scope = TelemetryScope.of(import.meta.destack.package, this.#environment.telemetry);

        return await scope.span("destack.test.page.build", {}, async (span) => {
            // build the browser output the scenario page serves, and its image
            const { clock, process } = this.#environment;
            const started = clock.now();
            const store = this.#store;
            const note = (phase: string) => this.#workspaces.note(`${this.installation}:${phase}`);
            note("workspace");
            const opened = await this.#workspaces.open(this.#root);
            const workspace = await opened.package(this.#root, "development");
            this.#directories = workspace.members.map((member) => member.directory);
            const available = outputsOf(workspace.root.packageJson);
            const { role } = workspace.root.packageJson.definition;
            const isInstallable = PackageRole.isInstallable(role);
            const outputs =
                available["browser"] === undefined
                    ? available
                    : {
                          browser: isInstallable
                              ? available["browser"]
                              : { ...available["browser"], entries: {} },
                      };
            note("build");
            const reader = await workspace.build({
                outputs,
                ...(this.#isWarm ? { isWarm: true } : {}),
                ...(!isInstallable && this.#scenarios !== undefined
                    ? { scenarios: this.#scenarios }
                    : {}),
            });
            const stored = await store.image(
                await workspace.image(await reader.digest(), {}, "none"),
            );

            // link the builtins the image leaves to its host
            note("host");
            const host = await workspace.host({});
            const image = await host.link(stored, (digest) => store.get(digest));
            const imageDigest = await store.putImage(image);
            const built = clock.now();

            // link the page's bundle, preloads and stylesheets
            note("bundle");
            const resolved = clock.now();
            const page = present(
                reader.manifest.outputs["browser"]?.scenario,
                "the package's scenario page",
            );
            const linker = new BuildLinker(store, "development");
            const bundle = await linkScenario(linker, store, image, imageDigest);
            const head = await this.#head(imageDigest, page, bundle);

            // describe the page's context, with the catalogs of each package it imports
            const { id, name } = BuildManifest.package(reader.manifest);
            const catalogs = bundle
                .catalogs(BuildBundle.path(name, page.entrypoint))
                .map((catalog) => ({ path: Catalog.path(catalog, id), digest: catalog.digest }));
            const context = {
                installation: { id: INSTALLATION, name: "home" },
                space: SPACE,
                account: ACCOUNT,
                address: SCENARIO_ADDRESS,
                view: SCENARIO_VIEW,
                build: imageDigest,
                link: imageDigest,
                base: "",
                root: `/${SCENARIO_VIEW}`,
                user: Caller.anonymous().subject,
                locale: SOURCE_LOCALE,
                timeZone: "UTC",
                universe: UNIVERSE,
                pages: UNIVERSE,
                catalogs: await CatalogSet.group(catalogs, store.environment.crypto),
            } satisfies ViewContext;

            // link the page of the static site
            const siteView = ViewDescription.site(reader.manifest.outputs, undefined);
            const siteHead =
                siteView === undefined
                    ? undefined
                    : await this.#head(
                          imageDigest,
                          present(
                              ViewDescription.list(reader.manifest)[siteView.name],
                              "the site's view",
                          ),
                          bundle,
                      );
            const linked = clock.now();

            // index the public files, build assets and static site
            note("assets");
            const files = StaticHost.publicFiles(reader.manifest, await reader.files());
            const builds = new Set(BuildImage.builds(image));
            const assets = await AssetIndex.of(
                builds,
                async (digest) => await store.contents(digest),
            );
            const indexed = clock.now();
            const site = await StaticHost.open(reader.manifest, files, undefined, async (file) =>
                reader.load(file.path),
            );
            note("done");
            const build = {
                reader,
                image,
                context,
                head,
                siteHead,
                bundle,
                chunks: new Map(),
                assets,
                site,
            };
            const phases = [
                `build ${secondsSince(started, built)} s`,
                `resolution ${secondsSince(built, resolved)} s`,
                `bundle ${secondsSince(resolved, linked)} s (${head.preloads.length} preloads)`,
                `assets ${secondsSince(linked, indexed)} s`,
                `site ${secondsSince(indexed, clock.now())} s`,
            ];
            const finished = clock.now();
            process.stderr.writeSync(
                `scenario page: built in ${secondsSince(started, finished)} s (${phases.join(", ")})\n`,
            );
            span.setAttributes({
                "destack.test.page.compile": secondsSince(started, built),
                "destack.test.page.resolution": secondsSince(built, resolved),
                "destack.test.page.code": "bundle",
                "destack.test.page.code.duration": secondsSince(resolved, linked),
                "destack.test.page.preloads": head.preloads.length,
                "destack.test.page.assets": secondsSince(linked, indexed),
                "destack.test.page.site": secondsSince(indexed, finished),
            });

            return build;
        });
    }

    /** Read a page's head from its bundle export. */
    async #head(
        image: Digest,
        page: { readonly entrypoint: string },
        bundle: BuildBundle,
    ): Promise<PageHead> {
        // read the page's export from the bundle
        const { root } = await this.#store.image(image);
        const { manifest } = await this.#store.contents(root);
        const key = BuildBundle.path(BuildManifest.package(manifest).name, page.entrypoint);

        return bundle.head(key, "", "static");
    }

    /** Answer a file of the page's bundle, unchanging under its digest. */
    async #chunk(path: string, build: ScenarioBuild): Promise<Response> {
        // read from the build's in-memory chunk cache, refusing paths outside the bundle
        let loading = build.chunks.get(path);
        if (loading === undefined) {
            const file = build.bundle.file(path) ?? build.bundle.host?.file(path);
            if (file === undefined) {
                throw ViewError.of(
                    "VIEW_NOT_FOUND",
                    `chunk '${path}' of the scenario page not found`,
                );
            }
            loading = file.catch((error: unknown) => {
                build.chunks.delete(path);
                throw error;
            });
            build.chunks.set(path, loading);
        }

        // answer it by its type
        const type = MediaType.of(path);
        const headers = {
            "content-type": type,
            "cache-control": FileResponse.cacheControl("immutable", "public"),
        };

        return new Response(await loading, { headers });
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
        const isCatalog = Catalog.at(path) !== undefined;
        const { id } = BuildManifest.package(build.reader.manifest);
        const address = BuildBundle.locate(pathname);

        // answer the document
        if (pathname === OriginPath.scenario) {
            return PageHead.document(
                build.context,
                build.head,
                FailurePage.templates(build.context.locale),
                null,
            );
        }
        // share serialized post-setup memory space snapshots across tabs of this build
        else if (pathname.startsWith(SNAPSHOT_PATH)) {
            const key = pathname.slice(SNAPSHOT_PATH.length);
            if (request.method === "PUT") {
                this.#snapshots.set(key, new Uint8Array(await request.arrayBuffer()));

                return new Response(null, { status: 204 });
            }
            const cached = this.#snapshots.get(key);

            return cached === undefined
                ? new Response(null, { status: 404 })
                : new Response(cached, { headers: { "content-type": "application/json" } });
        }
        // frame every view
        else if (pathname === OriginPath.token) {
            return Response.json({ ...SessionToken.of(SCENARIO_SESSION, 60), mount_blocked: true });
        }
        // answer the package module a bundle leaves to its installation
        else if (pathname === build.bundle.pathname(PackageModule.file(id), "")) {
            return await serve(build.reader, PackageModule.path);
        }
        // answer a file of the page's own bundle beside its platform's
        else if (address !== undefined) {
            return await this.#chunk(address.path, build);
        }
        // answer a file of the page's bundle, a published asset at the asset path alone
        else if (
            pathname.startsWith(`${OriginPath.chunk}/`) &&
            !pathname.startsWith(`${OriginPath.chunk}/${BuildBundle.published("")}`)
        ) {
            return await this.#chunk(pathname.slice(`${OriginPath.chunk}/`.length), build);
        }
        // answer an asset the page's bundle publishes
        else if (pathname.startsWith(`${OriginPath.asset}/`)) {
            return await this.#chunk(
                BuildBundle.published(pathname.slice(`${OriginPath.asset}/`.length)),
                build,
            );
        }
        // answer the page's image by its context's digest
        else if (pathname === `${OriginPath.build}/${build.context.build}`) {
            return Response.json(build.image);
        }
        // answer a file of an image build at its digest path
        else if (this.#isImageBuild(pathname, build.image)) {
            return await this.#buildFile(pathname);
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
        // answer a catalog the build carries at its path, as the page's context lists them all
        else if (isCatalog && (await build.reader.has(path))) {
            return await serve(build.reader, path);
        }
        // answer a catalog the page's bundle publishes
        else if (isCatalog && build.bundle.stack().some((each) => each.has(path))) {
            return await this.#chunk(path, build);
        }
        // answer a page of the static site, its modules at the server's addresses, or where it moved
        else {
            return await this.#page(pathname, build);
        }
    }

    /** Report whether a path lies below a build of the page's image. */
    #isImageBuild(pathname: string, image: BuildImage): boolean {
        const [digest] = pathname.slice(`${OriginPath.build}/`.length).split("/");

        return (
            pathname.startsWith(`${OriginPath.build}/`) && Object.hasOwn(image.builds, digest ?? "")
        );
    }

    /** Answer a build's manifest or file at its digest path. */
    async #buildFile(pathname: string): Promise<Response> {
        // open the build, and read the path below it
        const [digest, ...parts] = pathname.slice(`${OriginPath.build}/`.length).split("/");
        const reader = await this.#store.contents(Digest.parse(digest));
        const path = parts.map((part) => decodeURIComponent(part)).join("/");

        // answer its manifest, else its file
        return path === MANIFEST_PATH
            ? new Response(reader.bytes, { headers: { "content-type": "application/json" } })
            : await serve(reader, path);
    }

    /** Answer a path of the static site: a page with its modules resolved, a file, or a move. */
    async #page(pathname: string, build: ScenarioBuild): Promise<Response> {
        // answer the site's not-found page for a path the site lacks
        const resolved = build.site?.resolve(pathname);
        if (resolved === undefined) {
            const missing = build.site?.missing;

            if (missing === undefined) {
                throw ViewError.of(
                    "VIEW_NOT_FOUND",
                    `path '${pathname}' of the scenario page not found: it is outside its page, builds and site`,
                );
            }

            return await this.#file(missing, build, 404);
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

    /** Answer a site's file, the site view's head injected into a page. */
    async #file(file: PackageFile, build: ScenarioBuild, status: number): Promise<Response> {
        // read a page with its head linked, else the file as it is
        const bytes = await build.reader.load(file.path);
        const body = file.path.endsWith(".html")
            ? PageHead.inject(
                  new TextDecoder().decode(bytes),
                  present(build.siteHead, "the site's head"),
              )
            : bytes;

        return new Response(body, { status, headers: { "content-type": file.mediaType } });
    }
}

/** Build the package when lazy, then each fixture app it declares, ahead of the timed steps. */
async function openFixtures(
    server: ScenarioServer,
    apps: Map<string, ScenarioServer>,
    appServers: ScenarioServer[],
    store: LocalBuildStore,
    compilers: CompilerPool,
    isEager: boolean,
    workspaces: ScenarioWorkspace,
    environment: ScenarioEnvironment,
): Promise<void> {
    // build the root package on first lazy request
    if (!isEager) {
        await server.rebuild();
    }

    // register each fixture app
    const directories = await server.fixtures();
    const opened = await Promise.all(
        directories.map((directory) =>
            ScenarioServer.open(
                directory,
                store,
                compilers,
                false,
                workspaces,
                false,
                undefined,
                environment,
            ),
        ),
    );
    for (const app of opened) {
        appServers.push(app);
        apps.set(ScenarioServer.label(app.installation), app);
    }

    // build them side by side
    await Promise.all(opened.map((app) => app.rebuild()));
}

/** Refuse a frame of an installation the scenario has no build for, posting why to its host. */
function refuse(
    request: Request,
    label: string,
    telemetry: ScenarioEnvironment["telemetry"],
): Response {
    // refuse with a missing view
    const name = InstallationOrigin.parse(label)?.name ?? label;
    const failure = ViewError.of(
        "VIEW_NOT_FOUND",
        `view of installation '${name}' not found: the scenario has no build of it`,
    );
    const refusal = CallError.response(failure, telemetry);

    // post the failure to the framing host
    const host = URL.parse(new URL(request.url).searchParams.get(HOST_PARAMETER) ?? "");
    if (host === null) {
        return refusal;
    }
    const headers = new Headers(refusal.headers);
    headers.set("content-type", "text/html; charset=utf-8");

    return new Response(FrameFailure.page(Failure.of(failure), host), {
        status: refusal.status,
        headers,
    });
}

/** Read the seconds between two clock timestamps. */
function secondsSince(started: number, ended: number): string {
    return ((ended - started) / MILLISECONDS_PER_SECOND).toFixed(1);
}

/** Link a scenario image: apps dynamically over their platform host, libraries statically. */
async function linkScenario(
    linker: BuildLinker,
    store: LocalBuildStore,
    image: BuildImage,
    imageDigest: Digest,
): Promise<BuildBundle> {
    // collect the platform builds in the closure outside the root as independent sub-images
    const candidates = Object.keys(image.builds)
        .map((each) => Digest.parse(each))
        .filter((digest) => digest !== image.root);
    const manifests = await Promise.all(candidates.map((digest) => store.get(digest)));
    const platformDigests = candidates.filter((_, index) => {
        const manifest = manifests[index];

        return (
            manifest !== undefined &&
            BuildManifest.isPackage(manifest) &&
            BuildBundle.isPlatform(manifest)
        );
    });
    if (platformDigests.length === 0) {
        return await linker.link("browser", [imageDigest], "static");
    }

    // store each platform build's reachable sub-image so root edits never invalidate the platform link
    const platformImages = await Promise.all(
        platformDigests.map((digest) => store.putImage(reachableImage(image, digest))),
    );
    const [platformBundle, rootBundle] = await Promise.all([
        linker.link("browser", platformImages, "static"),
        linker.link("browser", [imageDigest], "dynamic"),
    ]);

    return rootBundle.bind(platformBundle);
}

/** Extract the sub-image reachable from a root build within a larger image. */
function reachableImage(image: BuildImage, root: Digest): BuildImage {
    // walk the build graph from the root
    const builds: Record<Digest, Readonly<Record<string, Digest>>> = {};
    const pending: Digest[] = [root];
    for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
        if (Object.hasOwn(builds, current)) {
            continue;
        }
        const links = image.builds[current] ?? {};
        builds[current] = links;
        for (const target of Object.values(links)) {
            if (!Object.hasOwn(builds, target)) {
                pending.push(target);
            }
        }
    }

    return BuildImage.of(root, builds);
}

/** Answer a build's file with the media type the build lists for it. */
async function serve(build: BuildReader, path: string): Promise<Response> {
    // refuse a path the build does not list
    if (!(await build.has(path))) {
        throw ViewError.of("VIEW_NOT_FOUND", `file '${path}' of the build not found`);
    }
    const listed = await build.file(path);
    const headers = { "content-type": listed.mediaType };

    return new Response(await build.load(path), { headers });
}
