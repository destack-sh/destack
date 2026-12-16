import { Ordinal, present, schema } from "@destack/schema";
import { PackageId } from "../definition/package.ts";
import { PackagePath } from "../file/file.ts";
import { Message } from "../definition/message.ts";
import { Sandbox } from "../definition/sandbox.ts";
import { PackageError } from "../error/index.ts";

/** The directory of a package's files published unchanged at its origin's root, as Vite's. */
export const PUBLIC_DIRECTORY = "public";

/** The roles a client opens a view in: main, start, or command palette. */
const VIEW_CATEGORIES = ["main", "home", "command"] as const;

/** The regions of a shell's workspace a view's panels sit in, around its tabs. */
const PANEL_REGIONS = ["start", "end"] as const;

/** Who a view serves: a signed-in person, or anyone, signed in or not. */
const VIEW_AUDIENCES = ["person", "anyone"] as const;

/** The screen priorities, the strongest first. */
const SCREEN_PRIORITIES = ["default", "option"] as const;

/** How strongly a view shows an object type: as its default screen, or as one offered beside it. */
export const ViewScreenPriority = Object.assign(schema.enum(SCREEN_PRIORITIES), {
    /** Compare two priorities, ordering the stronger first. */
    compare(left: ViewScreenPriority, right: ViewScreenPriority): number {
        return SCREEN_PRIORITIES.indexOf(left) - SCREEN_PRIORITIES.indexOf(right);
    },
});
/** How strongly a view shows an object type. */
export type ViewScreenPriority = schema.Infer<typeof ViewScreenPriority>;

/** The pattern of a screen's path: literal and `:name` segments, then maybe a last `*name` rest. */
const SCREEN_PATH_PATTERN =
    /^\/(?:(?:[a-z0-9][a-z0-9._~-]*|:[a-z][a-zA-Z0-9]*)(?:\/(?:[a-z0-9][a-z0-9._~-]*|:[a-z][a-zA-Z0-9]*))*(?:\/\*[a-z][a-zA-Z0-9]*)?|\*[a-z][a-zA-Z0-9]*)?$/u;

/** An object type a screen's parameter takes. */
export const ViewScreenObject = schema.object({
    /** The package declaring the object type. */
    packageId: PackageId,
    /** The object type. */
    type: schema.string().min(1),
});
/** An object type a screen's parameter takes. */
export type ViewScreenObject = schema.Infer<typeof ViewScreenObject>;

/** A view's screen: a path pattern below the view, its object parameters, and their priority. */
const viewScreen = schema.object({
    /** The path pattern, such as `/`, `/blog/:slug`, `/docs/*path` or `/:task`. */
    path: schema.string().regex(SCREEN_PATH_PATTERN),
    /** The object types of the parameters that take objects, by parameter. */
    objects: schema.record(schema.string(), ViewScreenObject),
    /** How strongly the view shows the objects. */
    priority: ViewScreenPriority,
});

