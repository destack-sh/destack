import { Ordinal, present, schema } from "@destack/schema";
import { PackageId } from "../definition/package.ts";
import { PackagePath } from "../file/file.ts";
import { Message } from "../definition/message.ts";
import { DeclarationReference } from "../declare/declaration.ts";
import { Sandbox } from "../definition/sandbox.ts";
import { PackageError } from "../error/index.ts";

/** The directory of a package's files published unchanged at its origin's root, as Vite's. */
export const PUBLIC_DIRECTORY = "public";

/** The entrypoint of a package's device module, which a device worker runs. */
export const DEVICE_ENTRYPOINT = "./device";

/** The roles a client opens a view in: main, start, or command palette. */
const VIEW_CATEGORIES = ["main", "home", "command"] as const;

/** The regions of a shell's workspace a view's panels sit in, around its tabs. */
const PANEL_REGIONS = ["start", "end"] as const;

/** Who a view serves: a signed-in person, or anyone, signed in or not. */
const VIEW_AUDIENCES = ["person", "anyone"] as const;

/** The route priorities, the strongest first. */
const ROUTE_PRIORITIES = ["default", "option"] as const;

/** How strongly a view shows an object type: as its default route, or as one offered beside it. */
export const ViewRoutePriority = Object.assign(schema.enum(ROUTE_PRIORITIES), {
    /** Compare two priorities, ordering the stronger first. */
    compare(left: ViewRoutePriority, right: ViewRoutePriority): number {
        return ROUTE_PRIORITIES.indexOf(left) - ROUTE_PRIORITIES.indexOf(right);
    },
});
/** How strongly a view shows an object type. */
export type ViewRoutePriority = schema.Infer<typeof ViewRoutePriority>;

/** Who reads an address's search: the view as its state, or the route's wildcard. */
const ROUTE_SEARCHES = ["view", "wildcard"] as const;

/** A route's path pattern: literal and `:name` segments, then maybe a `*name` wildcard. */
const ROUTE_PATH_PATTERN =
    /^\/(?:(?:[a-z0-9][a-z0-9._~-]*|:[a-z][a-zA-Z0-9]*)(?:\/(?:[a-z0-9][a-z0-9._~-]*|:[a-z][a-zA-Z0-9]*))*(?:\/\*[a-z][a-zA-Z0-9]*)?|\*[a-z][a-zA-Z0-9]*)?$/u;

/** An object type a route's parameter takes. */
export const ViewRouteObject = schema.object({
    /** The package declaring the object type. */
    packageId: PackageId,
    /** The object type. */
    type: schema.string().min(1),
});
/** An object type a route's parameter takes. */
export type ViewRouteObject = schema.Infer<typeof ViewRouteObject>;

/** Who reads an address's search. */
export const ViewRouteSearch = schema.enum(ROUTE_SEARCHES);
/** Who reads an address's search. */
export type ViewRouteSearch = schema.Infer<typeof ViewRouteSearch>;

/** A view's route: a path pattern below the view, its object parameters, and their priority. */
const viewRoute = schema.object({
    /** The path pattern, such as `/`, `/blog/:slug`, `/docs/*path` or `/:task`. */
    path: schema.string().regex(ROUTE_PATH_PATTERN),
    /** Who reads the search. */
    search: ViewRouteSearch,
    /** The object types of the parameters that take objects, by parameter. */
    objects: schema.record(schema.string(), ViewRouteObject),
    /** How strongly the view shows the objects. */
    priority: ViewRoutePriority,
    /** The object type the route lists, null for a route listing none. */
    collection: ViewRouteObject.nullable(),
    /** The route's own title, null to show its object's or listed type's title. */
    title: Message.nullable(),
});

