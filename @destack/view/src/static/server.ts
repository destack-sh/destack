import { IconSheetName } from "@destack/icon";
import { abortable, type Clock, type Environment } from "@destack/environment";
import { Failure } from "@destack/error";
import { BrowserEnvironment } from "@destack/environment/browser";
import { DeviceRole } from "../browser/request.ts";
import type { ObjectConnection } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import type {
    EphemeralHost,
    ServerContext,
    Workload,
    WorkloadContext,
} from "@destack/object/workload";
import { present } from "@destack/schema";
import { Catalog, Locale, Localization, SOURCE_LOCALE, SOURCE_LOCALIZATION } from "@destack/locale";
import { BuildManifest, type BuildReader } from "@destack/package/manifest";
import { TelemetryScope } from "@destack/telemetry";
import type { PageDeclarations } from "../page/view.ts";
import type { StaticSite, View } from "../declare/view.ts";
import { CONTEXT_ELEMENT } from "../declare/context.ts";
import { HEAD_PLACEHOLDER, PageHead, RENDER_DEADLINE, RenderRequest } from "../declare/render.ts";
import { type RouteTable, Site } from "../declare/site.ts";
import { ViewError } from "../error/error.ts";
import { ViewHost, ViewMount } from "../page/context.ts";
import { ActionHost } from "../page/action.ts";
import { createRequestEvent, createSSRResponse, renderToStream } from "@solidjs/web";
import { ViewPage } from "./page.ts";
import { IconSpriteStream } from "../page/sprite.ts";

/** The abort reason that ends a render quietly at its deadline. */
const EXPIRED = { quiet: true };

/** The origin a render addresses its packages at, which no call reaches (RFC 6761 .invalid). */
const UNRENDERED_ORIGIN = "https://render.invalid";

/** The doctype that keeps a page in standards mode, as the HTML standard requires. */
const DOCTYPE = "<!doctype html>";

/** A view on a server: its page's endpoints and HTML, and its renders as a visitor. */
export class ViewServer {
    /** The page the server renders. */
    readonly page: ViewPage;
    /** The server's environment, which each render gives its request's URL. */
    readonly environment: Environment;
    /** The catalogs of the deployment's builds, which renders take their language's from. */
    readonly catalogs: readonly Catalog[];
    /** The view's pages module once loaded. */
    #pages: Promise<StaticSite> | undefined;

    /** Answer a view's page on a server in its environment, translated by the catalogs. */
    constructor(page: ViewPage, environment: Environment, catalogs: readonly Catalog[]) {
        this.page = page;
        this.environment = environment;
        this.catalogs = catalogs;
    }

    /** Open a view's page to answer on a server, translated by the catalogs. */
    static async open(
        view: View,
        declared: PageDeclarations,
        environment: Environment,
        catalogs: readonly Catalog[],
    ): Promise<ViewServer> {
        return new ViewServer(await ViewPage.open(view, declared), environment, catalogs);
    }

    /** Read the catalogs of a deployment's build and of each dependency build's own package. */
    static async read(server: ServerContext): Promise<Catalog[]> {
        // read the build's catalogs whole, as they include its unpublished dependencies'
        const own = await Catalog.read(server.build);

        // read each dependency build's catalogs of its own package
        const dependencies = await server.dependencies();
        const others = await Promise.all(
            dependencies.map(async (reader) => await ViewServer.#own(reader)),
        );

        return [...own, ...others.flat()];
    }

    /** Read a build's catalogs of its own package, leaving those of its dependencies. */
    static async #own(reader: BuildReader): Promise<Catalog[]> {
        // leave an npm unit's build, which has no catalogs
        if (!BuildManifest.isPackage(reader.manifest)) {
            return [];
        }
        const packageId = reader.manifest.package.id;

        return (await Catalog.read(reader)).filter((catalog) => catalog.package === packageId);
    }

