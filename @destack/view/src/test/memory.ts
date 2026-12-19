import { InstallationOrigin, SpaceAddress } from "@destack/account/address";
import { Caller } from "@destack/access";
import { CompilerPool, BuildLinker, outputsOf, Workspace } from "@destack/build";
import { BuildBundle } from "@destack/build/bundle";
import { testStore } from "@destack/build/test";
import { Toolchain } from "@destack/package/toolchain";
import { TelemetryScope } from "@destack/telemetry";
import { Catalog, SOURCE_LOCALE } from "@destack/locale";
import { dirname, join } from "node:path";
import { OriginPath, PackageModule, PackageName } from "@destack/package";
import { Resolver } from "@destack/package/resolver";
import { MediaType, type PackageFile } from "@destack/package/file";
import {
    BuildImage,
    BuildManifest,
    type BuildReader,
    ImportMap,
    MANIFEST_PATH,
    ViewDescription,
} from "@destack/package/manifest";
import { FileSystemError } from "@destack/environment";
import { Digest, present, schema } from "@destack/schema";
import type { TestProject } from "@destack/test";
import { FILES_VARIABLE, OPEN_SOCKET, OPEN_VARIABLE } from "@destack/test";
import { Watchdog } from "@destack/test/config";
import { testHost } from "@destack/test/host";
import { chromium } from "playwright";
import {
    HOST_PARAMETER,
    SCENARIO_ADDRESS,
    SCENARIO_VIEW,
    ViewContext,
} from "../declare/context.ts";
import { FrameFailure, PageHead } from "../declare/render.ts";
import { ViewState } from "../declare/state.ts";
import { AssetIndex, StaticHost } from "../static/host.ts";
import { VIEW_PARAMETER } from "../scenario/page/page.ts";
import { ViewError } from "../error/error.ts";
import { CallError } from "@destack/object";
import { Failure } from "@destack/error";

/** The session a scenario page answers token exchanges with. */
const SCENARIO_SESSION = "scenario";

/** The caching of a module with its build in its address: a year, never revalidated. */
const IMMUTABLE = "public, max-age=31536000, immutable";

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