/** A view's route, as its declaration describes it. */
export const ViewRoute = Object.assign(viewRoute, {
    /** Read the parameters' texts of an address below the view, null when the pattern misses it. */
    match(
        route: { readonly path: string; readonly search: ViewRouteSearch },
        address: string,
    ): Record<string, string> | null {
        // split off the search
        const mark = address.indexOf("?");
        const path = mark === -1 ? address : address.slice(0, mark);
        const query = mark === -1 || route.search === "view" ? "" : address.slice(mark);

        // split both into segments, the root into none
        const patterns = segments(route.path);
        const parts = segments(path);
        const parameters: Record<string, string> = {};

        // match each pattern segment, a wildcard taking every segment left
        for (const [index, pattern] of patterns.entries()) {
            const part = parts[index];
            if (pattern.startsWith("*")) {
                const wildcard = parts.slice(index).map(decodeURIComponent).join("/");
                parameters[pattern.slice(1)] = `${wildcard}${query}`;

                return parameters;
            }
            // take a parameter's segment
            else if (pattern.startsWith(":") && part !== undefined) {
                parameters[pattern.slice(1)] = decodeURIComponent(part);
            }
            // miss on another literal or a missing segment
            else if (pattern !== part) {
                return null;
            }
        }

        return patterns.length === parts.length ? parameters : null;
    },

    /** Compare two routes, a fixed segment before a parameter. */
    compare(left: { readonly path: string }, right: { readonly path: string }): number {
        // rank each segment
        const one = segments(left.path).map(segmentRank);
        const other = segments(right.path).map(segmentRank);

        // compare the first segments that differ, the shorter path first
        const index = one.findIndex((each, at) => each !== other[at]);

        return index === -1 ? one.length - other.length : (one[index] ?? -1) - (other[index] ?? -1);
    },

    /** Find the strongest route of an object type, and the parameter that takes the object. */
    find<Route extends Pick<ViewRoute, "objects" | "priority">>(
        routes: readonly Route[],
        object: ViewRouteObject,
    ): { readonly route: Route; readonly parameter: string } | undefined {
        const shown = routes.flatMap((route) =>
            Object.entries(route.objects)
                .filter(
                    ([, type]) => type.packageId === object.packageId && type.type === object.type,
                )
                .map(([parameter]) => ({ route, parameter })),
        );

        return shown.toSorted((one, other) =>
            ViewRoutePriority.compare(one.route.priority, other.route.priority),
        )[0];
    },

    /** Find the route a view opens at: its root's, else its first list's, absent for neither. */
    start<Route extends { readonly path: string; readonly collection: unknown }>(
        routes: readonly Route[],
    ): Route | undefined {
        return (
            routes.find((route) => route.path === "/") ??
            routes.find((route) => route.collection !== null)
        );
    },

    /** List the names of the pattern's parameters. */
    names(route: { readonly path: string }): string[] {
        return segments(route.path)
            .filter((pattern) => pattern.startsWith(":") || pattern.startsWith("*"))
            .map((pattern) => pattern.slice(1));
    },

    /** Write the path below the view that the pattern reads as the parameters' texts. */
    write(
        route: { readonly path: string; readonly search: ViewRouteSearch },
        parameters: Readonly<Record<string, string>>,
    ): string {
        const parts = segments(route.path).map((pattern) => {
            // fill a wildcard's segments and a parameter encoded, and keep a literal
            const name = pattern.slice(1);
            if (pattern.startsWith("*")) {
                const text = present(parameters[name], `the '${pattern}' of '${route.path}'`);
                const mark = route.search === "wildcard" ? text.indexOf("?") : -1;
                const path = mark === -1 ? text : text.slice(0, mark);
                const query = mark === -1 ? "" : text.slice(mark);

                return `${path.split("/").map(encodeURIComponent).join("/")}${query}`;
            } else if (pattern.startsWith(":")) {
                const text = present(parameters[name], `the '${pattern}' of '${route.path}'`);

                return encodeURIComponent(text);
            } else {
                return pattern;
            }
        });

        return `/${parts.filter((part) => part !== "").join("/")}`;
    },
});
/** A view's route, as its declaration describes it. */
export type ViewRoute = schema.Infer<typeof ViewRoute>;

