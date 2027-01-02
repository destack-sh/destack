import { GrantDeclaration } from "@destack/access";
import { account, space } from "@destack/account/object";
import { NORMAL_PERMISSIONS } from "@destack/account/authentication";
import { setting } from "@destack/setting/object";
import { DeclarationName, defineKind, ModuleMetadata, type PackageVersion } from "@destack/package";
import { DeclarationKey, DeclarationReference } from "@destack/package/declare";
import {
    type PanelRegion,
    type ViewAudience,
    type ViewCategory,
    ViewDescription,
    ViewRoute,
    type ViewRoutePriority,
    type ViewRouteSearch,
} from "@destack/package/manifest";
import {
    type CamelCase,
    Casing,
    Action,
    ActionDescription,
    Keybinding,
    type Layout,
    ObjectType,
    cover,
    revision,
    screen,
} from "@destack/object";
import {
    draft,
    type Package,
    type PackageErrors,
    QueryPhase,
    RelationGraph,
} from "@destack/object";
import { ObjectReference, type ObjectTypeReference } from "@destack/sync";
import type { ActionDeclaration } from "../palette/declaration.ts";
import type { Component } from "solid-js";
import { Failure } from "@destack/error";
import type { Environment } from "@destack/environment";
import { ViewError } from "../error/error.ts";
import type { ContextScope } from "./context.ts";
import { type LazyComponent, lazyModule } from "./lazy.ts";
import type { Widget } from "./widget.ts";
import { argument, type Localization, Message, select, Shortcut, t } from "@destack/locale";
import {
    canonicalize,
    type JsonObject,
    JsonValue,
    PlainDate,
    present,
    schema,
} from "@destack/schema";

/** The grant's installation. */
const OWN_INSTALLATION = { placeholder: "installation" };

/** The grant's package. */
const OWN_PACKAGE = { placeholder: "package" };

/** What every page's runtime reads as its person, granted to each package with views. */
const PAGE_PERMISSIONS: GrantDeclaration = {
    user: {
        // read settings, and write own settings and drafts
        home: [
            ...NORMAL_PERMISSIONS.home,
            { permission: setting.permission("write"), where: { "package-id": OWN_PACKAGE } },
            { permission: setting.permission("write"), where: { installation: OWN_INSTALLATION } },
            { permission: draft.permission("read"), where: { installation: OWN_INSTALLATION } },
            { permission: draft.permission("write"), where: { installation: OWN_INSTALLATION } },
        ],
        // read the person's profile, whose language every page presents in
        universe: [...NORMAL_PERMISSIONS.universe],
    },
};

/** A view as builds index its declaration: its package's description of it, and its title. */
export const ViewDeclaration = ViewDescription.declaration.extend({
    /** The view's title, as people read it in a sidebar or an editor. */
    title: Message,
    /** The actions the view runs without a selection, described for menus outside the view. */
    actions: schema.array(ActionDescription),
    /** The keys the view binds to actions, by the action's declaration key. */
    keys: schema.record(DeclarationKey, schema.array(Keybinding).readonly()).readonly(),
});
/** A view as builds index its declaration. */
export type ViewDeclaration = schema.Infer<typeof ViewDeclaration>;

/** The view declaration kind, described as builds index a view's declaration. */
export const VIEW_KIND = defineKind({ name: "view", description: ViewDeclaration });

/** How a view renders: in the browser, or prerendered at build. */
export type ViewRender =
    | {
          /** Rendered by the browser from the view's mount module. */
          readonly mode: "client";
      }
    | {
          /** Prerendered at build, only its `islands/` components hydrate. */
          readonly mode: "static";
          /** The site's public origin, for absolute URLs in the sitemap, the feed and links. */
          readonly origin: string;
          /** Load the page shell wrapping the component, the view runtime's when absent. */
          readonly document?: () => Promise<{ readonly default: Component }>;
          /** Load the module of its paths, not-found path and endpoints, on the server. */
          readonly pages: () => Promise<Site>;
      };