    /** Start a package's view workload: render each view its host asks for as the visitor. */
    static start(views: readonly View[], declared: PageDeclarations): Workload["start"] {
        return (context) => {
            // read the catalogs once, as the workload runs one build
            const catalogs = ViewServer.read(
                present(context.server, "the server context of the installation with views"),
            );

            // open each view's server once, as a page never changes while the workload runs
            const servers = new Map<string, Promise<ViewServer>>();
            const server = (name: string) => {
                // find the view, refusing one the package lacks
                const view = views.find((each) => each.name === name);
                if (view === undefined) {
                    throw ViewError.of("VIEW_NOT_FOUND", `view '${name}' not found`);
                }

                // open its server on first use
                const opening =
                    servers.get(name) ??
                    catalogs.then(
                        async (read) =>
                            await ViewServer.open(view, declared, context.environment, read),
                    );
                servers.set(name, opening);

                return opening;
            };

            // render a client view's page as its visitor, else answer a static view's path as its site
            return {
                packages: [],
                view: {
                    fetch: async (request) => {
                        const asked = RenderRequest.parse(await request.json());
                        const opened = await server(asked.view);

                        return asked.mode === "client"
                            ? await opened.render(asked, context)
                            : await opened.serve(new Request(asked.url), asked.head);
                    },
                },
            };
        };
    }

    /** List the view's paths, not-found path and endpoint paths from its pages module. */
    async routes(): Promise<RouteTable> {
        const { paths, notFound, endpoints = {} } = await this.#loadPages();

        return {
            paths: [...paths],
            ...(notFound === undefined ? {} : { notFound }),
            endpoints: Object.keys(endpoints),
        };
    }

