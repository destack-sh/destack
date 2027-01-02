import { TelemetryScope } from "@destack/telemetry";
import { isServer } from "@solidjs/web";
import { ObjectType, ScreenPlace, ScreenSize, ScreenWidget } from "@destack/object";
import type { Navigation, NavigationEntry } from "@destack/environment/browser";
import { canonicalize, present, schema } from "@destack/schema";
import { Condition } from "@destack/db";
import { ObjectReference, ObjectTypeReference } from "@destack/sync";
import { type Accessor, createMemo, untrack } from "solid-js";
import { ViewPath, ViewRoute } from "@destack/package/manifest";
import {
    ViewQuery,
    type ViewQueryChange,
    type Route,
    type RouteArguments,
    type RouteParameters,
    type View,
} from "../declare/view.ts";
import { HOSTED_PARAMETERS } from "../declare/context.ts";
import { ViewError } from "../error/error.ts";
import { useEnvironment, useMount, ViewHost } from "../page/context.ts";
import { usePageEntry } from "../page/entry.ts";
import { PeekNavigation } from "./peek.ts";

/** The most objects one entry selects: a large canvas whole, about 1 MB of references. */
const SELECTION_LENGTH = 10_000;

/** The list an entry shows: a type's objects within a condition. */
export const LocationList = schema.object({
    /** The type of the objects. */
    object: ObjectTypeReference,
    /** The scope the objects live in, absent for the one their type lives in for the view. */
    scope: schema.string().exactOptional(),
    /** The condition every object meets, such as being in a project, none for all. */
    within: Condition.schema,
    /** How many objects of each group it reads, absent for the first page. */
    limit: schema.int().min(1).exactOptional(),
});

/** The list an entry shows: a type's objects within a condition. */
export type LocationList = schema.Infer<typeof LocationList>;

/** Where an entry's page is scrolled to. */
export const LocationScroll = schema.object({
    /** The pixels from the page's top. */
    top: schema.int().min(0),
    /** The last row or heading at or above the top of the area, null before the first. */
    anchor: schema
        .object({
            /** The key of a row's object, or of a heading's block. */
            key: schema.string().min(1),
            /** The pixels from its top to the top of the area that scrolls. */
            offset: schema.int(),
        })
        .nullable(),
});
/** Where an entry's page is scrolled to. */
export type LocationScroll = schema.Infer<typeof LocationScroll>;

/** The screen a person arranges, and the selected widgets. */
export const LocationScreen = schema.object({
    /** The name of the screen. */
    name: schema.string().min(1),
    /** The ids of the selected widgets. */
    selected: schema.array(schema.string().min(1)),
    /** The area the person picks a widget for, absent for none. */
    draft: schema
        .object({
            /** The cells on a wide screen. */
            area: schema.object({ ...ScreenPlace.shape, ...ScreenSize.shape }),
            /** The widget the person points at, absent for none. */
            widget: ScreenWidget.omit({ place: true }).exactOptional(),
        })
        .exactOptional(),
});
/** The screen a person arranges, and the selected widgets. */
export type LocationScreen = schema.Infer<typeof LocationScreen>;

/** The most following objects an entry lists, 2 kB at 180 bytes each. */
export const NEXT_LIMIT = 10;

/** The fields of the state of a page, and of the object beside a page. */
const pageFields = {
    /** The objects, by the name of the route parameter addressing each. */
    objects: schema.record(schema.string(), ObjectReference),
    /** The objects the person selects in the entry, in the order they selected them. */
    selection: schema.array(ObjectReference).max(SELECTION_LENGTH),
    /** The object the person points at in the entry, such as the thread under the caret. */
    focus: ObjectReference.nullable(),
    /** The object whose details the page shows. */
    details: ObjectReference.nullable(),
    /** The list the entry shows, null for a page without one, absent until the page settles. */
    list: LocationList.nullable().exactOptional(),
    /** The screen the person arranges, null or absent outside an arrangement. */
    screen: LocationScreen.nullable().exactOptional(),
    /** The lists in the page's sections. */
    sections: schema.array(LocationList),
    /** Where the entry's page is scrolled to, null before the person scrolls it. */
    scroll: LocationScroll.nullable(),
    /** The objects that follow in the list the page came from. */
    next: schema.array(ObjectReference).max(NEXT_LIMIT).exactOptional(),
};

/** The fields of a view's history entry's state. */
const fields = {
    ...pageFields,
    /** The state of the object beside the page, absent without one. */
    peek: schema.object(pageFields).exactOptional(),
};

/** The schema of a history entry's state. */
const locationState = schema.object(fields);

