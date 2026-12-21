import { TelemetryScope } from "@destack/telemetry";
import { ViewState } from "../declare/state.ts";
import type { JSX } from "@solidjs/web";
import {
    creating,
    favorite,
    layout,
    ObjectType,
    Place,
    presence,
    presentableTrait,
    toggleFavorite,
} from "@destack/object";
import { canonicalize, present, schema } from "@destack/schema";
import * as style from "@destack/style";
import { ObjectReference, ObjectTypeReference } from "@destack/sync";
import {
    type Accessor,
    type Component,
    createComponent,
    createMemo,
    onCleanup,
    onSettled,
    untrack,
    createContext,
    useContext,
} from "solid-js";
import { createEffect } from "../solid/effect.ts";
import type { View } from "../declare/view.ts";
import { ViewBoundary } from "../page/mount.ts";
import { onBrowser } from "../solid/browser.ts";
import { useActions } from "../page/action.ts";
import { ViewError } from "../error/error.ts";
import { ObjectLookupContext, useEnvironment } from "../page/context.ts";
import type { ObjectLookup } from "../scope/lookup.ts";
import { type Shell, useShell } from "../frame/shell.tsx";
import { useLocale } from "../page/locale.ts";
import { useObject, useObjects } from "../scope/lookup.ts";
import { useActionContext, useClient, useQuery } from "../scope/query.ts";
import { followRoute } from "../scope/presence.ts";
import { LocationState, type Navigate, useLocation, type ViewLocation } from "./location.ts";

/** The identifier of a saved layout. */
const LayoutId = schema.identifier("layout");

/** The styles of an outlet. */
const styles = style.create({
    // fill the frame like its routes
    route: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minInlineSize: 0,
        minBlockSize: 0,
        // take a lost focus without a ring
        outline: "none",
    },
});

/** The location of the nearest outlet's route and its navigation, null outside one. */
const OutletContext = createContext<
    readonly [Accessor<ViewLocation<schema.Object>>, Navigate<schema.Object>] | null
>(null);

/** Read the location of the nearest outlet's route and its navigation, as useLocation does. */
export function useOutlet(): readonly [
    Accessor<ViewLocation<schema.Object>>,
    Navigate<schema.Object>,
] {
    return present(useContext(OutletContext), "an outlet around");
}

/** The properties of an outlet. */
export interface OutletProperties<State extends schema.Object> {
    /** The view whose routes the outlet shows. */
    readonly view: View<State>;
}

