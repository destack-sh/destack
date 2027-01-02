import { TelemetryScope } from "@destack/telemetry";
import { Failure } from "@destack/error";
import { ViewState } from "../declare/state.ts";
import type { JSX } from "@solidjs/web";
import { type Action, creating, ObjectType, Place, presence, TITLE_LINE } from "@destack/object";
import { canonicalize, present, schema } from "@destack/schema";
import * as style from "@destack/style";
import { ObjectReference } from "@destack/sync";
import {
    type Accessor,
    type Component,
    createComponent,
    createMemo,
    createSignal,
    onCleanup,
    onSettled,
    untrack,
    createContext,
    useContext,
} from "solid-js";
import { createEffect } from "../solid/effect.ts";
import { onFlush } from "../solid/reactive.ts";
import type { Route, View } from "../declare/view.ts";
import { ViewBoundary } from "../page/mount.ts";
import { onBrowser } from "../solid/browser.ts";
import { useActions } from "../page/action.ts";
import { useAction } from "../page/state.ts";
import { ViewError } from "../error/error.ts";
import { ObjectLookupContext, useEnvironment, useMount } from "../page/context.ts";
import { CoverQueueContext, useCoverPage } from "../media/cover.ts";
import type { ObjectLookup } from "../scope/lookup.ts";
import { type Shell, useShell } from "../frame/shell.tsx";
import { useLocale } from "../page/locale.ts";
import { useObject, useObjects, useUnlocked } from "../scope/lookup.ts";
import { LayoutCatalog } from "../scope/catalog.ts";
import { useActionContext } from "../scope/query.ts";
import { useRoutePresence } from "../scope/presence.ts";
import { markRead } from "../scope/unread.ts";
import { type Navigate, useLocation, type ViewLocation } from "./location.ts";
import { useLocationState } from "./state.ts";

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

/** What the views in an outlet read of it. */
interface OutletState {
    /** The location of its route. */
    readonly location: Accessor<ViewLocation<schema.Object>>;
    /** Its navigation. */
    readonly navigate: Navigate<schema.Object>;
    /** The action creating an object of the type its route lists, none where it creates none. */
    readonly creation: Accessor<Action | undefined>;
    /** Add a list of its page, by whether it shows, and return its removal. */
    readonly add: (isShown: Accessor<boolean>) => () => void;
}

/** The nearest outlet, null outside one. */
const OutletContext = createContext<OutletState | null>(null);

/** Read the location of the nearest outlet's route and its navigation, as useLocation does. */
export function useOutlet(): readonly [
    Accessor<ViewLocation<schema.Object>>,
    Navigate<schema.Object>,
] {
    const { location, navigate } = present(useContext(OutletContext), "an outlet around");

    return [location, navigate];
}

/** Tell the nearest outlet of a list its page shows, while the component that calls lives. */
export function useOutletList(isShown: Accessor<boolean>): void {
    const { add } = present(useContext(OutletContext), "an outlet around");
    onBrowser(() => onCleanup(add(isShown)));
}

/** The properties of an outlet. */
export interface OutletProperties<State extends schema.Object> {
    /** The view whose routes the outlet shows. */
    readonly view: View<State>;
    /** The styles of the route's element. */
    readonly xstyle?: style.Styles;
}

/** Show the view's route for the page's location, or the failure of a location without one. */
export function Outlet<State extends schema.Object>(
    properties: OutletProperties<State>,
): JSX.Element {
    const writeNullList = useNullList();

    return createComponent(ViewBoundary, {
        explain: () => {
            onSettled(writeNullList);

            return undefined;
        },
        get children() {
            return createComponent(RouteOutlet<State>, properties);
        },
    });
}

/** Write null as the list of the page's entry, unless the entry has one. */
function useNullList(): () => void {
    const entry = useLocationState();

    return () => {
        if (untrack(entry.state).list === undefined) {
            entry.changeOnFlush({ list: null });
        }
    };
}

