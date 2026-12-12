import { isServer } from "@solidjs/web";
import { ObjectType } from "@destack/object";
import type { NavigationEntry } from "@destack/environment/browser";
import { present, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { type Accessor, createMemo, createSignal, onCleanup, untrack, useContext } from "solid-js";
import { ViewScreen } from "@destack/package/manifest";
import type { Screen, ScreenArguments, ScreenParameters, View } from "../declare/view.ts";
import { ViewError } from "../error/error.ts";
import { ObjectLookupContext, useEnvironment, useMount, ViewHost } from "../page/context.ts";
import type { ObjectLookup } from "../scope/lookup.ts";

/** The state a history entry of a view keeps: the objects its path addresses, by parameter. */
export const LocationState = schema.object({
    /** The objects, by the name of the screen parameter addressing each. */
    objects: schema.record(schema.string(), ObjectReference),
});
/** The state a history entry of a view keeps: the objects its path addresses, by parameter. */
export type LocationState = schema.Infer<typeof LocationState>;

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
    const read = (entry: NavigationEntry): ViewLocation<State> | Promise<ViewLocation<State>> => {
        // show the first screen whose pattern reads the path
        const address = new URL(entry.url);
        const path = below(address.pathname);
        const state = view.readState(Object.fromEntries(address.searchParams));
        const screen = view.screens.find((each) => ViewScreen.match(each, path) !== null);
        if (screen === undefined) {
            throw ViewError.of(
                "SCREEN_NOT_FOUND",
                `screen of '${path}' in view '${view.name}' not found`,
            );
        }

        // take the objects its texts address from the entry, else from the host's first address
        const texts = present(ViewScreen.match(screen, path), `the texts of '${path}'`);
        const located = (objects: Readonly<Record<string, ObjectReference>>) => ({
            path,
            screen,
            parameters: present(screen.read(path, objects), `the parameters of '${path}'`),
            state,
        });
        const references = entryObjects(entry, first);
        const addressed = objectTexts(screen, texts);
        if (addressed.every(({ name }) => references[name] !== undefined)) {
            return located(references);
        }

        // resolve the rest through the replica, until the next read
        const stopping = new AbortController();
        onCleanup(() => stopping.abort());
        const resolving = addressed.map(async ({ name, type, text }) => {
            const found =
                references[name] ??
                (await requireLookup(lookup, path).resolve(type, text, stopping.signal));

            return [name, found] as const;
        });

        return Promise.all(resolving).then((objects) => located(Object.fromEntries(objects)));
    };

    // take the objects the host resolved for the page's first address
    const lookup = useContext(ObjectLookupContext);
    const first = { url: navigation.currentEntry.url, objects: context()?.objects ?? {} };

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
            objects: Object.fromEntries(
                objectTexts(screen, texts).map(({ name }) => [
                    name,
                    present(objects[name], `the object of parameter '${name}'`),
                ]),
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

        // move, the entry keeping the objects it addresses so reading it needs no lookup
        navigation.navigate(href, { history, state: { objects } satisfies LocationState });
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

/** Read the objects an entry keeps, else those the host resolved for the page's first address. */
function entryObjects(
    entry: NavigationEntry,
    first: { readonly url: string } & LocationState,
): Readonly<Record<string, ObjectReference>> {
    // read the entry's own state
    if (entry.state !== undefined && entry.state !== null) {
        return LocationState.parse(entry.state).objects;
    }
    // take the host's objects at the page's first address
    else if (entry.url === first.url) {
        return first.objects;
    }
    // leave every object to resolve
    else {
        return {};
    }
}

/** Take the object lookup a path's objects resolve through, failing outside a mounted view. */
function requireLookup(lookup: ObjectLookup | null, path: string): ObjectLookup {
    if (lookup === null) {
        throw ViewError.of(
            "LOCATION_BROKEN",
            `path '${path}' addresses objects, which only a mounted view looks up`,
        );
    }

    return lookup;
}