/** A static view's site: its paths, its not-found page and its endpoints. */
export interface Site {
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

/** A key that runs an action with some input values, where the action is available. */
export interface ViewKeybinding {
    /** The key combination, such as `c` or `mod+k`. */
    readonly key: Shortcut;
    /** The action it runs. */
    readonly action: Action;
    /** The input values it runs the action with, none by default. */
    readonly input?: JsonObject;
}

/** A view as its package defines it, with the schema of its own state. */
export interface ViewDefinition<State extends schema.Object = schema.Object> {
    /** The name, unique among the package's views. */
    readonly name: string;
    /** The view's name as people read it, such as in a window's title or a launcher. */
    readonly title: Message;
    /** The object types the view reads and changes, wherever its context opens them. */
    readonly objects?: readonly ObjectType[];
    /** The view's routes, the first matching a path showing it. */
    readonly routes?: readonly Route[];
    /** The view's panels, which a shell draws beside its tabs. */
    readonly panels?: readonly PanelDefinition[];
    /** The covers the view draws for its objects, over the standard one of their type. */
    readonly covers?: readonly ViewCover[];
    /** The widgets the view draws, which people place on screens. */
    readonly widgets?: readonly Widget[];
    /** The view's own state, which its address's query writes. */
    readonly state?: State;
    /** The roles clients open the view in, such as a person's start view. */
    readonly categories?: readonly ViewCategory[];
    /** The view's own actions. */
    readonly actions?: readonly Action[];
    /** The keys that run actions, over each action's own; a key bound twice runs the nearest. */
    readonly keybindings?: readonly ViewKeybinding[];
    /** Who the view serves: a signed-in person by default, or anyone. */
    readonly audience?: ViewAudience;
    /** The packages the view calls as its user, such as observability. */
    readonly packages?: readonly Package[];
    /** Load the module whose default export is the root component. */
    readonly component: () => Promise<{ readonly default: Component }>;
    /** How the view renders, in the browser when absent. */
    readonly render?: ViewRender;
}

/** How a view declares a panel. */
export interface PanelDefinition {
    /** The name, unique among the view's panels. */
    readonly name: string;
    /** The title, as people and screen readers read it on the panel's frame. */
    readonly title: Message;
    /** The region the panel sits in. */
    readonly region: PanelRegion;
    /** Load the module whose default export draws the panel. */
    readonly component: () => Promise<{ readonly default: Component }>;
}

/** A panel a shell draws beside the view's tabs. */
export class Panel {
    /** The name, unique among the view's panels. */
    readonly name: string;
    /** The title, as people and screen readers read it on the panel's frame. */
    readonly title: Message;
    /** The region the panel sits in. */
    readonly region: PanelRegion;
    /** The component, loaded as it first draws. */
    readonly component: LazyComponent;