/** A view's screen, as its declaration describes it. */
export const ViewScreen = Object.assign(viewScreen, {
    /** Read the parameters' texts of a path below the view, null when the pattern misses it. */
    match(screen: { readonly path: string }, path: string): Record<string, string> | null {
        // split both into segments, the root into none
        const patterns = segments(screen.path);
        const parts = segments(path);
        const parameters: Record<string, string> = {};

        // match each pattern segment, a rest taking every segment left
        for (const [index, pattern] of patterns.entries()) {
            const part = parts[index];
            if (pattern.startsWith("*")) {
                parameters[pattern.slice(1)] = parts.slice(index).map(decodeURIComponent).join("/");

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

    /** List the names of the pattern's parameters. */
    names(screen: { readonly path: string }): string[] {
        return segments(screen.path)
            .filter((pattern) => pattern.startsWith(":") || pattern.startsWith("*"))
            .map((pattern) => pattern.slice(1));
    },

    /** Write the path below the view that the pattern reads as the parameters' texts. */
    write(screen: { readonly path: string }, parameters: Readonly<Record<string, string>>): string {
        const parts = segments(screen.path).map((pattern) => {
            // fill a rest's segments and a parameter encoded, and keep a literal
            const name = pattern.slice(1);
            if (pattern.startsWith("*")) {
                const text = present(parameters[name], `the '${pattern}' of '${screen.path}'`);

                return text.split("/").map(encodeURIComponent).join("/");
            } else if (pattern.startsWith(":")) {
                const text = present(parameters[name], `the '${pattern}' of '${screen.path}'`);

                return encodeURIComponent(text);
            } else {
                return pattern;
            }
        });

        return `/${parts.filter((part) => part !== "").join("/")}`;
    },
});
/** A view's screen, as its declaration describes it. */
export type ViewScreen = schema.Infer<typeof ViewScreen>;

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
        /** The view's screens, so opening an object picks its view and screen. */
        screens: schema.array(ViewScreen),
        /** The view's panels, which a shell draws beside its tabs. */
        panels: schema.array(ViewPanel),
        /** The object types the view opens, which its package's device stores. */
        opens: schema.array(ViewScreenObject),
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
    /** A view as its declaration describes it: name, screens, packages and render mode. */
    declaration: viewDescription
        .pick({
            screens: true,
            panels: true,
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

    /** Report whether a view shows a path below it: its root, or one a screen matches. */
    shows(view: { readonly screens: readonly { readonly path: string }[] }, path: string): boolean {
        return (
            path === "/" || view.screens.some((screen) => ViewScreen.match(screen, path) !== null)
        );
    },

    /** Find the main view, refusing two. */
    main(views: Readonly<Record<string, Pick<ViewDescription, "categories">>>): string | undefined {
        return only(views, "main");
    },

    /** Find the shell view, refusing two. */
    home(views: Readonly<Record<string, Pick<ViewDescription, "categories">>>): string | undefined {
        return only(views, "home");
    },

    /** Write the path a view's screens sit below. */
    root(name: string, view: { readonly categories: readonly ViewCategory[] }): string {
        return view.categories.includes("main") ? "" : `/${name}`;
    },

    /** Read a path's view by its first segment. */
    read(
        views: Readonly<Record<string, Pick<ViewDescription, "categories">>>,
        pathname: string,
    ): { readonly view: string | undefined; readonly path: string } {
        // take a view by its name
        const [, segment = ""] = pathname.split("/");
        const found = Object.hasOwn(views, segment) ? views[segment] : undefined;
        if (found === undefined || found.categories.includes("main")) {
            return { view: undefined, path: pathname };
        }

        return { view: segment, path: pathname.slice(segment.length + 1) || "/" };
    },

    /** Refuse a main view whose screens collide with views. */
    validate(
        views: Readonly<Record<string, Pick<ViewDescription, "categories" | "screens">>>,
    ): void {
        // take the main view's screens
        const main = ViewDescription.main(views);
        const screens = main === undefined ? undefined : views[main]?.screens;
        if (main === undefined || screens === undefined) {
            return;
        }

        // refuse a main screen starting with a view's name
        const collision = screens.find(({ path }) => {
            const [, segment = ""] = path.split("/");

            return Object.hasOwn(views, segment);
        });
        if (collision !== undefined) {
            throw PackageError.of(
                "VIEW_MAIN_INVALID",
                `view '${main}' is invalid: its screen '${collision.path}' starts with a view's name`,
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
    rank(views: Readonly<Record<string, Pick<ViewDescription, "screens">>>): string[] {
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

/** Rank a view by its strongest screen of objects, first when it has none. */
function strength(view: Pick<ViewDescription, "screens">): number {
    const screens = view.screens.filter((screen) => Object.keys(screen.objects).length > 0);

    return screens.length === 0
        ? -1
        : Math.min(...screens.map((screen) => SCREEN_PRIORITIES.indexOf(screen.priority)));
}

/** Split a path below a view into its segments, the root into none, a trailing slash ignored. */
function segments(path: string): string[] {
    const trimmed = path.endsWith("/") ? path.slice(0, -1) : path;

    return trimmed === "" ? [] : trimmed.slice(1).split("/");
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
