import { abortable, type Environment } from "@destack/environment";
import { Failure } from "@destack/error";
import { BrowserEnvironment } from "@destack/environment/browser";
import { DeviceRole } from "../browser/request.ts";
import type { ObjectConnection } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import type { EphemeralHost, Workload, WorkloadContext } from "@destack/object/workload";
import { present } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import type { PageDeclarations } from "../page/view.ts";
import type { StaticSite, View } from "../declare/view.ts";
import { CONTEXT_ELEMENT } from "../declare/context.ts";
import { type PageHead, RENDER_DEADLINE, RenderRequest } from "../declare/render.ts";
import { type RouteTable, Site } from "../declare/site.ts";
import { ViewError } from "../error/error.ts";
import { ViewMount } from "../page/context.ts";
import { ActionHost } from "../page/action.ts";
import { createRequestEvent, createSSRResponse, renderToStream } from "@solidjs/web";
import { TELEMETRY_META, ViewPage } from "./page.ts";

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
    /** The view's pages module once loaded. */
    #pages: Promise<StaticSite> | undefined;

    /** Answer a view's page on a server in its environment. */
    constructor(page: ViewPage, environment: Environment) {
        this.page = page;
        this.environment = environment;
    }

    /** Open a view's page to answer on a server. */
    static async open(
        view: View,
        declared: PageDeclarations,
        environment: Environment,
    ): Promise<ViewServer> {
        return new ViewServer(await ViewPage.open(view, declared), environment);
    }

    /** Start a package's view workload: render each view its host asks for as the visitor. */
    static start(views: readonly View[], declared: PageDeclarations): Workload["start"] {
        return (context) => {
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
                    servers.get(name) ?? ViewServer.open(view, declared, context.environment);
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

    /** Answer a request: an endpoint's file at its path, else the page's HTML under its mount. */
    async respond(
        request: Request,
        head: PageHead,
        mount: ((lifetime: AbortSignal) => ViewMount) | null,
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

        // link the context, stylesheets, preloads and entry at the end of the head, prerendering a hovered link to another installation
        const context =
            head.context === undefined
                ? []
                : [
                      `<script type="application/json" id="${CONTEXT_ELEMENT}">${JSON.stringify(head.context).replaceAll("<", "\\u003c")}</script>`,
                      ViewServer.#speculation(new URL(request.url)),
                  ];
        const links = [
            ...context,
            ...(head.telemetry === undefined
                ? []
                : [`<meta name="${TELEMETRY_META}" content="${escape(head.telemetry)}">`]),
            ...head.stylesheets.map((href) => `<link rel="stylesheet" href="${escape(href)}">`),
            ...head.preloads.map((href) => `<link rel="modulepreload" href="${escape(href)}">`),
            `<script type="module" src="${escape(head.script)}" async></script>`,
        ].join("");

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

        // start the render's deadline, the mount's lifetime
        const deadline = this.#deadline();
        const mounted = mount === null ? null : mount(deadline.signal);

        // run the render's actions for the mount's person in its space
        const root = page.root(rendered, deadline.signal);
        if (mounted !== null) {
            root.actions.attach(
                {
                    clients: mounted.clients(),
                    open: ActionHost.closed,
                    scope: mounted.context.space,
                    installation: mounted.context.installation,
                    person: mounted.context.user,
                },
                deadline.signal,
            );
        }

        // stream the page under the request, refusing a document without a head
        const { provideRequestEvent } = await import("@solidjs/web/storage");
        const event = createRequestEvent(request);
        let failure: { readonly error: unknown } | undefined;
        const stream = provideRequestEvent(event, () =>
            renderToStream(() => page.render(mounted, root), {
                // report each render error and send the page a declared one
                onError: (error: unknown, site) => {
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

        // report a render that passes its deadline
        const lifetime = deadline.signal;
        let outcome: "rendered" | "expired" = "rendered";
        const expire = () => {
            outcome = "expired";
            globalThis.reportError(lifetime.reason);
        };
        lifetime.addEventListener("abort", expire, { once: true });

        // stream the chunks into the response
        stream.pipe({
            write: (chunk: string) => {
                // link the head once, into the chunk closing it
                const isClosing = !isLinked && chunk.includes("</head>");
                isLinked ||= isClosing;
                const spliced = isClosing ? chunk.replace("</head>", `${links}</head>`) : chunk;

                // hold it while no response reads, else write it
                if (writable === undefined) {
                    held.push(spliced);
                } else {
                    writable.write(spliced);
                }
                flushed.resolve();
            },
            end: () => {
                // stop the deadline, close the response, then end the render's span
                lifetime.removeEventListener("abort", expire);
                deadline.clear();
                isEnded = true;
                writable?.end();
                flushed.resolve();
                ended.resolve(outcome);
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

        return await createSSRResponse(linked, event);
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
        // reach the stores as the visitor until the render ends
        const server = present(context.server, "the server context of the installation with views");
        const ephemeral = present(context.ephemeral, "the memory databases of the view workload");
        const opened = new AsyncDisposableStack();
        const remote = server.connectAs(asked.visitor);
        opened.defer(() => remote.close());

        // render under a mount whose scopes follow the visitor's replicas, closing them once the page streamed
        try {
            const answered = await this.respond(
                new Request(asked.url),
                { ...asked.head, context: asked.context },
                (lifetime) => this.#mount(asked, { remote, ephemeral }, opened, lifetime),
            );

            return await ViewServer.#closing(answered, opened);
        } catch (error) {
            await opened.disposeAsync();
            throw error;
        }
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

        return {
            describe: ViewMount.refuse,
            context: asked.context,
            clients: () => new Map(),
            open,
            packages,
            origin: refuse("origin"),
            connect: refuse("connect"),
            signal,
            host: null,
            attach: null,
        };
    }

    /** Start a render's deadline: a signal aborting at RENDER_DEADLINE, until cleared. */
    #deadline(): { readonly signal: AbortSignal; readonly clear: () => void } {
        // abort the render once the deadline passes
        const { clock } = this.environment;
        const { name } = this.page.view;
        const controller = new AbortController();
        const timer = clock.setTimeout(() => {
            controller.abort(
                ViewError.of(
                    "RENDER_UNAVAILABLE",
                    `render of view '${name}' is unavailable: has not ended within ${RENDER_DEADLINE} ms`,
                ),
            );
        }, RENDER_DEADLINE);

        return { signal: controller.signal, clear: () => clock.clearTimeout(timer) };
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

        // open the replica on its own stack, which closes what it opened should the open fail
        await using replica = new AsyncDisposableStack();
        const database = await abortable(
            reached.ephemeral.open(DeviceReplica.tables(named)),
            signal,
            refuse("open database"),
        );
        replica.defer(() => database.close());
        const starting = DeviceReplica.start(
            {
                database,
                objects: named,
                scope,
                caller: asked.visitor.subject,
                environment: this.environment,
                remote: reached.remote,
            },
            replica,
        );
        const client = await abortable(starting, signal, refuse("start client"));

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

    /** Pass a response's body on, closing what its render opened once the body ends or cancels. */
    static async #closing(response: Response, opened: AsyncDisposableStack): Promise<Response> {
        // close at once for a response without a body
        const { body } = response;
        if (body === null) {
            await opened.disposeAsync();

            return response;
        }

        // read the body through, closing at its end or cancel
        const reader = body.getReader();
        const passed = new ReadableStream<Uint8Array>({
            pull: async (controller) => {
                const read = await reader.read();
                if (read.done) {
                    controller.close();
                    await opened.disposeAsync();
                } else {
                    controller.enqueue(read.value);
                }
            },
            cancel: async (reason) => {
                await reader.cancel(reason);
                await opened.disposeAsync();
            },
        });

        return new Response(passed, response);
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

/** Escape a URL for an HTML attribute. */
function escape(url: string): string {
    return url.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}
