import { Caller } from "@destack/access";
import { CompilerPool, outputsOf, Workspace } from "@destack/build";
import { testStore } from "@destack/build/test";
import { Toolchain } from "@destack/check/toolchain";
import { Catalog } from "@destack/locale";
import { OriginPath } from "@destack/package";
import {
    BuildImage,
    type BuildReader,
    ImportMap,
    MODULE_TYPE,
    ModuleResolution,
    ViewDescription,
} from "@destack/package/manifest";
import { present, schema } from "@destack/schema";
import type { TestProject } from "@destack/test";
import { SHOW_VARIABLE } from "@destack/test/plan";
import { testHost } from "@destack/test/host";
import { chromium } from "playwright";
import { PREVIEW_ADDRESS, PREVIEW_VIEW, ViewContext } from "../declare/context.ts";

/** The space a test preview page's context names, which no page opens. */
const SPACE = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001");

/** Milliseconds per second. */
const MILLISECONDS_PER_SECOND = 1000;

/** The universe a test preview page's context names, which no page reaches. */
const UNIVERSE = "http://universe.test";

/** Build the package, serve its preview page as an origin does, and start Chromium. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
    // build the package's preview page, again before each rerun of a watching run
    const started = new AsyncDisposableStack();
    const store = started.use(await testStore());
    const compilers = started.use(
        await CompilerPool.open(store, async () => Toolchain.workspace()),
    );
    const page = await PreviewPage.open(project.config.root, store, compilers);
    project.onTestsRerun(async () => page.rebuild());

    // answer the preview page, the modules and the package's files
    const host = testHost();
    const server = host.server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) => await page.answer(request),
    });
    started.defer(async () => server.stop(true));

    // launch the Chromium every scenario of the run connects to, the installed Chrome when the run shows its pages
    const isShowing = host.process.variables[SHOW_VARIABLE] === "1";
    const browser = await chromium.launchServer(
        isShowing ? { headless: false, channel: "chrome" } : { headless: true },
    );
    started.defer(async () => browser.close());
    project.provide("host", {
        kind: "preview",
        endpoint: browser.wsEndpoint(),
        origin: server.url.origin,
    });

    return async () => started.disposeAsync();
}

/** A module the preview page loads: its bytes, its media type, and a script's static imports. */
interface PreviewModule {
    /** The bytes the page loads, a script's imports rewritten to the page's addresses. */
    readonly body: string | Awaited<ReturnType<BuildReader["load"]>>;
    /** The media type. */
    readonly type: string;
    /** The modules a script imports statically, which the page preloads, none for other files. */
    readonly imports: readonly string[];
}

/** One build of the package as its preview page serves it. */
interface PreviewBuild {
    /** The package's build. */
    readonly reader: BuildReader;
    /** The modules' addresses. */
    readonly resolution: ModuleResolution;
    /** The context the page's document carries. */
    readonly context: ViewContext;
    /** The page's entry module. */
    readonly entry: string;
    /** The page's stylesheets. */
    readonly stylesheets: readonly string[];
    /** The modules the page imports statically, which its document preloads. */
    readonly preloads: readonly string[];
}