/** Show the view's route for the page's location, acting on the objects it opens. */
export function Outlet<State extends schema.Object>(
    properties: OutletProperties<State>,
): JSX.Element {
    // place each object the route opens as current
    const [location, navigate] = useLocation(properties.view);
    const parameters = useParameters(location);
    const objects = () => Object.values(location().route.objects(parameters()));
    const actions = useActions();
    onCleanup(actions.place(() => Place.current(...objects())));

    // create objects of the type the route lists, else of the listed type it opens, where no list is nearer
    onCleanup(
        actions.place(() => {
            const type = location().route.creation(properties.view);

            return type === undefined ? new Place() : new Place().with(creating(type), {});
        }),
    );

    // star the object the person is on, where the view opens favorites
    if (properties.view.objects.some((type) => type.same(favorite))) {
        useFavoriteToggle(properties.view);
    }

    // hold the route's element, where a lost focus moves
    let root: HTMLDivElement | undefined;

    // show the person on the route's objects whose types take presences, where the view opens them
    if (properties.view.objects.some((type) => type.same(presence))) {
        const hosts = properties.view.objects.filter((type) => type.attaches(presence));
        const hosted = () => objects().filter((object) => hosts.some((type) => type.is(object)));

        // follow only the objects the person can read
        const shown = useObjects(hosted);
        const found = () => {
            const ids = new Set(shown().map((each) => each.row.id));

            return hosted().filter((object) => ids.has(object.id));
        };
        onBrowser(() => followRoute(found, () => root));
    }

    // wait for the next shown route or object to settle
    let waiting: PromiseWithResolvers<void> | undefined;
    const settled = () => (waiting ??= Promise.withResolvers()).promise;

    // keep the path's looked up objects in its entry for the panels
    const { navigation } = useEnvironment();
    const { log } = TelemetryScope.of(import.meta.destack.package, useEnvironment().telemetry);
    onBrowser(() => {
        createEffect(parameters, (values) => {
            const kept = untrack(location);
            const addressed = kept.route.objects(values);
            if (Object.keys(addressed).some((name) => kept.objects[name] === undefined)) {
                const current = LocationState.read(navigation.currentEntry);
                const state = { ...current, objects: addressed } satisfies LocationState;
                navigation.updateCurrentEntry({ state });
            }
        });
    });

    // tell the shell framing the app what it shows, and show the objects it asks for
    const shell = useShell();
    onBrowser(() => {
        if (shell !== null) {
            followShell(properties.view, location, objects, navigate, settled, shell);
        }
    });

    // show a route's failure and wait inside the outlet, so the frame around it stays
    return createComponent(OutletContext, {
        value: [location, navigate] as const,
        get children() {
            // show the route's component, anew for each route and each object it shows
            const shownKey = createMemo(
                () => ({
                    route: location().route,
                    objects: objects()
                        .map((object) => ObjectReference.key(object))
                        .join(" "),
                }),
                {
                    // compare with the last key, none while the first was pending
                    equals: (before: OutletKey | undefined, after: OutletKey) =>
                        before !== undefined &&
                        before.route === after.route &&
                        before.objects === after.objects,
                },
            );
            let isFirst = true;
            const shown = createMemo(() => {
                // move a lost focus into each route moved to, once it settles
                shownKey();
                const isMoved = !isFirst;
                isFirst = false;

                // log the route shown, then build its component
                const path = untrack(location).path;
                const component = routeComponent(untrack(location).route.component);
                log.info("destack.view.route.show", { "url.path": path });

                return createComponent(RouteFocus, {
                    restore: () => {
                        // log the route settled, then move a lost focus into it
                        log.info("destack.view.route.settle", { "url.path": path });
                        if (isMoved) {
                            restoreFocus(present(root, "the outlet's route"));
                        }

                        // answer who waits for it
                        waiting?.resolve();
                        waiting = undefined;
                    },
                    get children() {
                        return createComponent(component, { parameters: parameters() });
                    },
                });
            });

            return (
                <div
                    ref={(created) => void (root = created)}
                    data-slot="outlet"
                    tabindex="-1"
                    {...style.attrs(styles.route)}
                >
                    {createComponent(ViewBoundary, {
                        get children() {
                            return shown();
                        },
                    })}
                </div>
            );
        },
    });
}

/** The route an outlet shows, and the keys of the objects it shows there. */
interface OutletKey {
    /** The route. */
    readonly route: ViewLocation<schema.Object>["route"];
    /** The objects' keys, joined by spaces. */
    readonly objects: string;
}

/** Read the objects the nearest outlet's route shows, none outside an outlet. */
export function useRouteObjects(): Accessor<readonly ObjectReference[]> {
    const outlet = useContext(OutletContext);

    return () => (outlet === null ? [] : Object.values(outlet[0]().objects));
}

