import { IconSheetName } from "@destack/icon";
import type { Environment } from "@destack/environment";
import { BrowserEnvironment } from "@destack/environment/browser";
import type { Workload } from "@destack/object/workload";
import { SOURCE_LOCALIZATION } from "@destack/locale";
import { TelemetryScope } from "@destack/telemetry";
import type { PageDeclarations } from "../page/view.ts";
import type { StaticSite, View, ViewRender } from "../declare/view.ts";
import { HEAD_PLACEHOLDER, PageHead, RENDER_DEADLINE, RenderRequest } from "../declare/render.ts";
import { type RouteTable, Site } from "../declare/site.ts";
import { ViewError } from "../error/error.ts";
import { createRequestEvent, createSSRResponse, renderToStream } from "@solidjs/web";
import { ViewPage } from "./page.ts";
import { IconSpriteMarkup } from "../page/sprite.ts";

/** The abort reason that ends a render quietly at its deadline, as Solid reads it. */
const EXPIRED = { quiet: true };

/** The doctype that keeps a page in standards mode, as the HTML standard requires. */
const DOCTYPE = "<!doctype html>";

/** A static view on a server. */
export class ViewServer {
    /** The page the server renders. */
    readonly page: ViewPage;
    /** The view's render. */
    readonly render: Extract<ViewRender, { readonly mode: "static" }>;
    /** The server's environment, which each render gives its request's URL. */
    readonly environment: Environment;
    /** The view's pages module once loaded. */
    #pages: Promise<StaticSite> | undefined;

    /** Serve a static view, refusing an app. */
    constructor(view: View, declared: PageDeclarations, environment: Environment) {
        // refuse an app
        const { render } = view;
        if (render.mode !== "static") {
            throw ViewError.of("VIEW_INVALID", `view '${view.name}' is invalid: has no site`);
        }

        // copy the page, render and environment
        this.page = new ViewPage(view, declared);
        this.render = render;
        this.environment = environment;
    }

    /** Start a package's view workload. */
    static start(views: readonly View[], declared: PageDeclarations): Workload["start"] {
        return (context) => {
            // open each view's server once, as a page never changes while the workload runs
            const servers = new Map<string, ViewServer>();
            const server = (name: string) => {
                // find the view, refusing one the package lacks
                const view = views.find((each) => each.name === name);
                if (view === undefined) {
                    throw ViewError.of("VIEW_NOT_FOUND", `view '${name}' not found`);
                }

                // open its server on first use
                const opened =
                    servers.get(name) ?? new ViewServer(view, declared, context.environment);
                servers.set(name, opened);

                return opened;
            };

            // serve the asked path
            return {
                packages: [],
                view: {
                    fetch: async (request) => {
                        const asked = RenderRequest.parse(await request.json());

                        return await server(asked.view).serve(new Request(asked.url), asked.head);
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
    async respond(request: Request, head: PageHead | null): Promise<Response> {
        // answer an endpoint
        const { view } = this.page;
        const { endpoints = {} } = await this.#loadPages();
        const endpoint = endpoints[new URL(request.url).pathname];
        if (endpoint !== undefined) {
            const environment = BrowserEnvironment.server(this.environment, request.url);

            return await endpoint({ request, origin: this.render.origin, environment });
        }

        // render the page, linking the head or leaving the placeholder
        const links = head === null ? HEAD_PLACEHOLDER : PageHead.links(head);
        const instruments = TelemetryScope.of(
            import.meta.destack.package,
            this.environment.telemetry,
        );

        return await instruments.span(
            "destack.view.serve",
            { "destack.view.name": view.name },
            async () => await this.#render(request, links),
        );
    }

    /** Render a page whole, failing it once RENDER_DEADLINE passes. */
    async #render(request: Request, links: string): Promise<Response> {
        // load the view's code and icon sheets together, so the page renders in one pass
        const { page } = this;
        const sheets = IconSheetName.options.map(async (sheet) => await page.icons.load(sheet));
        await Promise.all([page.preload(), ...sheets]);
        const rendered = BrowserEnvironment.server(this.environment, request.url);
        const sprite = new IconSpriteMarkup();
        const root = page.root(rendered, sprite, SOURCE_LOCALIZATION);

        // end the render at its deadline
        const { clock } = this.environment;
        const deadline = new AbortController();
        const timer = clock.setTimeout(() => deadline.abort(EXPIRED), RENDER_DEADLINE);

        // render the page under the request, keeping its first failure
        const { provideRequestEvent } = await import("@solidjs/web/storage");
        const event = createRequestEvent(request);
        let failure: { readonly error: unknown } | undefined;
        let html: string;
        try {
            html = await provideRequestEvent(event, () =>
                renderToStream(() => page.render(root), {
                    signal: deadline.signal,
                    onError: (error: unknown, site) => {
                        // keep the first failure no boundary drew
                        if (site.handling !== "fallback") {
                            const met =
                                site.handling === "serialize" ? this.#describe(error) : error;
                            failure ??= { error: met };
                        }
                    },
                    onHead: () => {
                        throw ViewError.of(
                            "PAGE_HEAD_REQUIRED",
                            `head of view '${page.view.name}' is required`,
                        );
                    },
                }),
            );
        } catch (error) {
            throw deadline.signal.aborted ? this.#expired() : error;
        } finally {
            clock.clearTimeout(timer);
        }

        // fail a page that passed its deadline, else one that failed
        if (deadline.signal.aborted) {
            throw this.#expired();
        } else if (failure !== undefined) {
            throw failure.error;
        }

        // link the head, and write the icons drawn into the body
        const linked = html.replace("</head>", `${links}</head>`);
        const document = `${DOCTYPE}${linked.replace("</body>", `${sprite.take()}</body>`)}`;

        // answer a redirect the page set as it is, else the page with its status
        return await createSSRResponse(
            {
                pipe: (target) => {
                    target.write(document);
                    target.end();
                },
            },
            event,
        );
    }

    /** Answer a static view's path as its site does: a route's render, a move, or not found. */
    async serve(request: Request, head: PageHead): Promise<Response> {
        // plan the site's routes on its origin, by the file each publishes
        const routes = Site.routes(this.render.origin, await this.routes());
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
            return await this.respond(new Request(answer.file.url), head);
        }
        // render the not-found page
        else if (missing !== undefined) {
            return await this.respond(new Request(missing.url), head);
        }
        // answer not found
        else {
            return new Response(null, { status: 404 });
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
        this.#pages ??= this.render.pages();

        return this.#pages;
    }

    /** The failure of a render that passes RENDER_DEADLINE. */
    #expired(): Error {
        const { name } = this.page.view;

        return ViewError.of(
            "RENDER_UNAVAILABLE",
            `render of view '${name}' is unavailable: has not ended within ${RENDER_DEADLINE} ms`,
        );
    }
}