/** Build the package, serve its scenario page as an origin does, and start Chromium. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
    // build the package's scenario page, again before each rerun of a watching run
    const started = new AsyncDisposableStack();
    const store = started.use(await testStore());
    const compilers = started.use(
        await CompilerPool.open(store, async () => Toolchain.workspace(), {
            onProgress: (phase) => Watchdog.note(project, `compile:${phase}`),
        }),
    );
    // serve the linked bundle for every run so open scenarios match releases and avoid per-file request bursts
    const host = testHost();
    const isOpen = host.process.variables[OPEN_VARIABLE] === "1";
    const filters = host.process.variables[FILES_VARIABLE];
    const scenarios = filters === undefined || filters === "" ? undefined : filters.split(",");
    const workspaces = new ScenarioWorkspace(compilers, (phase) => Watchdog.note(project, phase));
    const server = await ScenarioServer.open(
        project.config.root,
        store,
        compilers,
        isOpen,
        workspaces,
        isOpen,
        scenarios,
    );

    // start fixture apps once the package builds, lazily on first request unless open interactively
    const apps = new Map<string, ScenarioServer>();
    const appServers: ScenarioServer[] = [];
    let prepared: Promise<void> | undefined;
    const prepare = async (): Promise<void> => {
        prepared ??= openFixtures(
            server,
            apps,
            appServers,
            store,
            compilers,
            isOpen,
            workspaces,
        ).catch((error: unknown) => {
            prepared = undefined;
            throw error;
        });

        return await prepared;
    };
    if (isOpen) {
        await prepare();
    }
    project.onTestsRerun(async () => {
        // drop cached workspaces so reruns pick up edits, then rebuild built servers in parallel
        if (prepared !== undefined) {
            workspaces.reset();
            await Promise.all([
                server.rebuild(),
                ...appServers.filter((app) => app.isBuilt).map((app) => app.rebuild()),
            ]);
        }
    });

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
        const isBuilt = app !== undefined || label === ScenarioServer.label(server.installation);
        if (!isBuilt && ViewState.navigation(request) === "frame") {
            return refuse(request, label, host.telemetry);
        }

        // build a fixture app lazily on its first request
        if (app !== undefined) {
            await app.ensure();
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
    started.defer(async () => listener.stop(true));
    const origin = `http://${ScenarioServer.label(server.installation)}.localhost:${listener.url.port}`;

    // launch the headless Chromium every scenario of the run connects to
    const browser = await chromium.launchServer({ headless: true });
    started.defer(async () => browser.close());
    project.provide("host", {
        kind: "memory",
        endpoint: browser.wsEndpoint(),
        origin,
    });

    // tell an open run where the scenarios and the static site answer, live across its reruns
    if (isOpen) {
        const socket = await openSession(project, started);
        const served = [...apps].map(
            ([label]) =>
                `app: http://${label}.localhost:${listener.url.port}${OriginPath.scenario}\n`,
        );
        host.process.stderr.writeSync(
            `scenarios: ${origin}${OriginPath.scenario}?name=<scenario>\nsite: ${origin}/\nsocket: ${socket}\n${served.join("")}`,
        );
    }

    return async () => started.disposeAsync();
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
}

/** Shared resolver, opened workspaces, and progress hook across scenario servers of one run. */
class ScenarioWorkspace {
    /** The compilers workspaces build on. */
    readonly #compilers: CompilerPool;
    /** The progress callback, absent outside a watchdog-tracked run. */
    readonly #onProgress: ((phase: string) => void) | undefined;
    /** The cached host resolver. */
    #resolver: Promise<Resolver> | undefined;
    /** Opened workspaces for the current build wave, reused across sibling fixture apps. */
    readonly #opened: Workspace[] = [];

    /** Share workspaces across scenario servers of one run. */
    constructor(compilers: CompilerPool, onProgress?: (phase: string) => void) {
        this.#compilers = compilers;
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

        // open a fresh workspace with the shared host resolver
        this.#resolver ??= Resolver.host(testHost().files, import.meta.destack.package.version);
        const opened = await Workspace.open(root, this.#compilers, {
            resolver: await this.#resolver,
        });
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
    readonly #store: Awaited<ReturnType<typeof testStore>>;
    /** Shared workspaces and progress hook for the run. */
    readonly #workspaces: ScenarioWorkspace;
    /** Whether to keep the compiler's warm Vite bundle across rebuilds. */
    readonly #isWarm: boolean;
    /** Relative scenario files to include in the scenario page, all scenarios when absent. */
    readonly #scenarios: readonly string[] | undefined;
    /** The latest build, or why it failed. */
    #build: ScenarioBuild | Error | undefined;
    /** An in-flight initial build, coalesced across concurrent requests. */
    #building: Promise<void> | undefined;

    /** Serve a package over its builds' store and workspaces. */
    private constructor(
        root: string,
        installation: string,
        store: Awaited<ReturnType<typeof testStore>>,
        workspaces: ScenarioWorkspace,
        isWarm: boolean,
        scenarios: readonly string[] | undefined,
    ) {
        // keep its name in a space, its directory, and its builds' store and workspaces
        this.installation = installation;
        this.#root = root;
        this.#store = store;
        this.#workspaces = workspaces;
        this.#isWarm = isWarm;
        this.#scenarios = scenarios;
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
        const { files } = testHost();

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

    /** Send a frame of a view's path to the view's first scenario. */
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

        // show the view's first scenario at its path
        const location = new URL(OriginPath.scenario, url);
        location.search = url.search;
        location.searchParams.set(
            VIEW_PARAMETER,
            present(
                view ?? ViewDescription.main(views),
                `a view of '${name}' at '${url.pathname}'`,
            ),
        );
        location.searchParams.set("properties", JSON.stringify({ path }));

        return Response.redirect(location.href, 303);
    }