    /** Create a panel from its definition. */
    constructor(definition: PanelDefinition) {
        // copy the definition
        this.name = definition.name;
        this.title = definition.title;
        this.region = definition.region;
        this.component = lazyModule(definition.component);
    }
}

/** What a view draws a cover with. */
export interface ViewCoverProperties {
    /** The object. */
    readonly reference: ObjectReference;
}

/** A cover a view draws for the objects of a type. */
export interface ViewCover {
    /** The type. */
    readonly type: ObjectType;
    /** The component, loaded as it first draws. */
    readonly component: LazyComponent<ViewCoverProperties>;
}

/** Declare how a view draws the cover of a type's objects. */
export function defineCover(
    type: ObjectType,
    component: () => Promise<{ readonly default: Component<ViewCoverProperties> }>,
): ViewCover {
    // refuse a type that cannot store one, or tell when it changed
    const types = ObjectType.compose([type, cover, revision]);
    const lacking = [cover, revision].find((each) => each.parents(types).length === 0);
    if (lacking !== undefined) {
        throw new TypeError(
            `cover of '${type.name}' is invalid: it cannot have '${lacking.plural}'`,
        );
    }

    return { type, component: lazyModule(component) };
}

/** The properties of a view's error part. */
export interface ViewErroredProperties {
    /** How the view failed. */
    readonly failure: Failure;
    /** Draw the view again, null for a failure that recovers by itself. */
    readonly retry: (() => void) | null;
}

/** The parameters of a route's path: a schema reads a text parameter, an object type an object. */
export type RouteParameters = Readonly<Record<string, schema.Schema | ObjectType>>;

/** The values of a route's parameters: an object type's as a reference, a schema's as it reads. */
export type RouteValues<Declared extends RouteParameters> = {
    readonly [Name in keyof Declared]: Declared[Name] extends ObjectType
        ? ObjectReference
        : Declared[Name] extends schema.Schema
          ? schema.Output<Declared[Name]>
          : never;
};

/** An object a route's parameter takes: a reference, or a row whose key its address writes. */
export const RouteObject = schema.looseObject({
    /** The object's scope. */
    scope: schema.string().min(1),
    /** The object's identifier. */
    id: schema.string().min(1),
});
/** An object a route's parameter takes. */
export type RouteObject = schema.Infer<typeof RouteObject>;

/** The arguments of a route's parameters: an object for an object type, else its value. */
export type RouteArguments<Declared extends RouteParameters> = {
    readonly [Name in keyof Declared]: Declared[Name] extends ObjectType
        ? RouteObject
        : Declared[Name] extends schema.Schema
          ? schema.Output<Declared[Name]>
          : never;
};

/** The names of the parameters of a path pattern, such as `slug` of `/blog/:slug`. */
export type PathParameters<Path extends string> =
    Path extends `${string}:${infer Name}/${infer Rest}`
        ? Name | PathParameters<`/${Rest}`>
        : Path extends `${string}:${infer Name}`
          ? Name
          : Path extends `${string}*${infer Name}`
            ? Name
            : never;

/** Load the module whose default export shows a route's parameters. */
type RouteComponent<Declared extends RouteParameters> = () => Promise<{
    readonly default: Component<RouteProperties<Declared>>;
}>;

/** A route as a view defines it: its parameters' schemas or types, priority and component. */
export type RouteDefinition<Path extends string, Declared extends RouteParameters> = {
    /** How strongly the view shows the route's objects, as its default route by default. */
    readonly priority?: ViewRoutePriority;
    /** Who reads the search, the view by default. */
    readonly search?: ViewRouteSearch;
    /** Load the module whose default export shows the route's parameters. */
    readonly component: RouteComponent<NoInfer<Declared>>;
} & ([PathParameters<Path>] extends [never]
    ? { readonly parameters?: Record<string, never> }
    : {
          readonly parameters: Declared & Record<PathParameters<Path>, schema.Schema | ObjectType>;
      }) &
    ([Extract<Declared[keyof Declared], { readonly controllers: unknown }>] extends [never]
        ? RouteTitle
        : { readonly collection?: ObjectType; readonly title?: never });

/** How a route without an object is titled: by its own title, else by the type it lists. */
type RouteTitle =
    | {
          /** The object type the route lists, where trails of its objects start. */
          readonly collection: ObjectType;
          /** The title, as people read it, by default the listed type's plural. */
          readonly title?: Message;
      }
    | {
          /** No listed type. */
          readonly collection?: never;
          /** The title, as people read it in a tab or a window's title. */
          readonly title: Message;
      };

/** What a route shows. */
export interface RouteProperties<Declared extends RouteParameters = RouteParameters> {
    /** The values of its parameters. */
    readonly parameters: RouteValues<Declared>;
}

/** A route of a view: a path pattern below it, its parameters, and the component showing them. */
export class Route<Declared extends RouteParameters = RouteParameters> {
    /** The path pattern, such as `/`, `/blog/:slug`, `/docs/*path` or `/:task`. */
    readonly path: string;
    /** Who reads the search. */
    readonly search: ViewRouteSearch;
    /** The schema or object type of each parameter. */
    readonly parameters: Declared;
    /** How strongly the view shows the route's objects. */
    readonly priority: ViewRoutePriority;
    /** The object type the route lists, null for a route listing none. */
    readonly collection: ObjectType | null;
    /** The declared title, null for a route its object or its listed type titles. */
    readonly #title: Message | null;
    /** The component, loaded as it first draws. */
    readonly component: LazyComponent<never>;

    /** Create a route from its declaration and component. */
    constructor(
        path: string,
        search: ViewRouteSearch,
        parameters: Declared,
        priority: ViewRoutePriority,
        collection: ObjectType | null,
        title: Message | null,
        component: RouteComponent<Declared>,
    ) {
        // copy the definition
        this.path = path;
        this.search = search;
        this.parameters = parameters;
        this.priority = priority;
        this.collection = collection;
        this.#title = title;
        this.component = lazyModule<never>(component);
    }

    /** Title the route without an object: its own, else its layout's, else its type's plural. */
    title(localization: Localization, query: ViewQuery, layout?: Layout["title"]): string {
        // render its own title, which may select on the address's query, else the layout's
        const title = this.#title ?? layout;
        if (title !== undefined) {
            return localization.render(title, { phase: query.phase ?? "" });
        }

        // read the listed type's plural title, as a sidebar lists it
        const collection = present(this.collection, `the type that route '${this.path}' lists`);

        return localization.capitalize(
            localization.render(collection.declared.title, { count: 2 }),
        );
    }

    /** The types of the objects the route shows, by its parameters. */
    get types(): readonly ObjectType[] {
        return Object.values(this.parameters).filter(
            (parameter): parameter is ObjectType => parameter instanceof ObjectType,
        );
    }

    /** Find the type the route creates: the one it lists, else a listed one it opens. */
    creation(view: View): ObjectType | undefined {
        return this.collection ?? this.types.find((type) => view.listing(type) !== undefined);
    }