/** The fields of an entry's state to replace, the others staying as they are. */
export const LocationChange = schema.object({
    objects: fields.objects.exactOptional(),
    selection: fields.selection.exactOptional(),
    focus: fields.focus.exactOptional(),
    list: fields.list,
    screen: fields.screen,
    sections: fields.sections.exactOptional(),
    scroll: fields.scroll.exactOptional(),
    details: fields.details.exactOptional(),
    next: fields.next,
    peek: fields.peek,
});
/** The fields of an entry's state to replace. */
export type LocationChange = schema.Infer<typeof LocationChange>;

/** The state of a view's history entry: the objects its path addresses, and the selection. */
export const LocationState = Object.assign(locationState, {
    /** Replace fields of the current entry's state, nothing for another key or an equal state. */
    update(navigation: Navigation, key: string, change: LocationChange): void {
        // leave another entry, and one that already has the fields
        const current = navigation.currentEntry;
        const before = LocationState.read(current);
        const state = { ...before, ...change } satisfies LocationState;
        if (current.key === key && canonicalize(state) !== canonicalize(before)) {
            navigation.updateCurrentEntry({ state });
        }
    },
    /** Read an entry's state, empty for a missing or outdated one. */
    read(entry: Pick<NavigationEntry, "state">): LocationState {
        return (
            locationState.safeParse(entry.state).data ?? {
                objects: {},
                selection: [],
                focus: null,
                sections: [],
                scroll: null,
                details: null,
            }
        );
    },
});
/** The state of a view's history entry: the objects its path addresses, and the selection. */
export type LocationState = schema.Infer<typeof locationState>;

/** The address of a view's page: its path, route, texts, objects and state. */
export interface ViewLocation<State extends schema.Object> {
    /** The path below the view, such as `/blog/hello`. */
    readonly path: string;
    /** The route. */
    readonly route: Route;
    /** The texts of the route's parameters in the path. */
    readonly texts: Readonly<Record<string, string>>;
    /** The objects the history entry keeps, by parameter. */
    readonly objects: Readonly<Record<string, ObjectReference>>;
    /** The view's own state. */
    readonly state: schema.Output<State>;
    /** The state every view keeps, such as the view of the route's list. */
    readonly query: ViewQuery;
}

/** Where to go: another route and its parameters, other state, or both. */
export type ViewDestination<State extends schema.Object, Declared extends RouteParameters> = {
    /** The state to change, over the current state on the same route, else over its defaults. */
    readonly state?: Partial<schema.Output<State>>;
    /** The state every view keeps to change, over the current one on the same route. */
    readonly query?: ViewQueryChange;
} & (
    | {
          /** The route, the current one when absent. */
          readonly route?: undefined;
          /** The parameters to change on the current route. */
          readonly parameters?: Readonly<Record<string, unknown>>;
      }
    | {
          /** The route. */
          readonly route: Route<Declared>;
          /** The arguments of its parameters, an object's row writing its key. */
          readonly parameters: RouteArguments<Declared>;
      }
);

/** How a move goes through history: a step back can undo, or one replacing the current entry. */
export interface NavigateOptions {
    /** Add an entry or replace the current one; other parameters add one, other state replaces. */
    readonly history?: "push" | "replace";
}

/** Move a view's page to another location, or write the address of one. */
export interface Navigate<State extends schema.Object> {
    /** Move the page to a destination. */
    <Declared extends RouteParameters>(
        destination: ViewDestination<State, Declared>,
        options?: NavigateOptions,
    ): void;
    /** Step back where the entry behind shows a destination's route and parameters, else move. */
    readonly up: <Declared extends RouteParameters>(
        destination: ViewDestination<State, Declared>,
    ) => void;
    /** Read the location of the previous entry, absent outside the view. */
    readonly previous: () => ViewLocation<State> | undefined;
    /** Show an object's destination beside the page. */
    readonly peek: <Declared extends RouteParameters>(
        destination: ViewDestination<State, Declared>,
    ) => void;
    /** Write the address of a destination below the page's origin. */
    readonly href: <Declared extends RouteParameters>(
        destination: ViewDestination<State, Declared>,
    ) => string;
    /** Read where the history is now, which the page shows once what it waits for has loaded. */
    readonly current: () => ViewLocation<State>;
}