    /** Build and link a package's scenario page into the shared test store once. */
    static async warm(root: string): Promise<void> {
        // open the shared store and build the scenario page eagerly, failing loudly on errors
        await using opened = new AsyncDisposableStack();
        const store = opened.use(await testStore());
        const compilers = opened.use(
            await CompilerPool.open(store, async () => Toolchain.workspace()),
        );
        const server = await ScenarioServer.open(root, store, compilers, true);
        if (server.#build instanceof Error) {
            throw server.#build;
        }
    }

    /** Open a package's scenario server, building eagerly when requested. */
    static async open(
        root: string,
        store: Awaited<ReturnType<typeof testStore>>,
        compilers: CompilerPool,
        isEager = false,
        workspaces: ScenarioWorkspace = new ScenarioWorkspace(compilers),
        isWarm = false,
        scenarios?: readonly string[],
    ): Promise<ScenarioServer> {
        // call it by its package's local name
        const { files } = testHost();
        const manifest = PackageManifest.parse(
            JSON.parse(await files.readTextFile(join(root, "package.json"))),
        );
        const installation = PackageName.split(manifest.name).local;
        const page = new ScenarioServer(root, installation, store, workspaces, isWarm, scenarios);
        if (isEager) {
            await page.rebuild();
        }

        return page;
    }

