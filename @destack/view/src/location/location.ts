import { isServer } from "@solidjs/web";
import { present, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { type Accessor, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import { ViewScreen } from "@destack/package/manifest";
import type { Screen, ScreenArguments, ScreenParameters, View } from "../declare/view.ts";
import { ViewError } from "../error/error.ts";
import { useEnvironment, useMount, ViewHost } from "../page/context.ts";

/** What a history entry keeps of its location: the objects its address opens, by parameter. */
const EntryState = schema.object({
    /** The objects, by the parameter of the screen showing them. */
    objects: schema.record(schema.string(), ObjectReference),
});

/** What a view's page shows: its path, the screen reading it, its values, and the view's state. */
export interface ViewLocation<State extends schema.Object> {
    /** The path below the view, such as `/blog/hello`. */
    readonly path: string;
    /** The screen. */
    readonly screen: Screen;
    /** The values of the screen's parameters. */
    readonly parameters: Readonly<Record<string, unknown>>;
    /** The view's own state. */
    readonly state: schema.Output<State>;
}

/** Where to go: another screen and its parameters, other state, or both. */
export type ViewDestination<State extends schema.Object, Declared extends ScreenParameters> = {
    /** The state to change, over the current state on the same screen, else over its defaults. */
    readonly state?: Partial<schema.Output<State>>;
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
    /** Move the page to a path below the view, with the objects its screen shows. */
    readonly path: (
        path: string,
        objects: Readonly<Record<string, ObjectReference>>,
        options?: NavigateOptions,
    ) => void;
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
    const read = (url: string, state: unknown): ViewLocation<State> => {
        // take the entry's objects, the opened ones for an entry without any
        const kept = EntryState.safeParse(state);
        const objects = kept.success ? kept.data.objects : (context()?.objects ?? {});
        const address = new URL(url);
        const path = below(address.pathname);

        // show the first screen that reads the path
        for (const screen of view.screens) {
            const parameters = screen.read(path, objects);
            if (parameters !== null) {
                const texts = Object.fromEntries(address.searchParams);

                return { path, screen, parameters, state: view.readState(texts) };
            }
        }
        throw ViewError.of(
            "SCREEN_NOT_FOUND",
            `screen of '${path}' in view '${view.name}' not found`,
        );
    };

    // follow each history entry in the browser, and the requested one on the server
    const [entry, setEntry] = createSignal(navigation.currentEntry, { ownedWrite: true });
    if (!isServer) {
        const subscription = navigation.on((next) => setEntry(next));
        onCleanup(() => subscription[Symbol.dispose]());
    }
    const location = createMemo(() => read(entry().url, entry().state));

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
        const kept = isSameScreen
            ? present(ViewScreen.match(screen, current.path), "the path")
            : {};
        const texts = { ...kept, ...screen.texts(given) };
        const objects = {
            ...(isSameScreen ? screen.objects(current.parameters) : {}),
            ...screen.objects(given),
        };

        // take its state over the current state on the same screen, else over the defaults
        const base = isSameScreen ? current.state : view.state.parse({});
        const state = view.writeState({ ...base, ...destination.state });

        return {
            href: write(ViewScreen.write(screen, texts), Object.entries(state)),
            objects,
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
        navigation.navigate(href, { history, state: { objects } });
    };

    // move to a path below the view, adding an entry unless asked to replace it
    const moveTo = (
        path: string,
        objects: Readonly<Record<string, ObjectReference>>,
        options: NavigateOptions = {},
    ) => {
        if (isServer) {
            throw ViewError.of("LOCATION_BROKEN", "a page moves in the browser only");
        }

        // write the address below the mount the page has now
        const href = untrack(() => write(path, []));
        navigation.navigate(href, { history: options.history ?? "push", state: { objects } });
    };
    const navigate = Object.assign(move, {
        href: <Declared extends ScreenParameters>(destination: ViewDestination<State, Declared>) =>
            locate(destination).href,
        path: moveTo,
    });

    return [location, navigate];
}