    /** Find the parameter taking one object of a type, absent where the route takes none. */
    parameter(type: ObjectType): string | undefined {
        // take the route's only parameter, where that one takes the type's objects
        const names = Object.keys(this.parameters);
        const [name] = names;
        const parameter = name === undefined ? undefined : this.parameters[name];

        return names.length === 1 && parameter instanceof ObjectType && parameter.same(type)
            ? name
            : undefined;
    }

    /** Describe the route as manifests do: its path, object parameters' types and priority. */
    describe(): ViewRoute {
        // list the object types of the parameters taking objects
        const objects = Object.entries(this.parameters).flatMap(([name, parameter]) =>
            parameter instanceof ObjectType
                ? [[name, { packageId: parameter.package.id, type: parameter.name }] as const]
                : [],
        );

        return {
            path: this.path,
            search: this.search,
            objects: Object.fromEntries(objects),
            priority: this.priority,
            collection:
                this.collection === null
                    ? null
                    : { packageId: this.collection.package.id, type: this.collection.name },
            title: this.#title,
        };
    }

    /** Read a path's texts, null where the pattern or a parameter refuses it. */
    match(path: string): Readonly<Record<string, string>> | null {
        // read the pattern
        const texts = ViewRoute.match(this, path);
        if (texts === null) {
            return null;
        }

        // read each parameter's value
        const isRead = Object.entries(this.parameters).every(
            ([name, parameter]) =>
                parameter instanceof ObjectType ||
                Route.#value(parameter, present(texts[name], `the text '${name}'`)) !== undefined,
        );

        return isRead ? texts : null;
    }

    /** Read a text as a schema's value, directly or as JSON. */
    static #value(parameter: schema.Schema, text: string): unknown {
        // take the text itself, else its JSON
        const itself = parameter.safeParse(text);
        if (itself.success) {
            return itself.data;
        }
        const json = JsonValue.parse(text);

        return json === undefined ? undefined : parameter.safeParse(json).data;
    }

    /** Read the parameters from a path's texts, null for an object of another type. */
    read(
        texts: Readonly<Record<string, string>>,
        objects: Readonly<Record<string, ObjectReference>>,
    ): Readonly<Record<string, unknown>> | null {
        // take each object parameter's reference of its type, missing the path without one
        const values: Record<string, unknown> = {};
        for (const [name, parameter] of Object.entries(this.parameters)) {
            const text = present(texts[name], `the parameter '${name}' of '${this.path}'`);
            if (parameter instanceof ObjectType) {
                const object = objects[name];
                if (object === undefined || !parameter.isTypeOf(object)) {
                    return null;
                }
                values[name] = object;
            }
            // read a text as itself where the schema takes it, else as JSON
            else {
                values[name] = present(
                    Route.#value(parameter, text),
                    `the parameter '${name}' of '${this.path}'`,
                );
            }
        }

        return values;
    }

    /** Write the arguments as path texts: an object's address, a text itself, else JSON. */
    texts(values: Readonly<Record<string, unknown>>): Record<string, string> {
        return Object.fromEntries(
            Object.entries(values).map(([name, value]) => {
                // write the address of an object
                const parameter = this.parameters[name];
                if (parameter instanceof ObjectType) {
                    return [name, parameter.address.write(RouteObject.parse(value))];
                }
                // write a text as itself
                else if (typeof value === "string") {
                    return [name, value];
                }
                // write any other value as JSON
                else {
                    return [name, JSON.stringify(value)];
                }
            }),
        );
    }

    /** Write its path below its view at the arguments, for a link from another view. */
    write(values: RouteArguments<Declared>): string {
        return ViewRoute.write(this, this.texts(values));
    }

    /** Reference the objects among the arguments, by parameter. */
    objects(values: Readonly<Record<string, unknown>>): Record<string, ObjectReference> {
        return Object.fromEntries(
            Object.entries(values).flatMap(([name, value]) => {
                // reference an object argument by its type, and skip the others
                const parameter = this.parameters[name];
                if (!(parameter instanceof ObjectType)) {
                    return [];
                }
                const { scope, id } = RouteObject.parse(value);

                return [[name, parameter.reference(scope, id)]];
            }),
        );
    }
}

/** Declare a route of a view: a path pattern below the view, its parameters and its component. */
export function defineRoute<
    const Path extends `/${string}`,
    const Declared extends RouteParameters = {},