    /** Build once on demand, coalescing concurrent callers. */
    async ensure(): Promise<void> {
        if (this.#build !== undefined) {
            return;
        }
        this.#building ??= this.rebuild().finally(() => {
            this.#building = undefined;
        });

        await this.#building;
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
            // build the browser output the scenario page serves, and its image
            const { clock, process } = testHost();
            const started = clock.now();
            const store = this.#store;
            const note = (phase: string) => this.#workspaces.note(`${this.installation}:${phase}`);
            note("workspace");
            const opened = await this.#workspaces.open(this.#root);
            const workspace = await opened.package(this.#root, "development");
            const available = outputsOf(workspace.root.packageJson);
            const isLibrary = workspace.root.packageJson.definition.role !== "app";
            const outputs =
                available["browser"] === undefined
                    ? available
                    : {
                          browser: isLibrary
                              ? { ...available["browser"], entries: {} }
                              : available["browser"],
                      };
            note("build");
            const reader = await workspace.build({
                outputs,
                ...(this.#isWarm ? { isWarm: true } : {}),
                ...(isLibrary && this.#scenarios !== undefined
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

            // resolve the package's imported builds
            note("resolution");
            const base = `${OriginPath.build}/`;
            const map = await BuildImage.imports(image, "browser", base, (digest) =>
                store.contents(digest),
            );

            // describe the page's context
            const page = present(
                reader.manifest.outputs["browser"]?.scenario,
                "the package's scenario page",
            );
            const context = {
                installation: { id: INSTALLATION, name: "home" },
                space: SPACE,
                account: ACCOUNT,
                address: SCENARIO_ADDRESS,
                view: SCENARIO_VIEW,
                build: imageDigest,
                base: "",
                root: `/${SCENARIO_VIEW}`,
                user: Caller.anonymous().subject,
                locale: SOURCE_LOCALE,
                timeZone: "UTC",
                universe: UNIVERSE,
                catalogs: (await reader.files())
                    .map((file) => file.path)
                    .filter((path) => Catalog.isPath(path)),
            } satisfies ViewContext;

            // link the page's bundle, preloads and stylesheets
            note("bundle");
            const resolved = clock.now();
            const linker = new BuildLinker(store, "development");
            const bundle = await linkScenario(linker, store, image, imageDigest);
            const head = await this.#head(imageDigest, page, bundle);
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
            const builds = new Set([image.root, ...ImportMap.builds(map, base)]);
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
                assets,
                site,
            };
            const phases = [
                `build ${secondsSince(started, built)} s`,
                `resolution ${secondsSince(built, resolved)} s`,
                `bundle ${secondsSince(resolved, linked)} s (${head.preloads.length} preloads)`,
                `assets ${secondsSince(linked, indexed)} s`,
                `site ${secondsSince(indexed)} s`,
            ];
            process.stderr.writeSync(
                `scenario page: built in ${secondsSince(started)} s (${phases.join(", ")})\n`,
            );
            span.setAttributes({
                "destack.test.page.compile": secondsSince(started, built),
                "destack.test.page.resolution": secondsSince(built, resolved),
                "destack.test.page.code": "bundle",
                "destack.test.page.code.duration": secondsSince(resolved, linked),
                "destack.test.page.preloads": head.preloads.length,
                "destack.test.page.assets": secondsSince(linked, indexed),
                "destack.test.page.site": secondsSince(indexed),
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

        return bundle.head(key, "");
    }

    /** Answer a file of the page's bundle, unchanging under its digest. */
    async #chunk(path: string, bundle: BuildBundle): Promise<Response> {
        // refuse a path outside the bundle and its bound platform host
        const file = bundle.file(path) ?? bundle.host?.file(path);
        if (file === undefined) {
            throw ViewError.of("VIEW_NOT_FOUND", `chunk '${path}' of the scenario page not found`);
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
        const isCatalog = Catalog.at(path) !== undefined;

        // answer the document
        if (pathname === OriginPath.scenario) {
            return PageHead.document(build.context, build.head, null);
        }
        // frame every view
        else if (pathname === OriginPath.token) {
            return Response.json({ access_token: SCENARIO_SESSION, mount_blocked: true });
        }
        // answer the package module a bundle leaves to its installation
        else if (
            pathname ===
            `${OriginPath.chunk}/${PackageModule.file(BuildManifest.package(build.reader.manifest).id)}`
        ) {
            return await serve(build.reader, PackageModule.path);
        }
        // answer a file of the page's bundle, a published asset at the asset path alone
        else if (
            pathname.startsWith(`${OriginPath.chunk}/`) &&
            !pathname.startsWith(`${OriginPath.chunk}/${BuildBundle.published("")}`)
        ) {
            return await this.#chunk(pathname.slice(`${OriginPath.chunk}/`.length), build.bundle);
        }
        // answer an asset the page's bundle publishes
        else if (pathname.startsWith(`${OriginPath.asset}/`)) {
            return await this.#chunk(
                BuildBundle.published(pathname.slice(`${OriginPath.asset}/`.length)),
                build.bundle,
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

/** Build the package when lazy and register a scenario server for each fixture app it declares. */
async function openFixtures(
    server: ScenarioServer,
    apps: Map<string, ScenarioServer>,
    appServers: ScenarioServer[],
    store: Awaited<ReturnType<typeof testStore>>,
    compilers: CompilerPool,
    isOpen: boolean,
    workspaces: ScenarioWorkspace,
): Promise<void> {
    // build the root package on first lazy request
    if (!isOpen) {
        await server.rebuild();
    }

    // register each fixture app lazily so filtered runs never build unused fixtures
    const directories = await server.fixtures();
    const opened = await Promise.all(
        directories.map((directory) =>
            ScenarioServer.open(directory, store, compilers, false, workspaces),
        ),
    );
    for (const app of opened) {
        appServers.push(app);
        apps.set(ScenarioServer.label(app.installation), app);
    }

    // build fixture apps in parallel only when open interactively
    if (isOpen && opened.length > 0) {
        await Promise.all(opened.map((app) => app.ensure()));
    }
}

/** Refuse a frame of an installation the scenario has no build for, posting why to its host. */
function refuse(
    request: Request,
    label: string,
    telemetry: ReturnType<typeof testHost>["telemetry"],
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

/** Read the seconds from a moment of the test host's clock to another, now by default. */
function secondsSince(started: number, ended: number = testHost().clock.now()): string {
    return ((ended - started) / MILLISECONDS_PER_SECOND).toFixed(1);
}

/** Link a scenario image: apps dynamically over their platform host, libraries statically. */
async function linkScenario(
    linker: BuildLinker,
    store: Awaited<ReturnType<typeof testStore>>,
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

/** Request payload accepted by a live `--open` test session over its Unix socket. */
const OpenRunRequest = schema.object({
    files: schema.array(schema.string()).exactOptional(),
    grep: schema.string().exactOptional(),
    observe: schema.array(schema.string()).exactOptional(),
});

/** Expose a live `--open` test session on a Unix socket so CLI runs replay warm in seconds. */
async function openSession(project: TestProject, started: AsyncDisposableStack): Promise<string> {
    // lock the session exclusively so a stale `--open` process reports its PID instead of colliding
    const host = testHost();
    const socket = join(project.config.root, OPEN_SOCKET);
    await host.files.mkdir(dirname(socket), { recursive: true });
    const lockPath = join(dirname(socket), "open.lock");
    const lock = await host.files.tryLock(lockPath, "exclusive");
    if (lock === undefined) {
        const holder = (
            (await host.files.readTextFile(lockPath).catch(FileSystemError.absent)) ?? ""
        ).trim();
        const detail = holder === "" ? "already running" : `held by pid ${holder}`;
        throw new Error(`cannot start open test session for '${project.config.root}': ${detail}`);
    }
    started.defer(() => lock.close());
    await host.files.writeTextFile(lockPath, `${String(host.process.id)}\n`);
    await host.files.remove(socket, { force: true });

    // serialize warm reruns through one promise queue
    let queue: Promise<unknown> = Promise.resolve();
    const run = async (request: Request): Promise<Response> => {
        // reject anything other than a POST /run request
        const url = new URL(request.url);
        if (request.method !== "POST" || url.pathname !== "/run") {
            return new Response("not found", { status: 404 });
        }
        const body = OpenRunRequest.parse(await request.json());
        const startedAt = host.clock.now();

        // apply dynamic observe and grep overrides, then rerun only matching specs for this project
        project.provide("observe", body.observe ?? []);
        if (body.grep !== undefined) {
            project.vitest.setGlobalTestNamePattern(body.grep);
        } else {
            project.vitest.resetGlobalTestNamePattern();
        }
        const allSpecs = await project.vitest.globTestSpecifications(body.files ?? []);
        const specs = allSpecs.filter((spec) => spec.project.name === project.config.name);
        if (specs.length === 0) {
            return Response.json({
                ok: true,
                passed: 0,
                failed: 0,
                skipped: 0,
                durationMs: host.clock.now() - startedAt,
            });
        }
        const result = await project.vitest.rerunTestSpecifications(specs);
        let passed = 0;
        let failed = 0;
        let skipped = 0;
        for (const module of result.testModules) {
            for (const testCase of module.children.allTests()) {
                const state = testCase.result().state;
                if (state === "passed") {
                    passed += 1;
                } else if (state === "failed") {
                    failed += 1;
                } else {
                    skipped += 1;
                }
            }
        }

        return Response.json({
            ok: failed === 0 && result.unhandledErrors.length === 0,
            passed,
            failed,
            skipped,
            durationMs: host.clock.now() - startedAt,
        });
    };

    // listen on the Unix socket and remove it when the session exits
    const serverHttp = host.server.http({
        unix: socket,
        idleTimeout: MAX_IDLE_SECONDS,
        fetch: (request) => {
            const next = queue.then(() => run(request));
            queue = next.catch(() => undefined);

            return next;
        },
    });
    started.defer(async () => {
        await serverHttp.stop(true);
        await host.files.remove(socket, { force: true });
    });

    return socket;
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