/** Who a view serves: a signed-in person, whom its origin signs in first, or anyone. */
export const ViewAudience = schema.enum(VIEW_AUDIENCES);
/** Who a view serves. */
export type ViewAudience = schema.Infer<typeof ViewAudience>;

/** A role a client opens a view in, as Android's intent categories mark a home screen. */
export const ViewCategory = schema.enum(VIEW_CATEGORIES);
/** A role a client opens a view in. */
export type ViewCategory = schema.Infer<typeof ViewCategory>;

/** A location within a view, with its query, excluding another origin. */
export const ViewPath = Object.assign(schema.string().regex(/^\/(?:[^/\\\r\n][^\\\r\n]*)?$/u), {
    /** Write a path below a root. */
    join(root: string, path: string): string {
        // drop the start's slash below a root
        const isStart = path === "/" || path.startsWith("/?");
        const below = root !== "" && isStart ? path.slice(1) : path;

        return `${root}${below}`;
    },

    /** Read a path below a root, absent for a path outside it. */
    relative(root: string, pathname: string): string | undefined {
        const isBelow = pathname === root || pathname.startsWith(`${root}/`);

        return isBelow ? pathname.slice(root.length) || "/" : undefined;
    },
});
/** A location within a view. */
export type ViewPath = schema.Infer<typeof ViewPath>;

/** How a build's manifest says a view renders. */
const viewRender = schema.discriminatedUnion("mode", [
    schema.object({
        /** Rendered by the browser from the view's mount module. */
        mode: schema.literal("client"),
        /** The emitted chunk exporting the view's module. */
        module: PackagePath,
    }),
    schema.object({
        /** Prerendered at build into its pages directory. */
        mode: schema.literal("static"),
    }),
]);

/** How a view renders: in the browser, or prerendered at build. */
export const ViewRender = Object.assign(viewRender, {
    /** How a view's declaration says it renders, before its build. */
    declaration: schema.discriminatedUnion("mode", [
        schema.object({
            /** Rendered by the browser. */
            mode: schema.literal("client"),
        }),
        schema.object({
            /** Prerendered at build. */
            mode: schema.literal("static"),
            /** The site's public origin. */
            origin: schema.url(),
        }),
    ]),
});
/** How a view renders. */
export type ViewRender = schema.Infer<typeof ViewRender>;

/** The region of a shell's workspace a panel sits in. */
export const PanelRegion = schema.enum(PANEL_REGIONS);
/** The region of a shell's workspace a panel sits in. */
export type PanelRegion = schema.Infer<typeof PanelRegion>;

/** A view's panel: a part a shell draws on its own frame, in a region beside the view's tabs. */
export const ViewPanel = schema.object({
    /** The name, unique among the view's panels. */
    name: schema.string().min(1),
    /** The title, as people and screen readers read it on the panel's frame. */
    title: Message,
    /** The region the panel sits in. */
    region: PanelRegion,
});
/** A view's panel, as its declaration describes it. */
export type ViewPanel = schema.Infer<typeof ViewPanel>;

/** A view a browser output compiles, as manifests describe it. */
const viewDescription = schema
    .object({
        /** The emitted chunk mounting the view. */
        entrypoint: PackagePath,
        /** The stylesheets the view's pages link, in order. */
        stylesheets: schema.array(PackagePath),
        /** The browser features the view may use beyond the bare sandbox. */
        sandbox: Sandbox,
        /** The view's routes, so opening an object picks its view and route. */
        routes: schema.array(ViewRoute),
        /** The view's panels, which a shell draws beside its tabs. */
        panels: schema.array(ViewPanel),
        /** The actions the view runs without a selection, which its app's menu offers. */
        actions: schema.array(DeclarationReference),
        /** The object types the view opens, which its package's device stores. */
        opens: schema.array(ViewRouteObject),
        /** The roles clients open the view in. */
        categories: schema.array(ViewCategory),
        /** Who the view serves. */
        audience: ViewAudience,
        /** The packages the view calls as its person. */
        packages: schema.array(PackageId),
        /** How the view renders. */
        render: ViewRender,
    })
    .strict();