/** Follow what a view's page shows, as its address and history say, and move it. */
export function useLocation<State extends schema.Object>(
    view: View<State>,
): [Accessor<ViewLocation<State>>, Navigate<State>] {
    // find the view's root and its log
    const { navigation } = useEnvironment();
    const { log } = TelemetryScope.of(import.meta.destack.package, useEnvironment().telemetry);
    const mount = view.render.mode === "static" ? null : useMount();
    const root = () => (mount === null ? "" : mount().context.root);
    const isPanel = () => mount !== null && typeof mount().host?.panel === "string";
    const find = (
        path: ViewPath,
        address: URL,
        objects: LocationState["objects"],
    ): ViewLocation<State> | undefined => {
        // show the first route whose pattern reads the path and its search,
        //  a panel beside an unknown path staying at the start
        const located = routePath(path, address);
        const matched = view.routes.find((each) => each.match(located) !== null);
        const isStart = path === "/" || isPanel();
        const route = matched ?? (isStart ? view.start() : undefined);
        if (route === undefined) {
            return undefined;
        }

        // take the texts and the entry's objects, none for a start read at the root
        const texts = route.match(located) ?? {};

        // read the view's state from a search it owns
        const queryTexts =
            route.search === "wildcard" ? {} : Object.fromEntries(address.searchParams);
        const state = view.readState(queryTexts);

        return {
            path,
            route,
            texts,
            objects,
            state,
            query: ViewQuery.read(queryTexts),
        };
    };
    const read = (url: string, objects: LocationState["objects"]): ViewLocation<State> => {
        // refuse a path outside the view's root
        const address = new URL(url);
        const path = ViewPath.relative(root(), address.pathname);
        if (path === undefined) {
            throw ViewError.of(
                "LOCATION_BROKEN",
                `path '${address.pathname}' is not below '${root()}'`,
            );
        }

        // refuse a path without a route
        const found = find(path, address, objects);
        if (found === undefined) {
            throw ViewError.of(
                "ROUTE_NOT_FOUND",
                `route of '${path}' in view '${view.name}' not found`,
            );
        }

        return found;
    };

    // follow the history entry of the page
    const page = usePageEntry();
    const entry = () => page.shown().entry;

    // read the location again only as the entry's address or objects change
    const url = createMemo(() => entry().url);
    const opened = createMemo(() => LocationState.read(entry()).objects, {
        equals: (before, after) =>
            before !== undefined && canonicalize(before) === canonicalize(after),
    });
    const location = createMemo(() => read(url(), opened()));

    // read the location of the entry before another
    const previousOf = ({ previous }: Pick<NavigationEntry, "previous">) => {
        const address = previous === null ? undefined : new URL(previous.url);
        const path = address && ViewPath.relative(root(), address.pathname);

        return previous === null || address === undefined || path === undefined
            ? undefined
            : find(path, address, LocationState.read(previous).objects);
    };

    // write a path's address
    const write = (path: string, state: [string, string][]) => {
        // keep the host's parameters below the root
        const hosted = ViewHost.parameters(new URL(untrack(entry).url));
        const query = new URLSearchParams([...hosted, ...state]).toString();
        const pathname = ViewPath.join(root(), path);
        const separator = pathname.includes("?") ? "&" : "?";

        return query === "" ? pathname : `${pathname}${separator}${query}`;
    };

    // write a destination's address and the objects its entry keeps
    const locate = <Declared extends RouteParameters>(
        destination: ViewDestination<State, Declared>,
    ) => {
        // take the destination's texts and objects over the current ones on the same route
        const current = location();
        const route: Route = destination.route ?? current.route;
        const isSameRoute = route === current.route;
        const given = destination.parameters ?? {};
        const kept = isSameRoute ? current.texts : {};
        const texts = { ...kept, ...route.texts(given) };
        const objects = { ...(isSameRoute ? current.objects : {}), ...route.objects(given) };

        // take its state over the current state on the same route, else over the defaults
        const base = isSameRoute ? current.state : view.state.parse({});
        const state =
            route.search === "wildcard" ? {} : view.writeState({ ...base, ...destination.state });

        // compare an object by its reference, as its address changes with its title
        const isSameParameters =
            isSameRoute &&
            Object.entries(texts).every(
                ([name, text]) =>
                    text === kept[name] ||
                    (objects[name] !== undefined &&
                        ObjectReference.isSame(objects[name], current.objects[name])),
            );

        // take its query over the current one on the same route, as parameters are
        const { peek, filter, ...shown } = current.query;
        const next = {
            ...(isSameRoute ? shown : {}),
            ...(isSameParameters && filter !== undefined ? { filter } : {}),
            ...destination.query,
        };
        const isSameLayout = next.layout === shown.layout && next.phase === shown.phase;
        const isSameList = isSameLayout && next.filter === filter;

        // leave the object beside the same page
        const isSamePage = isSameParameters && isSameLayout;
        const query =
            route.search === "wildcard"
                ? {}
                : ViewQuery.write({
                      ...(isSamePage && peek !== undefined ? { peek } : {}),
                      ...next,
                  });

        return {
            href: write(ViewRoute.write(route, texts), [
                ...Object.entries(state),
                ...Object.entries(query),
            ]),
            objects: Object.fromEntries(
                objectTexts(route, texts).flatMap(({ name }) => {
                    const object = objects[name];

                    return object === undefined ? [] : [[name, object] as const];
                }),
            ),
            route,
            texts,
            isSameRoute,
            isSameList,
            isSameParameters,
            isSamePage,
        };
    };

    // move to a destination, adding an entry for other parameters and replacing it for other state
    const move = <Declared extends RouteParameters>(
        destination: ViewDestination<State, Declared>,
        options: NavigateOptions = {},
    ) => {
        if (isServer) {
            throw ViewError.of("LOCATION_BROKEN", "a page moves in the browser only");
        }

        // read the address from the location the page has now, as an action reads it once
        const { href, objects, isSameRoute, isSameList, isSameParameters, isSamePage } = untrack(
            () => locate(destination),
        );
        const history = options.history ?? (isSameParameters ? "replace" : "push");

        // move with the path's objects and what the entry keeps on a replace
        const current = LocationState.read(navigation.currentEntry);
        const isReplace = history === "replace";
        const selection = isReplace ? current.selection : [];
        const focus = isReplace ? current.focus : null;
        const scroll = isReplace && isSameParameters ? current.scroll : null;
        const details = isReplace && isSameParameters ? current.details : null;

        // keep the list of the same page, and that the route's pages show none
        const isKept = isSameParameters || (isSameRoute && current.list === null);
        const reread = ({ limit, ...list }: LocationList): LocationList =>
            isSameList && limit !== undefined ? { ...list, limit } : list;
        const shown = current.list ? reread(current.list) : current.list;
        const list = isKept && shown !== undefined ? { list: shown } : undefined;
        const sections = isSameParameters ? current.sections.map(reread) : [];
        const peek = isSamePage && current.peek !== undefined ? { peek: current.peek } : undefined;

        // log the move, then move
        log.info("destack.view.navigate", {
            "url.path": new URL(href, navigation.currentEntry.url).pathname,
            "destack.navigation.history": history,
        });
        navigation.navigate(href, {
            history,
            state: {
                objects,
                selection,
                focus,
                sections,
                scroll,
                details,
                ...list,
                ...peek,
            } satisfies LocationState,
        });
    };
    const navigate = Object.assign(move, {
        up: <Declared extends RouteParameters>(destination: ViewDestination<State, Declared>) => {
            // compare each parameter, an object by its reference as a path may have its key
            const { route, texts, objects } = untrack(() => locate(destination));
            const before = previousOf(navigation.currentEntry);
            const isBehind =
                before?.route === route &&
                Object.entries(texts).every(([name, text]) => {
                    const object = objects[name];

                    return (
                        text === before.texts[name] ||
                        (object !== undefined &&
                            ObjectReference.isSame(object, before.objects[name]))
                    );
                });

            // step back to it, else add an entry
            if (isBehind) {
                navigation.back();
            } else {
                move(destination, { history: "push" });
            }
        },
        previous: () => previousOf(entry()),
        peek: <Declared extends RouteParameters>(destination: ViewDestination<State, Declared>) => {
            // open it here where the page is beside another already
            if (navigation instanceof PeekNavigation) {
                move(destination, { history: "push" });
            }
            // show it beside the page
            else {
                const { href, objects } = untrack(() => locate(destination));
                new PeekNavigation(navigation, view, root()).open(href, objects);
            }
        },
        href: <Declared extends RouteParameters>(destination: ViewDestination<State, Declared>) =>
            locate(destination).href,
        current: () => {
            // follow each move, also while the page waits for it
            page.current();
            const { url: address, state } = navigation.currentEntry;

            return read(address, LocationState.read({ state }).objects);
        },
    });

    return [location, navigate];
}

/** Write the path a route matches: the one below the view, with the search its hosts leave. */
function routePath(path: ViewPath, address: URL): string {
    const search = new URLSearchParams(
        [...address.searchParams].filter(([name]) => !HOSTED_PARAMETERS.has(name)),
    ).toString();

    return search === "" ? path : `${path}?${search}`;
}

/** List a route's object parameters with their types and the texts a path gives them. */
function objectTexts(
    route: Route,
    texts: Readonly<Record<string, string>>,
): { readonly name: string; readonly type: ObjectType; readonly text: string }[] {
    return Object.entries(route.parameters).flatMap(([name, parameter]) =>
        parameter instanceof ObjectType
            ? [{ name, type: parameter, text: present(texts[name], `the text of '${name}'`) }]
            : [],
    );
}