>(path: Path, definition: RouteDefinition<Path, Declared>): Route<NoInfer<Declared>> {
    // require the pattern's parameters and the declared ones to be the same
    ViewRoute.shape.path.parse(path);
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a path without parameters declares the empty parameters
    const parameters = (definition.parameters ?? {}) as Declared;
    const named = ViewRoute.names({ path }).toSorted();
    const declared = Object.keys(parameters).toSorted();
    if (named.join() !== declared.join()) {
        throw ViewError.of(
            "ROUTE_INVALID",
            `route '${path}' is invalid: has parameters '${named.join(", ")}' but declares '${declared.join(", ")}'`,
        );
    }

    // require a title of a route without an object or a listed type to title it
    const collection = definition.collection ?? null;
    const title = definition.title ?? null;
    const isObject = Object.values(parameters).some((parameter) => parameter instanceof ObjectType);
    if (!isObject && collection === null && title === null) {
        throw ViewError.of(
            "ROUTE_INVALID",
            `route '${path}' is invalid: shows no object and lists no type, so it needs a title`,
        );
    }

    return new Route(
        path,
        definition.search ?? "view",
        parameters,
        definition.priority ?? "default",
        collection,
        title,
        definition.component,
    );
}

/** The parameters of a type's object route: the object, under the type's name in camel case. */
type ObjectParameters<Type extends ObjectType> = Readonly<Record<CamelCase<Type["name"]>, Type>>;

/** The components of a type's routes: the list of its objects, an object's page, or both. */
export type RoutesDefinition<Type extends ObjectType> =
    | {
          /** The path of the list, `/` for the type the app is about, by default its plural. */
          readonly path?: `/${string}`;
          /** The list's title in place of its layout's, by default that or the type's plural. */
          readonly title?: Message;
          /** Load the list of the type's objects. */
          readonly list: RouteComponent<{}>;
          /** Load the page of one object. */
          readonly object?: RouteComponent<ObjectParameters<Type>>;
      }
    | {
          /** The path the objects are below, by default the type's plural. */
          readonly path?: `/${string}`;
          /** No title without a list. */
          readonly title?: never;
          /** No list of the type's objects. */
          readonly list?: never;
          /** Load the page of one object. */
          readonly object: RouteComponent<ObjectParameters<Type>>;
      };

/** A type's routes: the list at its plural, an object's page below it by its key. */
export type Routes<Type extends ObjectType, Definition extends RoutesDefinition<Type>> = {
    readonly [Key in keyof Definition as Exclude<Key, "title" | "path">]: Key extends "list"
        ? Route<{}>
        : Route<ObjectParameters<Type>>;
};

/** The path of the route listing a view's objects in a lifecycle phase. */
const PHASES_PATH = "/phases";

/** The title of the route of a lifecycle phase, by the phase the address shows. */
const PHASES_TITLE = t.context("title")`${select(argument("phase"), {
    trashed: "Trash",
    archived: "Archive",
    template: "Templates",
    other: "Phases",
})}`;

/** Declare the route listing a view's objects in the lifecycle phase its address picks. */
export function definePhaseRoute(component: RouteComponent<{}>): Route<{}> {
    return new Route(PHASES_PATH, "view", {}, "default", null, PHASES_TITLE, component);
}

/** Declare the route of the screens that a space has in the view's app. */
export function defineScreenRoute(
    component: RouteComponent<{ readonly screen: typeof screen }>,
): Route<{ readonly screen: typeof screen }> {
    return defineRoutes(screen, { object: component }).object;
}

/** Declare a type's routes: its list, such as `/projects`, and `/projects/:project` below. */
export function defineRoutes<
    Type extends ObjectType,
    const Definition extends RoutesDefinition<Type>,
>(type: Type, definition: Definition): Routes<Type, Definition> {
    // list the type's objects at the path, its plural by default
    const path = definition.path ?? (`/${Casing.kebab(type.plural)}` as const);
    const list =
        definition.list === undefined
            ? {}
            : {
                  list: defineRoute(path, {
                      collection: type,
                      ...(definition.title === undefined ? {} : { title: definition.title }),
                      component: definition.list,
                  }),
              };

    // show one object below the list, under the type's name
    const name = Casing.camel(type.name);
    const below: `/${string}` = `${path === "/" ? "" : path}/:${name}`;
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the record has the one key the type's name types
    const parameters = { [name]: type } as ObjectParameters<Type>;
    const object =
        definition.object === undefined
            ? {}
            : {
                  object: new Route(
                      below,
                      "view",
                      parameters,
                      "default",
                      null,
                      null,
                      definition.object,
                  ),
              };

    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the keys follow the definition's
    return { ...list, ...object } as Routes<Type, Definition>;
}

/** The schema of the state every view's address keeps in its query, beside the view's own. */
const viewQuery = schema.object({
    /** The name of the layout of the list a route shows, its type's first when absent. */
    layout: schema.string().min(1).exactOptional(),
    /** The filter of the list, such as `status:open launch`. */
    filter: schema.string().min(1).exactOptional(),
    /** The lifecycle phase whose objects alone the list shows, the live ones when absent. */
    phase: QueryPhase.exactOptional(),
    /** The day the calendar of the list shows, today when absent. */
    day: PlainDate.exactOptional(),
    /** The version of the object its history shows, closed when absent. */
    version: schema.string().min(1).exactOptional(),
    /** The path of the object beside the page, such as `/threads/hello`, none when absent. */
    peek: schema.string().min(1).exactOptional(),
});

