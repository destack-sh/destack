import { GrantDeclaration } from "@destack/access";
import { account, space, user } from "@destack/account/object";
import { setting } from "@destack/setting/object";
import { DeclarationName, defineKind, ModuleMetadata, type PackageVersion } from "@destack/package";
import { type DeclarationKey, DeclarationReference } from "@destack/package/declare";
import { type ScenarioLayout } from "@destack/scenario";
import {
    type ViewAudience,
    type ViewCategory,
    ViewDescription,
    type ViewLink,
    type ViewPresentationPriority,
} from "@destack/package/manifest";
import {
    Action,
    ActionKeybinding,
    type ActionKeybindingDefinition,
    type ObjectType,
} from "@destack/object";
import { draft, type Package, RelationGraph } from "@destack/object";
import type { ObjectTypeReference } from "@destack/sync";
import type { ActionDeclaration } from "../palette/keybinding.ts";
import type { Component } from "solid-js";
import { Failure } from "@destack/error";
import { createComponent, isServer } from "../solid/component.ts";
import { Errored, Loading } from "../solid/flow.ts";
import { ViewState } from "./state.ts";
import type { Environment } from "@destack/environment";
import { ViewError } from "../error/error.ts";
import { Message } from "@destack/locale";
import { present, schema } from "@destack/schema";

/** The name of the workload a build derives to render its package's views as their visitors. */
export const VIEW_WORKLOAD = "view";

/** The export of a server output running its view workload. */
export const VIEW_EXPORT = `./workload/${VIEW_WORKLOAD}`;

/** What every page's runtime reads as its person, granted to each package with views. */
const PAGE_PERMISSIONS: GrantDeclaration = {
    user: {
        // read and write the person's settings and drafts, which every page keeps
        home: [
            setting.permission("read"),
            setting.permission("write"),
            draft.permission("read"),
            draft.permission("write"),
        ],
        // read the person's profile, whose language every page presents in
        universe: [user.permission("read")],
    },
};

/** A view as builds index its declaration: its package's description of it, and its title. */
export const ViewDeclaration = ViewDescription.declaration.extend({
    /** The view's title, as people read it in a sidebar or an editor. */
    title: Message,
});
/** A view as builds index its declaration. */
export type ViewDeclaration = schema.Infer<typeof ViewDeclaration>;

/** The view declaration kind, described as builds index a view's declaration. */
export const VIEW_KIND = defineKind({ name: "view", description: ViewDeclaration });

/** How a view renders: in the browser, prerendered at build, or per request on the server. */
export type ViewRender =
    | {
          /** Rendered by the browser from the view's mount module. */
          readonly mode: "client";
      }
    | {
          /** Prerendered at build, its pages hydrating in the browser. */
          readonly mode: "static";
          /** The site's public origin, for absolute URLs in the sitemap, the feed and links. */
          readonly origin: string;
          /** How its pages hydrate: whole by default, or only their `islands/` components. */
          readonly hydrate?: "page" | "islands";
          /** Load the page shell wrapping the component, the view runtime's when absent. */
          readonly document?: () => Promise<{ readonly default: Component }>;
          /** Load the module of its paths, not-found path and endpoints, on the server. */
          readonly pages: () => Promise<StaticSite>;
      }
    | {
          /** Rendered per request by the package's workload, as the visitor. */
          readonly mode: "server";
      };

/** A static view's site: its paths, its not-found page and its endpoints. */
export interface StaticSite {
    /** The paths prerendered below the view's base. */
    readonly paths: readonly string[];
    /** The path rendering the not-found page, published as 404.html, none when absent. */
    readonly notFound?: string;
    /** The files published beside the pages, each answering its path's request. */
    readonly endpoints?: Readonly<Record<string, Endpoint>>;
}

/** Answer a request for one of a static view's files, such as its sitemap. */
export type Endpoint = (context: EndpointContext) => Response | Promise<Response>;

/** What an endpoint answers with: the request, the site's origin and the environment it runs in. */
export interface EndpointContext {
    /** The request. */
    readonly request: Request;
    /** The site's public origin. */
    readonly origin: string;
    /** The environment the endpoint runs in. */
    readonly environment: Environment;
}