    /** Answer a request: an endpoint's file, else the page's HTML with its head or placeholder. */
    async respond(
        request: Request,
        head: PageHead | null,
        mount: ((lifetime: AbortSignal, opened: AsyncDisposableStack) => ViewMount) | null,
    ): Promise<Response> {
        // answer a static view's endpoint at its path
        const { page } = this;
        const { view } = page;
        const { render } = view;
        const rendered = BrowserEnvironment.server(this.environment, request.url);
        const { endpoints = {} } = render.mode === "static" ? await this.#loadPages() : {};
        const endpoint = endpoints[new URL(request.url).pathname];
        if (endpoint !== undefined && render.mode === "static") {
            return await endpoint({ request, origin: render.origin, environment: rendered });
        }

        // link the context and the head, or leave the placeholder for a prerendered page's host
        const context =
            head?.context === undefined
                ? []
                : [
                      `<script type="application/json" id="${CONTEXT_ELEMENT}">${JSON.stringify(head.context).replaceAll("<", "\\u003c")}</script>`,
                      ViewServer.#speculation(new URL(request.url)),
                  ];
        const links =
            head === null ? HEAD_PLACEHOLDER : [...context, PageHead.links(head)].join("");

        // time the render until its page ends, by whether it rendered or passed its deadline
        const instruments = TelemetryScope.of(
            import.meta.destack.package,
            this.environment.telemetry,
        );
        const ended = Promise.withResolvers<"rendered" | "expired">();
        instruments
            .span("destack.view.serve", { "destack.view.name": view.name }, async (span) => {
                span.setAttributes({ "destack.view.outcome": await ended.promise });
            })
            .catch(reportError);

        // start the render's lifetime, closing what the mount opened once the render ends
        const lifetime = this.#lifetime();
        const opened = new AsyncDisposableStack();
        try {
            return await this.#stream(
                request,
                links,
                this.#localize(head),
                lifetime,
                opened,
                mount,
                instruments,
                ended,
            );
        } catch (error) {
            lifetime.end(error);
            await opened.disposeAsync();
            throw error;
        }
    }

    /** Stream a page under its mount until the render ends, then close what it opened. */
    async #stream(
        request: Request,
        links: string,
        localization: Localization,
        lifetime: RenderLifetime,
        opened: AsyncDisposableStack,
        mount: ((lifetime: AbortSignal, opened: AsyncDisposableStack) => ViewMount) | null,
        instruments: TelemetryScope,
        ended: PromiseWithResolvers<"rendered" | "expired">,
    ): Promise<Response> {
        // mount the render's scopes for its lifetime
        const { page } = this;
        const { view } = page;
        const { signal } = lifetime;
        const rendered = BrowserEnvironment.server(this.environment, request.url);
        const mounted = mount === null ? null : mount(signal, opened);

        // run the render's actions for the mount's person in its space, its icons' sheets loaded
        const sprite = new IconSpriteStream();
        const root = page.root(rendered, sprite, localization);
        await Promise.all(IconSheetName.options.map(async (sheet) => await page.icons.load(sheet)));
        if (mounted !== null) {
            root.actions.attach(
                {
                    clients: mounted.clients(),
                    open: ActionHost.closed,
                    scope: mounted.context.space,
                    installation: mounted.context.installation,
                    person: mounted.context.user,
                },
                signal,
            );
        }

        // stream the page under the request, refusing a document without a head
        const { provideRequestEvent } = await import("@solidjs/web/storage");
        const event = createRequestEvent(request);
        let failure: { readonly error: unknown } | undefined;
        const deadline = new AbortController();
        const stream = provideRequestEvent(event, () =>
            renderToStream(() => page.render(mounted, root), {
                // end the page at the render's deadline
                signal: deadline.signal,
                // report each render error and send the page a declared one
                onError: (error: unknown, site) => {
                    // stop quietly where the page's reader cancelled the render
                    if (lifetime.state === "cancelled" && error === signal.reason) {
                        return undefined;
                    }

                    // describe a value that does not serialize, and keep the first error
                    const met = site.handling === "serialize" ? this.#describe(error) : error;
                    failure ??= { error: met };

                    // record a refusal for the caller at info
                    if (Failure.isRefusal(met) && Failure.isExposed(met)) {
                        instruments.captureException(met, { level: "info" });
                    }
                    // report every other failure
                    else {
                        globalThis.reportError(met);
                    }

                    // send a declared failure to the page and mask the rest
                    return Failure.isDeclared(met) ? met : undefined;
                },
                onHead: () => {
                    throw ViewError.of(
                        "PAGE_HEAD_REQUIRED",
                        `head of view '${view.name}' is required`,
                    );
                },
            }),
        );

        // hold the chunks until the shell flushes, splicing the links into the chunk closing the head
        const held: string[] = [];
        let writable: { write: (chunk: string) => void; end: () => void } | undefined;
        let isLinked = false;
        let isEnded = false;
        const flushed = Promise.withResolvers<void>();

        // report a render that passes its deadline, as the render's failure
        let outcome: "rendered" | "expired" = "rendered";
        const expire = () => {
            if (lifetime.state === "expired") {
                outcome = "expired";
                failure ??= { error: signal.reason };
                globalThis.reportError(signal.reason);
                deadline.abort(EXPIRED);
            }
        };
        signal.addEventListener("abort", expire, { once: true });

        // stream the chunks into the response
        stream.pipe({
            write: (chunk: string) => {
                // link the head once, into the chunk closing it
                const isClosing = !isLinked && chunk.includes("</head>");
                isLinked ||= isClosing;
                const headed = isClosing ? chunk.replace("</head>", `${links}</head>`) : chunk;

                // write the symbols of the icons drawn so far into the body, before its end
                const symbols = isLinked ? sprite.take() : "";
                const spliced = headed.includes("</body>")
                    ? headed.replace("</body>", `${symbols}</body>`)
                    : `${headed}${symbols}`;

                // hold it while no response reads, else write it
                if (writable === undefined) {
                    held.push(spliced);
                } else {
                    writable.write(spliced);
                }
                flushed.resolve();
            },
            end: () => {
                // end the lifetime, close the response, then end the render's span
                signal.removeEventListener("abort", expire);
                lifetime.end(ViewServer.#ended(view));
                isEnded = true;
                writable?.end();
                flushed.resolve();
                ended.resolve(outcome);

                // close what the render opened once nothing of it runs
                opened.disposeAsync().catch(reportError);
            },
        });
        await flushed.promise;

        // fail a page whose render ended before its shell, as no status can follow a body
        if (held.length === 0 && failure !== undefined) {
            throw failure.error;
        }

        // pass the chunks on as they flush
        const linked = {
            pipe: (target: { write: (chunk: string) => void; end: () => void }) => {
                // write the doctype, the held chunks, then every later one
                target.write(DOCTYPE);
                for (const chunk of held.splice(0)) {
                    target.write(chunk);
                }
                writable = target;
                if (isEnded) {
                    target.end();
                }
            },
        };

        // answer a redirect the page set before its shell as it is
        const response = await createSSRResponse(linked, event);
        if (response.body === null) {
            return response;
        }

        // end the render's lifetime once the page's reader cancels
        const reader = response.body.getReader();
        const body = new ReadableStream<Uint8Array>({
            pull: async (controller) => {
                const read = await reader.read();
                if (read.done) {
                    controller.close();
                } else {
                    controller.enqueue(read.value);
                }
            },
            cancel: async (reason) => {
                lifetime.cancel(reason);
                await reader.cancel(reason);
            },
        });

        return new Response(body, response);
    }

    /** Answer a static view's path as its site does: a route's render, a move, or not found. */
    async serve(request: Request, head: PageHead): Promise<Response> {
        // plan the site's routes on its origin, by the file each publishes
        const { view } = this.page;
        const { render } = view;
        if (render.mode !== "static") {
            throw ViewError.of("VIEW_INVALID", `view '${view.name}' is invalid: has no site`);
        }
        const routes = Site.routes(render.origin, await this.routes());
        const files = new Map(routes.map((route) => [`/${route.path}`, route]));

        // answer the path over the routes' files, as the site's host answers the prerendered ones
        const url = new URL(request.url);
        const answer = new Site((path) => files.get(path)).resolve(url.pathname);
        const missing = routes.find((route) => route.kind === "missing");

        // send a moved path to where it moved
        if (answer?.kind === "redirect") {
            const location = `${answer.path}${url.search}`;

            return new Response(null, { status: 307, headers: { location } });
        }
        // render the route publishing the file
        else if (answer?.kind === "file") {
            return await this.respond(new Request(answer.file.url), head, null);
        }
        // render the not-found page
        else if (missing !== undefined) {
            return await this.respond(new Request(missing.url), head, null);
        }
        // answer not found
        else {
            return new Response(null, { status: 404 });
        }
    }

    /** Render a client view as a visitor, its scopes on replicas closed once the page streamed. */
    async render(
        asked: ClientRequest,
        context: Pick<WorkloadContext, "server" | "ephemeral">,
    ): Promise<Response> {
        // render under a mount whose scopes follow the visitor's replicas, reaching the stores as the visitor
        const server = present(context.server, "the server context of the installation with views");
        const ephemeral = present(context.ephemeral, "the memory databases of the view workload");

        return await this.respond(
            new Request(asked.url),
            { ...asked.head, context: asked.context },
            (lifetime, opened) => {
                const remote = server.connectAs(asked.visitor);
                opened.defer(() => remote.close("the render finished"));

                return this.#mount(asked, { remote, ephemeral }, opened, lifetime);
            },
        );
    }

    /** Describe a value's failure to serialize for the page by the value's type. */
    #describe(error: unknown): unknown {
        // leave a failure that carries no value as it is
        if (!(error instanceof Error && "value" in error)) {
            return error;
        }

        // read the type as the value's class, else as its primitive type
        const { value } = error;
        const isObject = typeof value === "object" && value !== null;
        const type = isObject ? value.constructor.name : typeof value;
        const { name } = this.page.view;

        return new TypeError(
            `render of view '${name}' is invalid: a value of type ${type} does not serialize for its page`,
            { cause: error },
        );
    }

    /** Localize a page in its context's language, a page without a context in the source. */
    #localize(head: PageHead | null): Localization {
        // take the context's language's catalogs along its fallback chain
        const context = head?.context;
        if (context === undefined) {
            return SOURCE_LOCALIZATION;
        }
        const chain = Locale.fallback(context.locale, SOURCE_LOCALE);
        const catalogs = this.catalogs.filter((catalog) => chain.includes(catalog.locale));

        return Localization.of(context.locale, catalogs, { timeZone: context.timeZone });
    }

    /** Load the view's pages module once. */
    #loadPages(): Promise<StaticSite> {
        this.#pages ??= loadPages(this.page.view);

        return this.#pages;
    }

    /** Build a render's mount: the visitor's scopes on replicas, and nothing else reachable. */
    #mount(
        asked: ClientRequest,
        reached: { readonly remote: ObjectConnection; readonly ephemeral: EphemeralHost },
        stack: AsyncDisposableStack,
        signal: AbortSignal,
    ): ViewMount {
        // refuse what a render must not do: call packages, the page's origin, or other stores
        const { view } = this.page;
        const refuse = (what: string) => () => {
            throw ViewError.of(
                "RENDER_INVALID",
                `view '${view.name}' is invalid: calls its mount's '${what}' while it renders`,
            );
        };

        // open each scope's replica once for the whole render, as every node of the scope shares it
        const replicas = new Map<string, Promise<DeviceReplica>>();
        const open = (scope: string) => {
            const opening =
                replicas.get(scope) ?? this.#replica(scope, asked, reached, stack, signal);
            replicas.set(scope, opening);

            return opening;
        };

        // address each declared package at no origin, refusing its calls
        const packages = new Map(
            view.packages.map((handle) => [
                handle.id,
                { url: UNRENDERED_ORIGIN, fetch: refuse(`package ${handle.name}`) },
            ]),
        );

        return ViewMount.detached({
            context: asked.context,
            clients: () => new Map(),
            signal,
            open,
            packages,
            host: ViewHost.read(new URL(asked.url)),
        });
    }

    /** Start a render's lifetime, which aborts once RENDER_DEADLINE passes. */
    #lifetime(): RenderLifetime {
        const { name } = this.page.view;
        const expired = ViewError.of(
            "RENDER_UNAVAILABLE",
            `render of view '${name}' is unavailable: has not ended within ${RENDER_DEADLINE} ms`,
        );

        return new RenderLifetime(this.environment.clock, expired);
    }

    /** The reason a render's lifetime ends once its page streamed. */
    static #ended(view: View): DOMException {
        return new DOMException(`render of view '${view.name}' ended`, "AbortError");
    }

    /** Open a memory replica of a scope's objects the view opens, until the render's deadline. */
    async #replica(
        scope: string,
        asked: Pick<ClientRequest, "context" | "visitor">,
        reached: { readonly remote: ObjectConnection; readonly ephemeral: EphemeralHost },
        stack: AsyncDisposableStack,
        signal: AbortSignal,
    ): Promise<DeviceReplica> {
        // keep the types the scope's role opens in memory, as the browser does, refusing a scope it opens none in
        const { view } = this.page;
        const { context } = asked;
        const role =
            scope === context.user.id ? "user" : scope === context.account ? "account" : "space";
        const opened = Object.entries(DeviceRole.objects(view.objects, [role]));

        // leave out types local to a device, which the scope's store never holds
        const named = Object.fromEntries(opened.filter(([, type]) => type.storage !== "local"));
        if (Object.keys(named).length === 0) {
            throw ViewError.of(
                "OBJECT_INVALID",
                `view '${view.name}' is invalid: missing objects in scope '${scope}'`,
            );
        }

        // refuse the open at its step once the signal aborts
        const refuse = (step: string) => () =>
            ViewError.of(
                "RENDER_UNAVAILABLE",
                `render of view '${view.name}' is unavailable: scope '${scope}' is still at step '${step}' after ${RENDER_DEADLINE} ms`,
            );

        // open the replica on its own stack, which closes what it opened should the open fail, timing each step
        await using replica = new AsyncDisposableStack();
        const instruments = TelemetryScope.of(
            import.meta.destack.package,
            this.environment.telemetry,
        );
        const attributes = { "destack.view.name": view.name, "destack.scope.role": role };
        const client = await instruments.span("destack.view.replica", attributes, async () => {
            // open its database and lay out the scope's tables
            const database = await instruments.span("destack.view.replica.database", {}, () =>
                abortable(
                    reached.ephemeral.open(DeviceReplica.tables(named)),
                    signal,
                    refuse("open database"),
                ),
            );
            replica.defer(() => database.close());
            await instruments.span("destack.view.replica.migrate", {}, () =>
                DeviceReplica.migrate(database, scope, named),
            );

            // start its client over the scope's home
            const starting = DeviceReplica.start(
                {
                    database,
                    objects: named,
                    scope,
                    caller: asked.visitor.subject,
                    environment: this.environment,
                    remote: reached.remote.home(scope),
                },
                replica,
            );

            return await abortable(starting, signal, refuse("start client"));
        });

        // follow the scope as the visitor until the render ends, closing a replica opened after it ended
        if (stack.disposed) {
            throw ViewError.of(
                "RENDER_UNAVAILABLE",
                `render of view '${view.name}' is unavailable: ended before scope '${scope}' opened`,
            );
        }
        stack.use(replica.move());

        return client;
    }

    /** Write the speculation rule prerendering a hovered link to another origin of the site. */
    static #speculation(page: URL): string {
        // match every origin below the page's domain but the page's own, moderately eager as Chrome reads a hover
        const [, ...below] = page.hostname.split(".");
        const site = `${page.protocol}//*.${below.join(".")}${page.port === "" ? "" : `:${page.port}`}/*`;
        const where = { and: [{ href_matches: site }, { not: { href_matches: "/*" } }] };
        const rules = { prerender: [{ source: "document", where, eagerness: "moderate" }] };

        return `<script type="speculationrules">${JSON.stringify(rules).replaceAll("<", "\\u003c")}</script>`;
    }
}