/** Star the one object the person is on, or take its star away, through the page's actions. */
function useFavoriteToggle(view: View): void {
    // follow the person's stars, matched by the whole reference of what each stars
    const actions = useActions();
    const client = useClient({ favorite });
    const stars = useQuery(() => client.favorite.findMany({}));

    // star only the objects of the view's types a sidebar titles
    const starrable = new Set(
        view.objects
            .filter((type) => type.has(presentableTrait))
            .map((type) => ObjectTypeReference.key(type.typeReference)),
    );

    // find the star of the object an element acts on
    const starOf = (element: Element | null) => {
        const object = actions.object(element);
        const key = object === undefined ? undefined : ObjectReference.key(object);

        return stars().find((row) => ObjectReference.key(row.object) === key);
    };

    // star an object without one, else take its star away
    onCleanup(
        actions.handle(toggleFavorite, {
            isEnabled: (element) => {
                const object = actions.object(element);

                return object !== undefined && starrable.has(ObjectTypeReference.key(object));
            },
            isOn: (element) => starOf(element) !== undefined,
            run: async ({ element }) => {
                const starred = starOf(element);
                // star it
                if (starred === undefined) {
                    const object = present(actions.object(element), "the object");
                    await client.favorite.create({ object });
                }
                // take its star away
                else {
                    await client.favorite.delete({ id: starred.id });
                }
            },
        }),
    );
}

/** Fail the route as missing its object. */
export function NotFound(properties: { readonly object: ObjectReference }): JSX.Element {
    const { type, id } = properties.object;
    throw ViewError.of("OBJECT_NOT_FOUND", `${type} '${id}' not found`);
}

/** Focus a route's first autofocus element, else the route, where the focus is lost or parked. */
function restoreFocus(root: HTMLElement): void {
    // keep the focus the person has, past the body or the route the outlet parked it on
    const { activeElement, body } = root.ownerDocument;
    if (activeElement !== null && activeElement !== body && activeElement !== root) {
        return;
    }

    // focus the first autofocus element, else the route
    const candidate = root.querySelector("[autofocus]");
    if (candidate instanceof HTMLElement) {
        candidate.focus();
    } else {
        root.focus({ preventScroll: true });
    }
}

/** Call back once a route's component settles, rendered with what it waits for. */
function RouteFocus(properties: {
    /** Move a lost focus into the settled route. */
    readonly restore: () => void;
    /** The route's component. */
    readonly children: JSX.Element;
}): JSX.Element {
    const restore = untrack(() => properties.restore);
    onSettled(restore);

    return <>{properties.children}</>;
}

/** Read the route's parameters, looking up the objects the entry lacks. */
function useParameters<State extends schema.Object>(
    location: Accessor<ViewLocation<State>>,
): Accessor<Readonly<Record<string, unknown>>> {
    const lookup = useContext(ObjectLookupContext);
    const { log } = TelemetryScope.of(import.meta.destack.package, useEnvironment().telemetry);

    // read them anew only when they change
    return createMemo(
        () => {
            // read the parameters once every object is known
            const { path, route, texts, objects } = location();
            const read = (found: Readonly<Record<string, ObjectReference>>) =>
                present(route.read(texts, found), `the parameters of '${path}'`);
            const missing = Object.entries(route.parameters).flatMap(([name, parameter]) =>
                parameter instanceof ObjectType && objects[name] === undefined
                    ? [[name, parameter] as const]
                    : [],
            );
            if (missing.length === 0) {
                return read(objects);
            }

            // log and look up the rest
            log.info("destack.view.route.lookup", {
                "url.path": path,
                "destack.route.parameters": missing.map(([name]) => name).join(" "),
            });
            const controller = new AbortController();
            onCleanup(() => controller.abort());
            const lookups = missing.map(async ([name, type]) => {
                const text = present(texts[name], `the text of '${name}'`);
                const found = await requireLookup(lookup, path).resolve(
                    type,
                    text,
                    controller.signal,
                );

                return [name, found] as const;
            });

            return Promise.all(lookups).then((found) =>
                read({ ...objects, ...Object.fromEntries(found) }),
            );
        },
        // compare them once they have a value
        {
            equals: (before, after) =>
                before !== undefined && canonicalize(before) === canonicalize(after),
        },
    );
}

/** Take the object lookup, failing outside a mounted view. */
function requireLookup(lookup: ObjectLookup | null, path: string): ObjectLookup {
    if (lookup === null) {
        throw ViewError.of(
            "LOCATION_BROKEN",
            `path '${path}' addresses objects, which only a mounted view looks up`,
        );
    }

    return lookup;
}