/** A view as its package defines it. */
export interface ViewDefinition {
    /** The name, unique among the package's views. */
    readonly name: string;
    /** The view's name as people read it, such as in a window's title or a launcher. */
    readonly title: Message;
    /** The object types the view reads and changes, wherever its context opens them. */
    readonly objects?: readonly ObjectType[];
    /** The object types the view presents, and how strongly. */
    readonly presents?: readonly Presentation[];
    /** The roles clients open the view in, such as a person's start view. */
    readonly categories?: readonly ViewCategory[];
    /** The view's places, which hosts list in their navigation, such as its saved filters. */
    readonly links?: readonly ViewLink[];
    /** The keys the view binds to its package's actions, by action name, over each action's own. */
    readonly keys?: Readonly<Record<string, ActionKeybindingDefinition>>;
    /** Who the view serves: a signed-in person by default, or anyone. */
    readonly audience?: ViewAudience;
    /** The packages the view calls as its user, such as observability. */
    readonly packages?: readonly Package[];
    /** Load the module whose default export is the root component. */
    readonly component: () => Promise<{ readonly default: Component }>;
    /** Load the component drawn while the view's code or data is pending, else the runtime's. */
    readonly loading?: () => Promise<{ readonly default: Component }>;
    /** Load the component drawn with the failure when the view fails, else the runtime's. */
    readonly error?: () => Promise<{ readonly default: Component<ErrorFallbackProperties> }>;
    /** How the view renders, in the browser when absent. */
    readonly render?: ViewRender;
}

/** What a view's error part draws with: how the view failed, and a way to try again. */
export interface ErrorFallbackProperties {
    /** How the view failed. */
    readonly failure: Failure;
    /** Draw the view again. */
    readonly retry: () => void;
}

/** The runtime's parts a view draws where it declares none of its own. */
export interface ViewFallbacks {
    /** The part drawn while the view's code or data is pending. */
    readonly loading: Component;
    /** The part drawn when the view fails. */
    readonly error: Component<ErrorFallbackProperties>;
}

/** An object type a view presents: the one it opens by default, or one offered beside it. */
export interface Presentation {
    /** The presented object type, among the view's objects. */
    readonly object: ObjectType;
    /** How strongly the view presents it. */
    readonly priority: ViewPresentationPriority;
}

/** A view a package declares, acting under its user's grant to the package's installation. */
export class View {
    /** The declaring package. */
    readonly package: PackageVersion;
    /** The name. */
    readonly name: string;
    /** The title, as people read it. */
    readonly title: Message;
    /** The object types the view reads and changes, wherever its context opens them. */
    readonly objects: readonly ObjectType[];
    /** The object types the view presents. */
    readonly presents: readonly Presentation[];
    /** The roles clients open the view in. */
    readonly categories: readonly ViewCategory[];
    /** The view's places, in the order hosts list them. */
    readonly links: readonly ViewLink[];
    /** The keys the view binds to its package's actions, by declaration key. */
    readonly keys: Readonly<Record<DeclarationKey, ActionKeybinding>>;
    /** Who the view serves. */
    readonly audience: ViewAudience;
    /** The packages the view calls as its user. */
    readonly packages: readonly Package[];
    /** Load the module whose default export is the root component. */
    readonly component: ViewDefinition["component"];
    /** Load the component drawn while the view's code or data is pending, else the runtime's. */
    readonly loading: ViewDefinition["loading"];
    /** Load the component drawn when the view fails, else the runtime's. */
    readonly error: ViewDefinition["error"];
    /** How the view renders. */
    readonly render: ViewRender;
    /** Where a host puts the view: across the whole page, as a page is. */
    readonly layout: ScenarioLayout = "fullscreen";

    /** Create a view from its package and definition. */
    constructor(owner: PackageVersion, definition: ViewDefinition) {
        // copy the package and the definition
        this.package = owner;
        this.name = definition.name;
        this.title = definition.title;
        this.objects = definition.objects ?? [];
        this.presents = definition.presents ?? [];
        this.categories = definition.categories ?? [];
        this.links = definition.links ?? [];
        this.keys = Object.fromEntries(
            Object.entries(definition.keys ?? {}).map(([name, keys]) => [
                DeclarationReference.key({
                    packageId: owner.id,
                    name: DeclarationName.parse(name),
                }),
                ActionKeybinding.of(keys),
            ]),
        );
        this.audience = definition.audience ?? "person";
        this.packages = definition.packages ?? [];
        this.component = definition.component;
        this.loading = definition.loading;
        this.error = definition.error;
        this.render = definition.render ?? { mode: "client" };
    }