/** A render's lifetime, aborting at its deadline, its end, or its reader's cancel. */
class RenderLifetime {
    /** The signal the render's mount, actions and reads stop on. */
    readonly signal: AbortSignal;
    /** Whether the render runs, passed its deadline, ended, or its reader cancelled it. */
    state: "running" | "expired" | "ended" | "cancelled" = "running";
    /** The controller aborting the signal. */
    readonly #controller = new AbortController();
    /** The clock running the deadline. */
    readonly #clock: Clock;
    /** The deadline's timer. */
    readonly #timer: number;

    /** Start a lifetime that expires with a reason once RENDER_DEADLINE passes. */
    constructor(clock: Clock, expired: Error) {
        this.signal = this.#controller.signal;
        this.#clock = clock;
        this.#timer = clock.setTimeout(() => this.#stop("expired", expired), RENDER_DEADLINE);
    }

    /** End the lifetime as its render ends or fails. */
    end(reason: unknown): void {
        this.#stop("ended", reason);
    }

    /** End the lifetime as the page's reader cancels it. */
    cancel(reason: unknown): void {
        this.#stop("cancelled", reason);
    }

    /** Stop a running lifetime in a state, aborting its signal with a reason. */
    #stop(state: "expired" | "ended" | "cancelled", reason: unknown): void {
        // keep the first stop
        if (this.state !== "running") {
            return;
        }

        // stop the deadline, then abort
        this.#clock.clearTimeout(this.#timer);
        this.state = state;
        this.#controller.abort(reason);
    }
}

/** A request for a client view's page, rendered as its visitor. */
type ClientRequest = Extract<RenderRequest, { readonly mode: "client" }>;

/** Load a static view's pages module, refusing a view of another mode. */
function loadPages(view: View): Promise<StaticSite> {
    const { render } = view;
    if (render.mode !== "static") {
        throw ViewError.of(
            "VIEW_INVALID",
            `view '${view.name}' is invalid: missing pages to prerender`,
        );
    }

    return render.pages();
}