/** A package's preview page, its builtins built once and the package on each change. */
class PreviewPage {
    /** The package's directory. */
    readonly #root: string;
    /** The store the builds live in. */
    readonly #store: Awaited<ReturnType<typeof testStore>>;
    /** The compilers the builds run on. */
    readonly #compilers: CompilerPool;
    /** The builtin members' images, which a run builds once, by package name. */
    readonly #linked: ReadonlyMap<string, BuildImage>;
    /** Each module read once, as its address names its contents, across builds. */
    readonly #modules = new Map<string, Promise<PreviewModule>>();
    /** The latest build. */
    #build: PreviewBuild | undefined;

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
    ): Promise<PreviewPage> {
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
        process.stderr.writeSync(`preview page: builtins built in ${secondsSince(started)} s\n`);

        // build the package's page
        const page = new PreviewPage(root, store, compilers, linked);
        await page.rebuild();

        return page;
    }

    /** Build the package again and serve that build's page, keeping the modules read before. */
    async rebuild(): Promise<void> {
        // build every output of the package, as `destack dev` does, and its image
        const { clock, crypto, process } = testHost();
        const started = clock.now();
        const store = this.#store;
        const workspace = await (await Workspace.open(this.#root, this.#compilers)).package();
        const reader = await workspace.build({
            outputs: outputsOf(workspace.root.packageJson),
            isUnreleased: true,
        });
        const image = await store.image(await workspace.image(await reader.digest()));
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
        const preview = present(
            reader.manifest.outputs["browser"]?.preview,
            "the package's preview page",
        );
        const context = {
            installation: PREVIEW_VIEW,
            space: SPACE,
            account: SPACE,
            address: PREVIEW_ADDRESS,
            view: PREVIEW_VIEW,
            objects: {},
            build: image.root,
            base: "",
            user: Caller.anonymous().subject,
            universe: UNIVERSE,
            catalogs: (await reader.files())
                .map((file) => file.path)
                .filter((path) => Catalog.isPath(path)),
        } satisfies ViewContext;

        // preload every module the page imports statically, as an installation's origin does
        const entry = resolution.url(image.root, preview.entrypoint);
        const resolved = clock.now();
        const preloads = await this.#preloads(entry, resolution);
        this.#build = {
            reader,
            resolution,
            context,
            entry,
            stylesheets: preview.stylesheets,
            preloads,
        };
        const phases = `build ${secondsSince(started, built)} s, resolution ${secondsSince(built, resolved)} s`;
        process.stderr.writeSync(
            `preview page: built in ${secondsSince(started)} s (${phases}, preloads ${secondsSince(resolved)} s)\n`,
        );
    }

    /** Answer a request for the page's document, a module, or a file of the package. */
    async answer(request: Request): Promise<Response> {
        const { pathname } = new URL(request.url);
        const build = present(this.#build, "the preview page's build");
        // answer the document
        if (pathname === OriginPath.preview) {
            return ViewContext.document(build.context, {
                script: build.entry,
                stylesheets: build.stylesheets.map((path) => `${build.context.base}/${path}`),
                preloads: build.preloads,
            });
        }
        // answer a module
        else if (pathname.startsWith(build.resolution.prefixes.modules)) {
            const { body, type } = await this.#module(pathname, build.resolution);

            return new Response(body, { headers: { "content-type": type } });
        }
        // answer a file of the package, else its public file, else a file of its static site
        else {
            const path = pathname.slice(1);
            const outputs = Object.values(build.reader.manifest.outputs);
            const published = outputs
                .filter((output) => output.runtime === "browser")
                .map((output) => `${ViewDescription.public(output)}${pathname}`);
            const site = ViewDescription.site(build.reader.manifest.outputs, undefined);

            // take the first candidate the build has, as the package's origin does
            const candidates = [
                path,
                ...published,
                ...(site === undefined ? [] : [`${site.pages}${pathname}`]),
            ];
            const found = await Promise.all(
                candidates.map(async (each) => ((await build.reader.has(each)) ? [each] : [])),
            );
            const [first] = found.flat();

            return await serve(build.reader, first ?? path);
        }
    }

    /** List the modules an entry imports statically, following each module's imports once. */
    async #preloads(entry: string, resolution: ModuleResolution): Promise<string[]> {
        // follow each module's static imports once from the entry
        const reached = new Set<string>([entry]);
        const pending = [entry];
        for (let pathname = pending.pop(); pathname !== undefined; pathname = pending.pop()) {
            const { imports } = await this.#module(pathname, resolution);
            const unreached = imports.filter((each) => !reached.has(each));
            for (const each of unreached) {
                reached.add(each);
            }
            pending.push(...unreached);
        }
        reached.delete(entry);

        return [...reached];
    }

    /** Read a module once, a script's imports rewritten to the page's addresses. */
    async #module(pathname: string, resolution: ModuleResolution): Promise<PreviewModule> {
        const read = this.#modules.get(pathname) ?? this.#read(pathname, resolution);
        this.#modules.set(pathname, read);

        return await read;
    }

    /** Read a module's file, rewriting a script's imports and listing its static ones. */
    async #read(pathname: string, resolution: ModuleResolution): Promise<PreviewModule> {
        // read the file from its build
        const located = present(resolution.locate(pathname), `module '${pathname}'`);
        const build = await this.#store.contents(located.build);
        const file = await build.file(located.path);
        const body = await build.load(located.path);
        const type = file.mediaType;

        // rewrite a script's imports, and list those of the page's modules it imports statically
        if (type === MODULE_TYPE) {
            const rewritten = await resolution.rewrite(new TextDecoder().decode(body), pathname);
            const imported = await ImportMap.imports(
                { imports: {}, scopes: {} },
                rewritten,
                pathname,
            );
            const imports = imported.statics.filter(
                (each) => resolution.locate(each) !== undefined,
            );

            return { body: rewritten, type, imports };
        }

        return { body, type, imports: [] };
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
