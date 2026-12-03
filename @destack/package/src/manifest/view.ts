import { schema, Text } from "@destack/schema";
import { Message } from "../definition/message.ts";
import { PackageId } from "../definition/package.ts";
import { PackagePath } from "../file/file.ts";
import { Sandbox } from "../definition/sandbox.ts";
import { PackageError } from "../error/index.ts";

/** The directory of a package's files published unchanged at its origin's root, as Vite's. */
export const PUBLIC_DIRECTORY = "public";

/** The roles a client opens a view in: the main view, a start view, or a command palette. */
const VIEW_CATEGORIES = ["main", "home", "command"] as const;

/** Who a view serves: a signed-in person, or anyone, signed in or not. */
const VIEW_AUDIENCES = ["person", "anyone"] as const;

/** The presentation priorities, the strongest first. */
const PRESENTATION_PRIORITIES = ["default", "option"] as const;

/** How strongly a view presents an object type: its default view, or one offered beside it. */
export const ViewPresentationPriority = Object.assign(schema.enum(PRESENTATION_PRIORITIES), {
    /** Compare two priorities, ordering the stronger first. */
    compare(left: ViewPresentationPriority, right: ViewPresentationPriority): number {
        return PRESENTATION_PRIORITIES.indexOf(left) - PRESENTATION_PRIORITIES.indexOf(right);
    },
});
/** How strongly a view presents an object type. */
export type ViewPresentationPriority = schema.Infer<typeof ViewPresentationPriority>;

/** An object type a view presents, as its declaration describes it. */
export const ViewPresentation = schema.object({
    /** The package declaring the object type. */
    packageId: PackageId,
    /** The object type. */
    type: schema.string().min(1),
    /** How strongly the view presents it. */
    priority: ViewPresentationPriority,
});
/** An object type a view presents, as its declaration describes it. */
export type ViewPresentation = schema.Infer<typeof ViewPresentation>;

/** Who a view serves: a signed-in person, whom its origin signs in first, or anyone. */
export const ViewAudience = schema.enum(VIEW_AUDIENCES);
/** Who a view serves. */
export type ViewAudience = schema.Infer<typeof ViewAudience>;

/** A role a client opens a view in, as Android's intent categories mark a home screen. */
export const ViewCategory = schema.enum(VIEW_CATEGORIES);
/** A role a client opens a view in. */
export type ViewCategory = schema.Infer<typeof ViewCategory>;

/** A location within a view, with its query, excluding another origin. */
export const ViewPath = schema.string().regex(/^\/(?:[^/\\\r\n][^\\\r\n]*)?$/u);
/** A location within a view. */
export type ViewPath = schema.Infer<typeof ViewPath>;

/** A titled place in a view, which hosts list as web app manifests list shortcuts. */
export const ViewLink = schema
    .object({
        /** The place's path below the view's root, such as `/?view=backlog`. */
        path: ViewPath,
        /** The place's title, as people read it in a sidebar. */
        title: Message,
    })
    .strict();
/** A titled place in a view. */
export type ViewLink = schema.Infer<typeof ViewLink>;

/** How a build's manifest says a view renders. */
const viewRender = schema.discriminatedUnion("mode", [
    schema.object({
        /** Rendered by the browser from the view's mount module. */
        mode: schema.literal("client"),
    }),
    schema.object({
        /** Prerendered at build into its pages directory, its pages hydrating in the browser. */
        mode: schema.literal("static"),
    }),
    schema.object({
        /** Rendered per request by the package's workload, as the visitor. */
        mode: schema.literal("server"),
        /** The export of the package's server output rendering the view. */
        entrypoint: PackagePath,
    }),
]);

/** How a view renders: in the browser, prerendered at build, or on the server per request. */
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
            /** How its pages hydrate: whole, or only their islands. */
            hydrate: schema.enum(["page", "islands"]),
        }),
        schema.object({
            /** Rendered per request on the server. */
            mode: schema.literal("server"),
        }),
    ]),
});
/** How a view renders. */
export type ViewRender = schema.Infer<typeof ViewRender>;

/** A view a browser output compiles, as manifests describe it. */
const viewDescription = schema
    .object({
        /** The emitted chunk mounting the view. */
        entrypoint: PackagePath,
        /** The stylesheets the view's pages link, in order. */
        stylesheets: schema.array(PackagePath),
        /** The browser features the view may use beyond the bare sandbox. */
        sandbox: Sandbox,
        /** The object types the view presents, so opening an object picks its view. */
        presents: schema.array(ViewPresentation),
        /** The object types the view opens, which its package's device stores. */
        opens: schema.array(ViewPresentation.pick({ packageId: true, type: true })),
        /** The roles clients open the view in. */
        categories: schema.array(ViewCategory),
        /** The view's places, in the order hosts list them. */
        links: schema.array(ViewLink),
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
    /** A view as its declaration describes it: name, presented types, packages and render mode. */
    declaration: viewDescription
        .pick({
            presents: true,
            opens: true,
            categories: true,
            links: true,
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

    /** Find the view the package's origin opens at its root, refusing two, none without one. */
    main(views: Readonly<Record<string, Pick<ViewDescription, "categories">>>): string | undefined {
        const mains = Object.entries(views)
            .filter(([, view]) => view.categories.includes("main"))
            .map(([name]) => name);
        if (mains.length > 1) {
            throw PackageError.of(
                "VIEW_MAIN_INVALID",
                `main view is invalid: views '${mains.join(", ")}' are each main`,
            );
        }

        return mains[0];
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
              readonly assets: string;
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
                    assets: ViewDescription.assets(output),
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

    /** Read the directory of the chunks a browser output's entries share. */
    chunks(output: { readonly directory: string }): string {
        return `${output.directory}/chunk`;
    },

    /** List view names by rank: views of no type first, then by strength and name. */
    rank(views: Readonly<Record<string, Pick<ViewDescription, "presents">>>): string[] {
        return Object.entries(views)
            .map(([name, view]) => ({ name, strength: strength(view) }))
            .toSorted(
                (left, right) =>
                    left.strength - right.strength || Text.compare(left.name, right.name),
            )
            .map((entry) => entry.name);
    },
});

/** A view a browser output compiles, as manifests describe it. */
export type ViewDescription = schema.Infer<typeof viewDescription>;

/** Rank a view by its strongest presentation, first when it presents no type. */
function strength(view: Pick<ViewDescription, "presents">): number {
    return view.presents.length === 0
        ? -1
        : Math.min(
              ...view.presents.map((presentation) =>
                  PRESENTATION_PRIORITIES.indexOf(presentation.priority),
              ),
          );
}