/** Show the route of a location, acting on the objects it opens. */
function RouteOutlet<State extends schema.Object>(
    properties: OutletProperties<State>,
): JSX.Element {
    // refer to the route's element, where a lost focus moves
    let root: HTMLDivElement | undefined;

    // place each object the route opens as current
    const [location, navigate] = useLocation(properties.view);
    const route = createMemo(() => location().route);
    const parameters = useParameters(location);
    const objects = () => Object.values(route().objects(parameters()));
    const creation = createMemo(() => route().creation(properties.view)?.creation());
    const actions = useActions();
    const unlocked = useUnlocked(objects);
    onCleanup(
        actions.place((element) => {
            // place only unlocked objects beside the page, such as in the sidebar
            const isBeside =
                element !== null &&
                root !== undefined &&
                !root.contains(element) &&
                !element.contains(root);
            if (isBeside) {
                return Place.current(...unlocked());
            }

            // lock the page of a locked object
            const current = Place.current(...objects());

            return unlocked().length < objects().length ? current.lock() : current;
        }),
    );

    // create objects of the type the route lists, else of the listed type it opens, where no list is nearer
    onCleanup(
        actions.place(() => {
            const type = route().creation(properties.view);

            return type === undefined ? new Place() : new Place().with(creating(type), () => ({}));
        }),
    );

    // show the person on the route's objects whose types take presences, where the view opens them
    if (properties.view.objects.some((type) => type.same(presence))) {
        const hosts = properties.view.objects.filter((type) => type.attaches(presence));
        const hosted = () => objects().filter((object) => hosts.some((type) => type.is(object)));

        // follow the readable objects
        const shown = useObjects(hosted);
        const found = () => {
            const ids = new Set(shown().map((each) => each.row.id));

            return hosted().filter((object) => ids.has(object.id));
        };
        onBrowser(() => useRoutePresence(found, () => root));
    }

    // mark the route's objects as read, those of types that say how
    if (properties.view.objects.some((type) => type.presentation.unread !== undefined)) {
        onBrowser(() => markRead(objects));
    }

    // write the path's looked up objects to its entry for the panels
    const entry = useLocationState();
    const { log } = TelemetryScope.of(import.meta.destack.package, useEnvironment().telemetry);
    onBrowser(() => {
        createEffect(parameters, (values) => {
            const kept = untrack(location);
            const addressed = kept.route.objects(values);
            if (Object.keys(addressed).some((name) => kept.objects[name] === undefined)) {
                entry.changeOnFlush({ objects: addressed });
            }
        });
    });

    // replace an older address of the route's objects once the page has them, as a title changed
    const loaded = useObjects(objects).loaded;
    const replaceAddress = () => {
        // write the texts of the objects as the page has them now
        const shown = location();
        const rows = new Map(loaded().map((each) => [each.row.id, each.row]));
        const values = Object.entries(shown.route.objects(parameters())).flatMap(
            ([name, { id }]) => {
                const row = rows.get(id);

                return row === undefined ? [] : [[name, row] as const];
            },
        );
        const texts = shown.route.texts(Object.fromEntries(values));

        // replace the address if it differs
        if (Object.entries(texts).some(([name, text]) => shown.texts[name] !== text)) {
            navigate({ parameters: Object.fromEntries(values) }, { history: "replace" });
        }
    };
    onBrowser(() => {
        createEffect(
            () => {
                const keys = objects().map((object) => ObjectReference.key(object));
                const isLoaded = keys.length > 0 && loaded().length === keys.length;

                return isLoaded ? [entry.key(), ...keys].join(" ") : undefined;
            },
            (opened) => {
                if (opened !== undefined) {
                    onFlush(() => untrack(replaceAddress));
                }
            },
        );
    });

    // ask the homes of the route's objects why the page misses one, for its tab too
    const lookup = useContext(ObjectLookupContext);
    const writeNullList = useNullList();
    const [absence, setAbsence] = createSignal<ViewState>("not-found", { ownedWrite: true });
    const [missing, setMissing] = createSignal<Missing | undefined>(undefined, {
        ownedWrite: true,
    });
    const explain = (thrown: unknown, retry: () => void) => {
        // tell the panels of the failed route
        onSettled(writeNullList);

        // leave another failure as it is, and one without an object to ask for
        const [first, ...others] = untrack(objects);
        const isMissing = Failure.of(thrown).reason === "OBJECT_NOT_FOUND";
        if (!isMissing || first === undefined || lookup === null) {
            return undefined;
        }

        // retry once they arrive, and keep the answer for the tab
        setMissing({ objects: [first, ...others], retry });

        return lookup.absence([first, ...others]).then((failure) => {
            setAbsence(ViewState.of(Failure.of(failure)));

            return failure;
        });
    };

    // show the route again once the objects the page missed arrive or change, as when they are shared
    if (lookup !== null) {
        const arrived = useObjects(() => missing()?.objects ?? []);
        const found = () => {
            // wait until each is there or gone
            const missed = missing();
            const rows = arrived().map(({ row }) => row);
            const isThere = rows.length === missed?.objects.length;
            if (missed === undefined || !(isThere || arrived.isComplete())) {
                return undefined;
            }

            return { retry: missed.retry, version: isThere ? canonicalize(rows) : undefined };
        };
        onBrowser(() => {
            let tried: string | undefined;
            createEffect(found, (current) => {
                // forget the tried objects once one is gone
                if (current !== undefined && current.version === undefined) {
                    tried = undefined;
                }
                // try the objects that arrived or changed
                else if (current !== undefined && current.version !== tried) {
                    tried = current.version;
                    setMissing(undefined);
                    current.retry();
                }
            });
        });
    }

    // tell the shell framing the app what it shows, and show the objects it asks for
    const shell = useShell();
    onBrowser(() => {
        if (shell !== null) {
            followShell(properties.view, location, { route, objects, absence, creation }, shell);
        }
    });

    // follow the lists of the page
    const [lists, setLists] = createSignal<readonly Accessor<boolean>[]>([], { ownedWrite: true });
    const add = (isShown: Accessor<boolean>) => {
        setLists((each) => [...each, isShown]);

        return () => void setLists((each) => each.filter((other) => other !== isShown));
    };

    // show a route's failure and wait inside the outlet, so the frame around it stays
    return createComponent(OutletContext, {
        value: { location, navigate, creation, add },
        get children() {
            // show the route's component, anew for each route and each object it shows
            const shownKey = createMemo(
                () => ({
                    route: route(),
                    objects: objects()
                        .map((object) => ObjectReference.key(object))
                        .join(" "),
                }),
                {
                    // compare with the last settled key
                    equals: (before: OutletKey | undefined, after: OutletKey) =>
                        before !== undefined &&
                        before.route === after.route &&
                        before.objects === after.objects,
                },
            );

            // tell the panels of a route that settles without a list
            const [settled, setSettled] = createSignal<OutletKey | undefined>(undefined, {
                ownedWrite: true,
            });
            onBrowser(() => {
                createEffect(
                    () => {
                        const isListed = lists().some((isShown) => isShown());

                        return settled() === shownKey() && !isListed ? entry.key() : undefined;
                    },
                    (key) => {
                        if (key !== undefined) {
                            writeNullList();
                        }
                    },
                );
            });

            // draw each route with its cover
            let isFirst = true;
            const queue = useContext(CoverQueueContext);
            const mount = useMount();
            const Shown = () => {
                const drawn = createMemo(() => {
                    // move a lost focus into each route moved to, once it settles
                    const key = shownKey();
                    const isMoved = !isFirst;
                    isFirst = false;

                    // log the route shown, then build its component
                    const path = untrack(location).path;
                    const component = routeComponent(untrack(location).route.component);
                    log.info("destack.view.route.show", { "url.path": path });

                    // follow the parameters until another route or object shows
                    const shownParameters = createMemo(
                        (before: Readonly<Record<string, unknown>> | undefined) =>
                            before === undefined || shownKey() === key ? parameters() : before,
                    );

                    // store the covers of the objects it shows as they change
                    if (queue !== null) {
                        for (const { type } of mount().covers) {
                            untrack(objects)
                                .filter((reference) => type.is(reference))
                                .forEach((reference) => useCoverPage({ type, reference }, queue));
                        }
                    }

                    // show the route with its content
                    return createComponent(RouteFocus, {
                        restore: () => {
                            // log the route settled, then move a lost focus into it
                            log.info("destack.view.route.settle", { "url.path": path });
                            setSettled(key);
                            if (isMoved) {
                                restoreFocus(present(root, "the outlet's route"));
                            }
                        },
                        get children() {
                            return createComponent(component, {
                                get parameters() {
                                    return shownParameters();
                                },
                            });
                        },
                    });
                });

                return <>{drawn()}</>;
            };

            return (
                <div
                    ref={(created) => void (root = created)}
                    data-slot="outlet"
                    tabindex="-1"
                    {...style.attrs(styles.route, properties.xstyle)}
                >
                    {createComponent(ViewBoundary, {
                        explain,
                        get children() {
                            return createComponent(Shown, {});
                        },
                    })}
                </div>
            );
        },
    });
}