/** A view a browser output compiles, as manifests describe it. */
export const ViewDescription = Object.assign(viewDescription, {
    /** A view as its declaration describes it: name, routes, packages and render mode. */
    declaration: viewDescription
        .pick({
            routes: true,
            panels: true,
            actions: true,
            opens: true,
            categories: true,
            audience: true,
            packages: true,
        })
        .extend({
            name: schema.string().min(1),
            render: ViewRender.declaration,
        }),

    /** List the views a build's outputs compile, by name. */
    list(manifest: {
        readonly outputs: Readonly<
            Record<string, { readonly views: Readonly<Record<string, ViewDescription>> }>
        >;
    }): Record<string, ViewDescription> {
        // name each view once across the outputs, refusing a name two outputs compile
        const views: Record<string, ViewDescription> = {};
        for (const [output, compiled] of Object.entries(manifest.outputs)) {
            for (const [name, view] of Object.entries(compiled.views)) {
                if (Object.hasOwn(views, name)) {
                    throw PackageError.of(
                        "VIEW_INVALID",
                        `view '${name}' is invalid: output '${output}' compiles it, and another output already does`,
                    );
                }
                views[name] = view;
            }
        }

        return views;
    },

    /** Report whether a view has a page at a path: its root, or one of its routes. */
    matches(view: { readonly routes: readonly ViewRoute[] }, path: string): boolean {
        return path === "/" || view.routes.some((route) => ViewRoute.match(route, path) !== null);
    },

    /** Find the main view, refusing two. */
    main(views: Readonly<Record<string, Pick<ViewDescription, "categories">>>): string | undefined {
        return only(views, "main");
    },

    /** Find the shell view, refusing two. */
    home(views: Readonly<Record<string, Pick<ViewDescription, "categories">>>): string | undefined {
        return only(views, "home");
    },

    /** Write the path a view's routes sit below. */
    root(name: string, view: { readonly categories: readonly ViewCategory[] }): string {
        return view.categories.includes("main") ? "" : `/${name}`;
    },

    /** Read a path's view by its first segment. */
    read(
        views: Readonly<Record<string, Pick<ViewDescription, "categories">>>,
        pathname: string,
    ): { readonly view: string | undefined; readonly path: string } {
        // take the view with the name
        const [, segment = ""] = pathname.split("/");
        const found = Object.hasOwn(views, segment) ? views[segment] : undefined;
        if (found === undefined || found.categories.includes("main")) {
            return { view: undefined, path: pathname };
        }

        return { view: segment, path: pathname.slice(segment.length + 1) || "/" };
    },

    /** Find the view of a path, else the main view. */
    find(
        views: Readonly<Record<string, Pick<ViewDescription, "categories" | "routes">>>,
        pathname: string,
    ): string | undefined {
        // take the view with the name
        const read = ViewDescription.read(views, pathname);
        if (read.view !== undefined) {
            return read.view;
        }

        // take the main view if a route matches the path
        const main = ViewDescription.main(views);
        const shown = main === undefined ? undefined : views[main];

        return shown !== undefined && ViewDescription.matches(shown, read.path) ? main : undefined;
    },

    /** Refuse a main view whose routes collide with views. */
    validate(
        views: Readonly<Record<string, Pick<ViewDescription, "categories" | "routes">>>,
    ): void {
        // take the main view's routes
        const main = ViewDescription.main(views);
        const routes = main === undefined ? undefined : views[main]?.routes;
        if (main === undefined || routes === undefined) {
            return;
        }

        // refuse a main route starting with a view's name
        const collision = routes.find(({ path }) => {
            const [, segment = ""] = path.split("/");

            return Object.hasOwn(views, segment);
        });
        if (collision !== undefined) {
            throw PackageError.of(
                "VIEW_MAIN_INVALID",
                `view '${main}' is invalid: its route '${collision.path}' starts with a view's name`,
            );
        }
    },

    /** Find the static site an origin serves: the named static view, else the only one. */
    site(
        outputs: Readonly<
            Record<
                string,
                {
                    readonly directory: string;
                    readonly views: Readonly<Record<string, Pick<ViewDescription, "render">>>;
                }
            >
        >,
        view: string | undefined,
    ):
        | {
              readonly name: string;
              readonly pages: string;
              readonly public: string;
          }
        | undefined {
        // list each static view with the directory of its pages
        const sites = Object.values(outputs).flatMap((output) =>
            Object.entries(output.views)
                .filter(([, description]) => description.render.mode === "static")
                .map(([name]) => ({
                    name,
                    pages: ViewDescription.pages(output, name),
                    public: ViewDescription.public(output),
                })),
        );

        // take the named view, else the one there is, refusing two
        if (view === undefined && sites.length > 1) {
            throw PackageError.of(
                "VIEW_SITE_INVALID",
                `static site is invalid: views '${sites.map((site) => site.name).join(", ")}' are each static`,
            );
        }

        return view === undefined ? sites[0] : sites.find((site) => site.name === view);
    },

    /** Read the directory of a static view's pages in the browser output describing it. */
    pages(output: { readonly directory: string }, view: string): string {
        return `${output.directory}/view/${view}`;
    },

    /** Read the directory of a browser output's public files, which origins serve at their root. */
    public(output: { readonly directory: string }): string {
        return `${output.directory}/${PUBLIC_DIRECTORY}`;
    },

    /** Read the directory of a browser output's assets. */
    assets(output: { readonly directory: string }): string {
        return `${output.directory}/asset`;
    },

    /** Report whether an origin serves an output's file as is: a static page or a public file. */
    isServed(
        output: {
            readonly directory: string;
            readonly views: Readonly<Record<string, Pick<ViewDescription, "render">>>;
        },
        path: string,
    ): boolean {
        const directories = [
            ...Object.entries(output.views)
                .filter(([, view]) => view.render.mode === "static")
                .map(([name]) => `${ViewDescription.pages(output, name)}/`),
            `${ViewDescription.public(output)}/`,
        ];

        return directories.some((each) => path.startsWith(each));
    },

    /** List view names by rank: views of no type first, then by strength and name. */
    rank(views: Readonly<Record<string, Pick<ViewDescription, "routes">>>): string[] {
        return Object.entries(views)
            .map(([name, view]) => ({ name, strength: strength(view) }))
            .toSorted(
                (left, right) =>
                    left.strength - right.strength || Ordinal.compare(left.name, right.name),
            )
            .map((entry) => entry.name);
    },
});