/** The state every view's address keeps in its query, beside the view's own. */
export const ViewQuery = Object.assign(viewQuery, {
    /** Read the state from a query's texts, leaving its other keys to their owners. */
    read(texts: Readonly<Record<string, string>>): ViewQuery {
        // take each key the schema declares that the query has
        const keys = Object.keys(viewQuery.shape).filter((key) => texts[key] !== undefined);

        return viewQuery.parse(Object.fromEntries(keys.map((key) => [key, texts[key]])));
    },

    /** Write the state as a query's texts, leaving out its absent values. */
    write(query: ViewQueryChange): Record<string, string> {
        return Object.fromEntries(
            Object.entries(query).filter(
                (entry): entry is [string, string] => entry[1] !== undefined,
            ),
        );
    },
});
/** The state every view's address keeps in its query, beside the view's own. */
export type ViewQuery = schema.Output<typeof viewQuery>;

/** A change to the state in a view's query, each key given as undefined cleared. */
export type ViewQueryChange = { readonly [Key in keyof ViewQuery]?: ViewQuery[Key] | undefined };

/** Where a view opens: a path below it and some of its own state. */
export type ViewProperties<State extends schema.Object> = schema.Output<View<State>["properties"]>;

/** A route of a view showing an object, with the object as its parameter. */
export interface ViewObjectDestination {
    /** The route. */
    readonly route: Route<Readonly<Record<string, ObjectType>>>;
    /** The object, as the parameter taking it. */
    readonly parameters: Readonly<Record<string, RouteObject>>;
}

/** A view a package declares, acting under its user's grant to the package's installation. */
export class View<State extends schema.Object = schema.Object> {
    /** The declaring package. */
    readonly package: PackageVersion;
    /** The name. */
    readonly name: string;
    /** The title, as people read it. */
    readonly title: Message;
    /** The object types the view reads and changes, wherever its context opens them. */
    readonly objects: readonly ObjectType[];
    /** The view's routes, fixed paths first. */
    readonly routes: readonly Route[];
    /** The view's panels, which a shell draws beside its tabs. */
    readonly panels: readonly Panel[];
    /** The covers the view draws for its objects. */
    readonly covers: readonly ViewCover[];
    /** The widgets the view draws. */
    readonly widgets: readonly Widget[];
    /** The schema of the view's own state. */
    readonly state: State;
    /** The roles clients open the view in. */
    readonly categories: readonly ViewCategory[];
    /** The actions the view offers beside its types' setters, its routes' creations first. */
    readonly actions: readonly Action[];
    /** The actions the view binds keys to. */
    readonly #keyed: readonly Action[];
    /** The keys the view binds to actions, by the action's declaration key. */
    readonly keys: Readonly<Record<DeclarationKey, readonly Keybinding[]>>;
    /** Who the view serves. */
    readonly audience: ViewAudience;
    /** The packages the view calls as its user. */
    readonly packages: readonly Package[];
    /** The root component, loaded as it first draws. */
    readonly component: LazyComponent;
    /** How the view renders. */
    readonly render: ViewRender;
    /** The schema of where it opens: a path below it, its query and its state, as scenarios set. */
    readonly properties: schema.Object<{
        /** The path below the view, such as `/projects/launch`. */
        path: schema.Schema<string>;
        /** The query every view keeps, such as the layout a route's list shows. */
        query: typeof viewQuery;
        /** Some of the view's own state, its defaults for the rest. */
        state: ReturnType<State["partial"]>;
    }>;

    /** The view's relation graph, absent before the first read. */
    #relations: RelationGraph | undefined;