/** The objects of a route the page misses. */
interface Missing {
    /** The objects. */
    readonly objects: readonly ObjectReference[];
    /** Show the route again. */
    readonly retry: () => void;
}

/** The route and objects an outlet shows. */
interface OutletKey {
    /** The route. */
    readonly route: ViewLocation<schema.Object>["route"];
    /** The objects' keys, joined by spaces. */
    readonly objects: string;
}

/** Read the objects the nearest outlet's route shows, none outside an outlet. */
export function useRouteObjects(): Accessor<readonly ObjectReference[]> {
    const outlet = useContext(OutletContext);

    return () => (outlet === null ? [] : Object.values(outlet.location().objects));
}

/** Read the action creating an object where the nearest outlet's route shows, none outside one. */
export function useRouteCreation(): Accessor<Action | undefined> {
    const outlet = useContext(OutletContext);

    return () => outlet?.creation();
}

/** Fail the route as missing its object, by its identifier or the address's word for it. */
export function NotFound(properties: {
    /** The object's type, and its identifier or the word. */
    readonly object: Pick<ObjectReference, "type" | "id">;
}): JSX.Element {
    const { type, id } = untrack(() => properties.object);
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

/** Tell the shell what the app shows. */
function followShell<State extends schema.Object>(
    view: View<State>,
    location: Accessor<ViewLocation<State>>,
    shown: {
        /** The route. */
        readonly route: Accessor<Route>;
        /** The objects the route opens. */
        readonly objects: Accessor<readonly ObjectReference[]>;
        /** Why the page lacks one. */
        readonly absence: Accessor<ViewState>;
        /** The action creating an object there. */
        readonly creation: Accessor<Action | undefined>;
    },
    shell: Shell,
): void {
    // read what the route creates, unless the person may not
    const actions = useActions();
    const creator = useAction(() => {
        const action = shown.creation();

        return action === undefined ? undefined : { action, isFollowed: false };
    });

    // read the innermost object the route shows, else the page's current one
    const { route } = shown;
    const current = createMemo(() =>
        route().types.length > 0
            ? shown.objects().at(-1)
            : Place.currents(actions.places(null)).at(0),
    );

    // read the title of the layout the address shows, none in a phase
    const catalog = createMemo(() => {
        const { collection } = route();

        return collection === null ? undefined : new LayoutCatalog(collection);
    });
    const layoutTitle = () => {
        const { layout, phase } = location().query;

        return phase === undefined ? catalog()?.title(layout) : undefined;
    };

    // tell the shown title and icon once each changes
    const object = useObject(current);
    const context = useActionContext();
    const localization = useLocale();
    const creation = () => {
        const action = creator.isPermitted() === true ? shown.creation() : undefined;

        return action === undefined ? null : actions.paletteEntry(action, null, localization());
    };
    const appearance = createMemo(
        () => {
            // title the view's start by its installation, unless the address asks for a layout or phase
            const found = object();
            const installation = shell.installation();
            const isPlain = route().types.length === 0 && found === undefined;
            const { layout, phase } = location().query;
            const isStart = route() === view.start() && layout === undefined && phase === undefined;
            if (isPlain && installation !== null && isStart) {
                return { title: installation.title, icon: null, object: null };
            }
            // title another route without an object by itself or its layout
            else if (isPlain) {
                const title = route().title(localization(), location().query, layoutTitle());

                return { title, icon: null, object: null };
            }
            // title a missing object as its route's content shows it
            else if (found === undefined) {
                const { title } = ViewState.describe(shown.absence());

                return { title: localization().render(title), icon: null, object: null };
            }
            // present the object as its type does
            else {
                const { title, icon = null } = found.type.appearance(
                    found.row,
                    context(),
                    localization(),
                );

                return {
                    title: TITLE_LINE.plain(title),
                    icon,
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
    createEffect(
        () => ({ ...appearance(), creation: creation() }),
        (described) => shell.describe(described),
    );
}