/** A view a browser output compiles, as manifests describe it. */
export type ViewDescription = schema.Infer<typeof viewDescription>;

/** Rank a view by its strongest route of objects, first when it has none. */
function strength(view: Pick<ViewDescription, "routes">): number {
    const routes = view.routes.filter((route) => Object.keys(route.objects).length > 0);

    return routes.length === 0
        ? -1
        : Math.min(...routes.map((route) => ROUTE_PRIORITIES.indexOf(route.priority)));
}

/** Split a path below a view into its segments, the root into none, a trailing slash ignored. */
function segments(path: string): string[] {
    const trimmed = path.endsWith("/") ? path.slice(0, -1) : path;

    return trimmed === "" ? [] : trimmed.slice(1).split("/");
}

/** Rank a pattern's segment: a fixed one, a parameter, then a wildcard. */
function segmentRank(segment: string): number {
    return ":*".indexOf(segment.charAt(0)) + 1;
}

/** Find the one view of a category, refusing two. */
function only(
    views: Readonly<Record<string, Pick<ViewDescription, "categories">>>,
    category: "main" | "home",
): string | undefined {
    // refuse two views of the category
    const found = Object.entries(views)
        .filter(([, view]) => view.categories.includes(category))
        .map(([name]) => name);
    if (found.length > 1) {
        throw PackageError.of(
            category === "main" ? "VIEW_MAIN_INVALID" : "VIEW_HOME_INVALID",
            `${category} view is invalid: views '${found.join(", ")}' are each ${category}`,
        );
    }

    return found[0];
}