    /** Create a view from its package and definition. */
    constructor(owner: PackageVersion, definition: ViewDefinition<State>, state: State) {
        // copy the package and the definition
        this.package = owner;
        this.name = definition.name;
        this.title = definition.title;
        this.objects = definition.objects ?? [];
        this.routes = (definition.routes ?? []).toSorted((one, other) =>
            ViewRoute.compare(one, other),
        );
        this.panels = (definition.panels ?? []).map((panel) => new Panel(panel));
        this.covers = definition.covers ?? [];
        this.widgets = definition.widgets ?? [];
        this.state = state;
        this.categories = definition.categories ?? [];
        this.actions = distinct([...this.#creations(), ...(definition.actions ?? [])]);
        this.keys = keysOf(definition.keybindings ?? []);
        this.#keyed = (definition.keybindings ?? []).map(({ action }) => action);
        this.audience = definition.audience ?? "person";
        this.packages = definition.packages ?? [];
        this.component = lazyModule(definition.component);
        this.render = definition.render ?? { mode: "client" };

        // refuse two panels of one name
        const names = this.panels.map(({ name }) => name);
        const repeated = names.find((name, index) => names.indexOf(name) !== index);
        if (repeated !== undefined) {
            throw ViewError.of(
                "PANEL_INVALID",
                `panel '${repeated}' is invalid: view '${this.name}' declares it twice`,
            );
        }

        // read where its scenarios open it: a path below it, its query and some of its state
        const properties = schema.object({
            path: schema.string().regex(/^\//u),
            query: viewQuery,
            state: state.partial(),
        });
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the partial of a generic State is that State's own partial
        this.properties = properties as unknown as View<State>["properties"];
    }

    /** The relations between the view's object types. */
    get relations(): RelationGraph {
        this.#relations ??= new RelationGraph(this.objects);

        return this.#relations;
    }

    /** Load the code of the view's root, routes and panels. */
    preload(): Promise<unknown[]> {
        // load the root's, the routes' and the panels' modules together
        const routes = this.routes.map(({ component }) => component.preload());
        const panels = this.panels.map(({ component }) => component.preload());

        return Promise.all([this.component.preload(), ...routes, ...panels]);
    }

    /** Find the first route of an object's type, with the object or its row as the parameter. */
    destination(
        object: ObjectReference,
        row: RouteObject = { scope: object.scope, id: object.id },
    ): ViewObjectDestination | undefined {
        // find the routes with a parameter taking an object of the type
        const found = this.routes.flatMap((route) =>
            Object.entries(route.parameters).flatMap(([name, parameter]) =>
                parameter instanceof ObjectType && parameter.isTypeOf(object)
                    ? [{ route, name }]
                    : [],
            ),
        );

        // show the object on the first
        const [first] = found;
        if (first === undefined) {
            return undefined;
        }
        const parameters = { [first.name]: row };

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the parameter named here takes an object of its type
        return { route: first.route as Route<Readonly<Record<string, ObjectType>>>, parameters };
    }

    /** Read the view's state from its query's texts: text as itself, any other value as JSON. */
    readState(texts: Readonly<Record<string, string>>): schema.Output<State> {
        // read each key the schema declares, leaving the query's other keys to their owners
        const values = Object.fromEntries(
            Object.entries(this.state.shape).flatMap(([key, field]: [string, schema.Schema]) => {
                const text = texts[key];
                const isText = text !== undefined && field.safeParse(text).success;

                return text === undefined ? [] : [[key, isText ? text : JSON.parse(text)]];
            }),
        );

        return this.state.parse(values);
    }

    /** Write the view's state as its query's texts, leaving out the values its defaults give. */
    writeState(state: schema.Output<State>): Record<string, string> {
        // write each value that differs from its default, text as itself and anything else as JSON
        const defaults: Readonly<Record<string, unknown>> = this.state.parse({});
        const changed = Object.entries(state).filter(
            ([key, value]) => JSON.stringify(value) !== JSON.stringify(defaults[key]),
        );

        return Object.fromEntries(
            changed.map(([key, value]) => [
                key,
                typeof value === "string" ? value : JSON.stringify(value),
            ]),
        );
    }

    /** Find the route showing one object of a type, absent where none does. */
    showing(type: ObjectType): Route<Readonly<Record<string, ObjectType>>> | undefined {
        return this.routes.find(
            (route): route is Route<Readonly<Record<string, ObjectType>>> =>
                route.parameter(type) !== undefined,
        );
    }

    /** Find the route the view opens at: its root's, else its first list's, absent for neither. */
    start(): Route | undefined {
        return ViewRoute.start(this.routes);
    }

    /** Find the route listing the view's objects in a lifecycle phase, absent where none does. */
    phases(): Route | undefined {
        return this.routes.find((route) => route.path === PHASES_PATH);
    }

    /** The types the view's routes list, in the routes' order. */
    get collections(): readonly ObjectType[] {
        return this.routes.flatMap(({ collection }) => (collection === null ? [] : [collection]));
    }

    /** Find the route listing a type's objects, absent where none does. */
    listing(type: ObjectType): Route | undefined {
        return this.routes.find((route) => route.collection?.same(type) === true);
    }

    /** The error families of the packages the view calls. */
    get errors(): readonly PackageErrors[] {
        return this.packages.map((each) => each.errors);
    }

    /** What the page runtime reads as the person: their settings and their profile's language. */
    get permissions(): GrantDeclaration {
        return PAGE_PERMISSIONS;
    }

    /** List the object types the view opens in scopes of a type, with those living anywhere. */
    opens(lives: ObjectType): readonly ObjectType[] {
        return this.objects.filter((object) => object.livesInType(lives));
    }

    /** Check whether a page of the view opens a scope of its context. */
    isOpening(name: ContextScope): boolean {
        // open the space for signed-in views, as search reads it
        if (name === "space" && this.audience !== "anyone") {
            return true;
        }

        return this.opens(name === "account" ? account : space).length > 0;
    }

    /** Find an object type the view opens, absent for one it does not. */
    object(reference: ObjectTypeReference): ObjectType | undefined {
        return this.objects.find((each) => each.isTypeOf(reference));
    }

    /** List the actions the view offers: its types' setters and attachers, and its own. */
    offered(): Action[] {
        const derived = this.objects.flatMap((object) => [
            ...object.setters(),
            ...object.attachers(),
        ]);

        return distinct([...derived, ...this.actions, ...this.#keyed]);
    }

    /** List the actions creating an object of each type a route lists, in the routes' order. */
    #creations(): Action[] {
        return this.collections.flatMap((type) => type.creation() ?? []);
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
export function defineView<State extends schema.Object = schema.Object<{}>>(
    definition: ViewDefinition<State>,
    module?: ModuleMetadata,
): View<State> {
    // stamp the declaring package and validate the name
    const owner = ModuleMetadata.require(module, "defineView").package;
    DeclarationName.parse(definition.name);

    // require each route's object types to be ones the view opens
    const opened = definition.objects ?? [];
    const shown = (definition.routes ?? []).flatMap((route) => Object.values(route.parameters));
    const unopened = shown.find(
        (parameter) =>
            parameter instanceof ObjectType && !opened.some((each) => each.same(parameter)),
    );
    if (unopened instanceof ObjectType) {
        throw ViewError.of(
            "TYPE_INVALID",
            `view '${definition.name}' is invalid: has a route of '${unopened.name}' but does not open '${unopened.name}' objects`,
        );
    }

    // refuse a fixed path that reads as an object at the root
    const routes = definition.routes ?? [];
    const words = routes
        .flatMap(({ path }) => path.split("/").slice(1, 2))
        .filter((word) => /^\w/u.test(word));
    const [root] = routes
        .filter(({ path }) => /^\/:\w+$/u.test(path))
        .flatMap(({ types }) => types);
    const clash = words.find((word) => root?.address.parse(word) !== undefined);
    if (root !== undefined && clash !== undefined) {
        throw ViewError.of(
            "VIEW_INVALID",
            `view '${definition.name}' is invalid: path '/${clash}' also reads as an object of type '${root.name}'`,
        );
    }

    // take the schema of the view's state, the empty object's for a view without one
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a view declaring no state takes the empty object schema as its State
    const state = definition.state ?? (schema.object({}) as unknown as State);

    // refuse own state under a key every view keeps
    const taken = Object.keys(ViewQuery.shape).find((key) => Object.hasOwn(state.shape, key));
    if (taken !== undefined) {
        throw ViewError.of(
            "VIEW_INVALID",
            `view '${definition.name}' is invalid: declares state '${taken}', which every view keeps`,
        );
    }

    // require the types of each scope to relate whatever their rollups count, as the page's clients relate them
    const view = new View(owner, definition, state);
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

/** Read a view's keys by action: each action's bindings, in the order the view lists them. */
function keysOf(
    keybindings: readonly ViewKeybinding[],
): Record<DeclarationKey, readonly Keybinding[]> {
    // bind each key an action takes, refusing one the syntax lacks
    const bound = Map.groupBy(keybindings, ({ action }) =>
        DeclarationReference.key(action.reference),
    );

    return Object.fromEntries(
        [...bound].map(([reference, each]) => {
            // join the keys of the same input values into one binding
            const byInput = Map.groupBy(each, ({ input = {} }) => canonicalize(input));
            const bindings = [...byInput.values()].map((keys) => ({
                keys: keys.map(({ key }) => Shortcut.parse(key)),
                input: keys[0]?.input ?? {},
            }));

            // bind them to the action, where its focus lets them run
            const { action } = present(each[0], "a keybinding of the action");

            return [reference, Keybinding.of(action.reference, action.focus, bindings)];
        }),
    );
}

/** Take each action once, by its declaration key. */
function distinct(actions: readonly Action[]): Action[] {
    return [
        ...new Map(
            actions.map((action) => [DeclarationReference.key(action.reference), action]),
        ).values(),
    ];
}