/** Take a route's component as one of the values it reads from paths by its own parameters. */
function routeComponent(
    component: Component<never>,
): Component<{ readonly parameters: Readonly<Record<string, unknown>> }> {
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the route reads these values by the parameters `defineRoute` typed its component with
    return component as Component<{ readonly parameters: Readonly<Record<string, unknown>> }>;
}

/** Tell the shell what the app shows, and move the app to the objects it asks for. */
function followShell<State extends schema.Object>(
    view: View<State>,
    location: Accessor<ViewLocation<State>>,
    objects: Accessor<readonly ObjectReference[]>,
    navigate: Navigate<State>,
    settled: () => Promise<void>,
    shell: Shell,
): void {
    // read the route, then the innermost object it shows, else the page's current one
    const route = () => location().route;
    const actions = useActions();
    const current = createMemo(() =>
        route().types.length > 0 ? objects().at(-1) : Place.currents(actions.places(null)).at(0),
    );

    // tell the shown title and icon once each changes
    const object = useObject(current);
    const context = useActionContext();
    const localization = useLocale();
    const document = createMemo(
        () => {
            // title the view's start by its app, as the shell presents it
            const found = object();
            const app = shell.app();
            const isPlain = route().types.length === 0 && found === undefined;
            if (isPlain && app !== null && route() === view.start()) {
                return { title: app.title, icon: null, object: null };
            }
            // title another route without an object by its own title
            else if (isPlain) {
                return {
                    title: route().title(localization(), location().query),
                    icon: null,
                    object: null,
                };
            }
            // title a missing object as its route's content shows it
            else if (found === undefined) {
                const { title } = ViewState.describe("not-found");

                return { title: localization().render(title), icon: null, object: null };
            }
            // present the object as its type does
            else {
                const appearance = found.type.appearance(found.row, context(), localization());

                return {
                    title: appearance.title,
                    icon: appearance.icon ?? null,
                    object: present(current(), "the current object"),
                };
            }
        },
        // compare them once they have a value
        {
            equals: (before, after) =>
                before !== undefined && canonicalize(before) === canonicalize(after),
        },
    );
    createEffect(document, (described) => shell.describe(described));

    // move to the route showing an object of its type, a saved layout on its type's list
    const client = useClient({ layout });
    onCleanup(
        shell.route(async (target) => {
            // show the first route for the target's type
            const destination = view.destination(target);
            const isLayout =
                ObjectTypeReference.key(target) === ObjectTypeReference.key(layout.typeReference);
            // show the target's route and wait for it to settle, unless it shows already
            if (destination !== undefined) {
                const isShown = objects().some(
                    (each) => ObjectReference.key(each) === ObjectReference.key(target),
                );
                if (!isShown) {
                    const next = settled();
                    navigate(destination, { history: "push" });
                    await next;
                }
            }
            // show a saved layout picked on the list of its type
            else if (isLayout) {
                const saved = present(
                    await client.layout.findFirst({ where: { id: LayoutId.parse(target.id) } }),
                    `layout '${target.id}'`,
                );
                const key = ObjectTypeReference.key(saved.of);
                const listing = view.routes.find(
                    (each) =>
                        each.collection !== null &&
                        ObjectTypeReference.key(each.collection.typeReference) === key,
                );
                if (listing === undefined) {
                    throw ViewError.of(
                        "ROUTE_NOT_FOUND",
                        `route listing ${saved.of.type} in view '${view.name}' not found`,
                    );
                }
                navigate(
                    { route: listing, parameters: {}, query: { layout: saved.name } },
                    { history: "push" },
                );
            }
            // fail on a type the view shows nowhere
            else {
                throw ViewError.of(
                    "ROUTE_NOT_FOUND",
                    `route of ${target.type} '${target.id}' in view '${view.name}' not found`,
                );
            }
        }),
    );
}
