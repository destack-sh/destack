import { isServer } from "@solidjs/web";
import { ObjectType } from "@destack/object";
import type { NavigationEntry } from "@destack/environment/browser";
import { present, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { type Accessor, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import { ViewScreen } from "@destack/package/manifest";
import {
    ViewQuery,
    type Screen,
    type ScreenArguments,
    type ScreenParameters,
    type View,
} from "../declare/view.ts";
import { ViewError } from "../error/error.ts";
import { useEnvironment, useMount, ViewHost } from "../page/context.ts";

/** The most objects one entry selects: a large canvas whole, about 1 MB of references. */
const SELECTION_LENGTH = 10_000;

/** The state of a view's history entry: the objects its path addresses, and the selection. */
/** The schema of a view's history entry's state. */
const locationState = schema.object({
    /** The objects, by the name of the screen parameter addressing each. */
    objects: schema.record(schema.string(), ObjectReference),
    /** The objects the person selects in the entry, in the order they selected them. */
    selection: schema.array(ObjectReference).max(SELECTION_LENGTH),
});

/** The state of a view's history entry: the objects its path addresses, and the selection. */
export const LocationState = Object.assign(locationState, {
    /** Read what an entry's state inspects: its selection, else its objects. */
    inspected(state: schema.Infer<typeof locationState> | null): readonly ObjectReference[] {
        return state === null
            ? []
            : state.selection.length > 0
              ? state.selection
              : Object.values(state.objects);
    },
    /** Read an entry's state, empty for an entry without state. */
    read(entry: NavigationEntry): LocationState {
        return entry.state === undefined || entry.state === null
            ? { objects: {}, selection: [] }
            : LocationState.parse(entry.state);
    },
});
/** The state of a view's history entry: the objects its path addresses, and the selection. */
export type LocationState = schema.Infer<typeof LocationState>;

/** The address of a view's page: its path, screen, texts, objects and state. */
export interface ViewLocation<State extends schema.Object> {
    /** The path below the view, such as `/blog/hello`. */
    readonly path: string;
    /** The screen. */
    readonly screen: Screen;
    /** The texts of the screen's parameters in the path. */
    readonly texts: Readonly<Record<string, string>>;
    /** The objects the history entry keeps, by parameter. */
    readonly objects: Readonly<Record<string, ObjectReference>>;
    /** The view's own state. */
    readonly state: schema.Output<State>;
    /** The state every view keeps, such as the view of the screen's list. */
    readonly query: ViewQuery;
}

/** Where to go: another screen and its parameters, other state, or both. */
export type ViewDestination<State extends schema.Object, Declared extends ScreenParameters> = {
    /** The state to change, over the current state on the same screen, else over its defaults. */
    readonly state?: Partial<schema.Output<State>>;
    /** The state every view keeps to change, over the current one on the same screen. */
    readonly query?: ViewQuery;
} & (
    | {
          /** The screen, the current one when absent. */
          readonly screen?: undefined;
          /** The parameters to change on the current screen. */
          readonly parameters?: Readonly<Record<string, unknown>>;
      }
    | {
          /** The screen. */
          readonly screen: Screen<Declared>;
          /** The arguments of its parameters, an object's row writing its key. */
          readonly parameters: ScreenArguments<Declared>;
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
    <Declared extends ScreenParameters>(
        destination: ViewDestination<State, Declared>,
        options?: NavigateOptions,
    ): void;
    /** Write the address of a destination below the page's origin. */
    readonly href: <Declared extends ScreenParameters>(
        destination: ViewDestination<State, Declared>,
    ) => string;
}

/** Follow what a view's page shows, as its address and history say, and move it. */
export function useLocation<State extends schema.Object>(
    view: View<State>,
): [Accessor<ViewLocation<State>>, Navigate<State>] {
    // find the view's root: a site's origin, the installation's for a main view, else the view's name
    const { navigation } = useEnvironment();
    const mount = view.render.mode === "static" ? null : useMount();
    const context = () => (mount === null ? null : mount().context);
    const isMain = view.categories.includes("main");
    const named = () => {
        const mounted = context();

        return mounted === null ? "" : `${mounted.base}/${mounted.view}`;
    };
    const root = () => (isMain ? (context()?.base ?? "") : named());
    const below = (pathname: string): string => {
        // read the path below the view's name
        const prefix = named();
        const base = context()?.base;
        if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
            return pathname.slice(prefix.length) || "/";
        }
        // read the path of a main view without its name
        else if (isMain && base !== undefined && pathname.startsWith(`${base}/`)) {
            return pathname.slice(base.length);
        }
        // refuse a path of another view
        else {
            throw ViewError.of("LOCATION_BROKEN", `path '${pathname}' is not below '${prefix}'`);
        }
    };
    const read = (entry: NavigationEntry): ViewLocation<State> => {
        // show the first screen whose pattern reads the path, and the view's start at its root
        const address = new URL(entry.url);
        const path = below(address.pathname);
        const queryTexts = Object.fromEntries(address.searchParams);
        const state = view.readState(queryTexts);
        const matched = view.screens.find((each) => ViewScreen.match(each, path) !== null);
        const screen = matched ?? (path === "/" ? view.start() : undefined);
        if (screen === undefined) {
            throw ViewError.of(
                "SCREEN_NOT_FOUND",
                `screen of '${path}' in view '${view.name}' not found`,
            );
        }

        // take the texts and the entry's objects, none for a start read at the root
        const texts = ViewScreen.match(screen, path) ?? {};

        return {
            path,
            screen,
            texts,
            objects: LocationState.read(entry).objects,
            state,
            query: ViewQuery.read(queryTexts),
        };
    };

    // follow each history entry in the browser, and the requested one on the server
    const [entry, setEntry] = createSignal(navigation.currentEntry, { ownedWrite: true });
    if (!isServer) {
        const subscription = navigation.on(({ entry: next }) => setEntry(next));
        onCleanup(() => subscription[Symbol.dispose]());
    }
    const location = createMemo(() => read(entry()));

    // write the address of a path below the view with its state,
    //  keeping the parameters the host gave, which a reload reads again
    const write = (path: string, state: [string, string][]) => {
        const hosted = ViewHost.parameters(new URL(untrack(entry).url));
        const query = new URLSearchParams([...hosted, ...state]).toString();

        return query === "" ? `${root()}${path}` : `${root()}${path}?${query}`;
    };

    // write a destination's address and the objects its entry keeps
    const locate = <Declared extends ScreenParameters>(
        destination: ViewDestination<State, Declared>,
    ) => {
        // take the destination's texts and objects over the current ones on the same screen
        const current = location();
        const screen: Screen = destination.screen ?? current.screen;
        const isSameScreen = screen === current.screen;
        const given = destination.parameters ?? {};
        const kept = isSameScreen ? (ViewScreen.match(screen, current.path) ?? {}) : {};
        const texts = { ...kept, ...screen.texts(given) };
        const objects = { ...(isSameScreen ? current.objects : {}), ...screen.objects(given) };

        // take its state over the current state on the same screen, else over the defaults
        const base = isSameScreen ? current.state : view.state.parse({});
        const state = view.writeState({ ...base, ...destination.state });

        // take its query over the current one on the same screen, as parameters are
        const query = ViewQuery.write({
            ...(isSameScreen ? current.query : {}),
            ...destination.query,
        });

        return {
            href: write(ViewScreen.write(screen, texts), [
                ...Object.entries(state),
                ...Object.entries(query),
            ]),
            objects: Object.fromEntries(
                objectTexts(screen, texts).flatMap(({ name }) => {
                    const object = objects[name];

                    return object === undefined ? [] : [[name, object] as const];
                }),
            ),
            isSameParameters: isSameScreen && JSON.stringify(texts) === JSON.stringify(kept),
        };
    };

    // move to a destination, adding an entry for other parameters and replacing it for other state
    const move = <Declared extends ScreenParameters>(
        destination: ViewDestination<State, Declared>,
        options: NavigateOptions = {},
    ) => {
        if (isServer) {
            throw ViewError.of("LOCATION_BROKEN", "a page moves in the browser only");
        }

        // read the address from the location the page has now, as an action reads it once
        const { href, objects, isSameParameters } = untrack(() => locate(destination));
        const history = options.history ?? (isSameParameters ? "replace" : "push");

        // move with the objects the path addresses, and on a replace with the selection
        const current = LocationState.read(navigation.currentEntry);
        const selection = history === "replace" ? current.selection : [];
        navigation.navigate(href, {
            history,
            state: { objects, selection } satisfies LocationState,
        });
    };
    const navigate = Object.assign(move, {
        href: <Declared extends ScreenParameters>(destination: ViewDestination<State, Declared>) =>
            locate(destination).href,
    });

    return [location, navigate];
}

/** List a screen's object parameters with their types and the texts a path gives them. */
function objectTexts(
    screen: Screen,
    texts: Readonly<Record<string, string>>,
): { readonly name: string; readonly type: ObjectType; readonly text: string }[] {
    return Object.entries(screen.parameters).flatMap(([name, parameter]) =>
        parameter instanceof ObjectType
            ? [{ name, type: parameter, text: present(texts[name], `the text of '${name}'`) }]
            : [],
    );
}
