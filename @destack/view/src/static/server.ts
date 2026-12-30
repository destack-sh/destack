import type { Environment } from "@destack/environment";
import { BrowserEnvironment } from "@destack/environment/browser";
import type { Workload } from "@destack/object/workload";
import { Catalog, Localization, LocaleTag, SOURCE_LOCALE } from "@destack/locale";
import { TimeZone } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import { ViewState } from "../declare/state.ts";
import type { PageDeclarations } from "../page/view.ts";
import type { Site, View, ViewRender } from "../declare/view.ts";
import { HEAD_PLACEHOLDER, PageHead, RENDER_DEADLINE, RenderRequest } from "../declare/render.ts";
import { CATALOG_LIST, ROUTE_LIST, SiteRoute } from "../declare/site.ts";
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
    #pages: Promise<Site> | undefined;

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

                        // NOTE #Incomplete: a view rendered on request has no catalogs yet
                        return await server(asked.view).serve(
                            new Request(asked.url),
                            asked.head,
                            [],
                        );
                    },
                },
            };
        };
    }

    /** Plan the view's routes in the source locale and each one its own catalogs translate into. */
    async routes(catalogs: readonly Catalog[]): Promise<SiteRoute[]> {
        return SiteRoute.plan(this.render.origin, await this.#loadPages(), this.#locales(catalogs));
    }

    /** Render a request in its path's locale: an endpoint's file, else the page with its head. */
    async respond(
        request: Request,
        head: PageHead | null,
        catalogs: readonly Catalog[],
    ): Promise<Response> {
        // render an endpoint
        const { view } = this.page;
        const { endpoints = {} } = await this.#loadPages();
        const endpoint = endpoints[new URL(request.url).pathname];
        if (endpoint !== undefined) {
            const environment = BrowserEnvironment.server(this.environment, request.url);

            return await endpoint({ request, origin: this.render.origin, environment });
        }

        // render the page, injecting the head or leaving the placeholder
        const instruments = TelemetryScope.of(
            import.meta.destack.package,
            this.environment.telemetry,
        );

        return await instruments.span(
            "destack.view.serve",
            { "destack.view.name": view.name },
            async () => await this.#render(request, head, catalogs),
        );
    }

    /** Render a page whole, failing it once RENDER_DEADLINE passes. */
    async #render(
        request: Request,
        head: PageHead | null,
        catalogs: readonly Catalog[],
    ): Promise<Response> {
        // load the view's code and icon sheets together, so the page renders in one pass
        const { page } = this;
        await Promise.all([page.preload(), page.icons.preload()]);
        const { url, localization } = this.#localize(request.url, catalogs);
        const rendered = BrowserEnvironment.server(this.environment, url);
        const sprite = new IconSpriteMarkup();
        const root = page.root(rendered, sprite, localization);

        // end the render at its deadline
        const { clock } = this.environment;
        const deadline = new AbortController();
        const timer = clock.setTimeout(() => deadline.abort(EXPIRED), RENDER_DEADLINE);

        // render the page under the request, keeping its first failure
        const { provideRequestEvent } = await import("@solidjs/web/storage");
        const event = createRequestEvent(new Request(url, request));
        const record = ViewState.recorder(
            TelemetryScope.of(page.view.package, rendered.telemetry),
            () => false,
        );
        let failure: { readonly error: unknown } | undefined;
        let html: string;
        try {
            html = await provideRequestEvent(event, () =>
                renderToStream(() => page.render(root), {
                    signal: deadline.signal,
                    onError: (error: unknown, site) => {
                        // record a failure a boundary drew
                        if (site.handling === "fallback") {
                            record(error);
                        }
                        // keep the first failure no boundary drew
                        else {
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

        // leave the head's placeholder, and write the icons drawn into the body
        const open = html.replace("</head>", `${HEAD_PLACEHOLDER}</head>`);
        const drawn = `${DOCTYPE}${open.replace("</body>", `${sprite.take()}</body>`)}`;
        const document = head === null ? drawn : PageHead.inject(drawn, head);

        // send a redirect the page set as it is, else the page with its status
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

    /** Serve a static view's path as its site does: a file's render, a move, or not found. */
    async serve(request: Request, head: PageHead, catalogs: readonly Catalog[]): Promise<Response> {
        // plan the view's routes by the file each renders to
        const routes = await this.routes(catalogs);
        const files = new Map(routes.map((route) => [`/${route.path}`, route]));

        // resolve the path over the files, as the site's host resolves the prerendered ones
        const url = new URL(request.url);
        const resolution = SiteRoute.resolve(url.pathname, (path) => files.get(path));
        const missing = routes.find((route) => route.kind === "missing");

        // send a moved path to where it moved
        if (resolution?.kind === "redirect") {
            const location = `${resolution.path}${url.search}`;

            return new Response(null, { status: 307, headers: { location } });
        }
        // render the route
        else if (resolution?.kind === "file") {
            return await this.respond(new Request(resolution.file.url), head, catalogs);
        }
        // render the not-found page
        else if (missing !== undefined) {
            return await this.respond(new Request(missing.url), head, catalogs);
        }
        // send not found
        else {
            return new Response(null, { status: 404 });
        }
    }

    /** Render each route into the directory the process is given, as the prerender's program. */
    async prerender(environment: Environment<"files" | "process">): Promise<void> {
        // read the catalogs in the directory
        const { files, process } = environment;
        const [directory] = process.arguments;
        if (directory === undefined) {
            throw new TypeError("the renderer needs the directory of its catalogs");
        }
        const text = await files.readTextFile(`${directory}/${CATALOG_LIST}`);
        const catalogs = Catalog.array().parse(JSON.parse(text));

        // plan the view's routes, and tell the host how many
        const routes = await this.routes(catalogs);
        await files.writeTextFile(`${directory}/${ROUTE_LIST}`, JSON.stringify(routes));
        await process.stdout.write(`${JSON.stringify({ planned: routes.length })}\n`);

        // write each body and its status and headers, telling the host of each
        for (const [index, route] of routes.entries()) {
            const response = await this.respond(new Request(route.url), null, catalogs);
            const body = new Uint8Array(await response.arrayBuffer());
            const head = { status: response.status, headers: Object.fromEntries(response.headers) };
            await files.writeFile(`${directory}/${index}.body`, body);
            await files.writeTextFile(`${directory}/${index}.json`, JSON.stringify(head));
            await process.stdout.write(`${JSON.stringify({ rendered: index })}\n`);
        }
    }

    /** List the locales the view's own package translates into. */
    #locales(catalogs: readonly Catalog[]): LocaleTag[] {
        const own = catalogs.filter((catalog) => catalog.package === this.page.view.package.id);

        return [...new Set(own.map((catalog) => catalog.locale))];
    }

    /** Read a page URL's locale from its leading tag, with the URL below the tag. */
    #localize(
        address: string,
        catalogs: readonly Catalog[],
    ): { readonly url: string; readonly localization: Localization } {
        // read a leading tag a catalog translates into, else the source locale
        const url = new URL(address);
        const [, first = ""] = url.pathname.split("/");
        const tag = LocaleTag.safeParse(first);
        const isLocalized =
            tag.success && tag.data !== SOURCE_LOCALE && this.#locales(catalogs).includes(tag.data);
        const locale = isLocalized ? tag.data : SOURCE_LOCALE;

        // render the path below the tag in the locale, instants in UTC as every visitor reads them
        if (isLocalized) {
            url.pathname = url.pathname.slice(first.length + 1) || "/";
        }
        const localization = Localization.of(locale, catalogs, { timeZone: TimeZone.utc });

        return { url: url.href, localization };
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
    #loadPages(): Promise<Site> {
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