    /** Load the view's root: its component inside its error and loading parts. */
    async load(fallbacks: ViewFallbacks): Promise<Component> {
        // load the three parts together, the runtime's where the view declares none
        const [shown, waiting, failing] = await Promise.all([
            this.component(),
            this.loading?.() ?? { default: fallbacks.loading },
            this.error?.() ?? { default: fallbacks.error },
        ]);

        // draw the component inside its failure and wait parts, the view's own where it has them
        return () =>
            createComponent(Errored, {
                fallback: (error: () => unknown, reset: () => void) =>
                    createComponent(failing.default, { failure: fail(error()), retry: reset }),
                get children() {
                    return createComponent(Loading, {
                        get fallback() {
                            return createComponent(waiting.default, {});
                        },
                        get children() {
                            return createComponent(shown.default, {});
                        },
                    });
                },
            });
    }

    /** What the page runtime reads as the person: their settings and their profile's language. */
    get permissions(): GrantDeclaration {
        return PAGE_PERMISSIONS;
    }

    /** List the object types the view opens in scopes of a type, with those living anywhere. */
    opens(lives: ObjectType): readonly ObjectType[] {
        return this.objects.filter((object) => object.livesInType(lives));
    }

    /** Find an object type the view opens, absent for one it does not. */
    object({ packageId, type }: ObjectTypeReference): ObjectType | undefined {
        return this.objects.find((each) => each.package.id === packageId && each.name === type);
    }

    /** List the actions with a keybinding on the types the view opens. */
    shortcuts(): Action[] {
        return this.objects.flatMap((object) => object.shortcuts());
    }

    /** Bind a declared action to the types the view opens, absent where it calls others. */
    action({ name, description }: ActionDeclaration): Action | undefined {
        // require the type it calls and every type its inputs take
        const types = [
            description.call,
            ...(description.call?.inputs.flatMap(({ types: each = [] }) =>
                each === "any" ? [] : each,
            ) ?? []),
        ];
        const isOpened = types.every(
            (type) => type === undefined || this.object(type) !== undefined,
        );

        return isOpened
            ? Action.of(name, description, (type) =>
                  present(this.object(type), `the type ${type.type}`),
              )
            : undefined;
    }
}

/** Declare a view. */
export function defineView(definition: ViewDefinition, module?: ModuleMetadata): View {
    // stamp the declaring package and validate the name
    const owner = ModuleMetadata.require(module, "defineView").package;
    DeclarationName.parse(definition.name);

    // require each presented object type to be one the view opens
    const opened = definition.objects ?? [];
    const unpresentable = (definition.presents ?? []).find(
        ({ object }) => !opened.some((each) => each.same(object)),
    );
    if (unpresentable !== undefined) {
        throw ViewError.of(
            "TYPE_INVALID",
            `view '${definition.name}' is invalid: presents ${unpresentable.object.name} but does not open ${unpresentable.object.name} objects`,
        );
    }

    // require the types of each scope to relate whatever their rollups count, as the page's clients relate them
    const view = new View(owner, definition);
    for (const lives of [space, account]) {
        const missing = new RelationGraph(view.opens(lives)).missingRollup();
        if (missing !== undefined) {
            throw ViewError.of(
                "TYPE_INVALID",
                `view '${definition.name}' is invalid: ${missing.object.name} counts '${missing.rollup}' over '${missing.relation}', which none of its objects relates`,
            );
        }
    }

    return view;
}

/** The module each view's page starts from, which the view build generates. */
export const ViewEntry = {
    /** The prefix of the generated modules rendering each view. */
    prefix: "virtual:@destack/view/view/",

    /** Read the generated module a view's page starts from, by the view's name. */
    module(name: string): string {
        return `${ViewEntry.prefix}${name}`;
    },
};

/** Read a view's failure, reporting an unexpected one in a browser. */
function fail(error: unknown): Failure {
    // report an unexpected failure in a browser, as a server's stream reports its own
    const failure = Failure.of(error);
    if (!isServer && ViewState.of(failure) === "failed") {
        globalThis.reportError(error);
    }

    return failure;
}
