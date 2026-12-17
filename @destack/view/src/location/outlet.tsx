import type { JSX } from "@solidjs/web";
import { creating, ObjectType, Place } from "@destack/object";
import { canonicalize, present, type schema } from "@destack/schema";
import * as style from "@destack/style";
import { ObjectReference } from "@destack/sync";
import {
    type Accessor,
    type Component,
    createComponent,
    createEffect,
    createMemo,
    onCleanup,
    untrack,
    createContext,
    useContext,
} from "solid-js";
import type { Screen, View } from "../declare/view.ts";
import { ViewBoundary } from "../page/mount.ts";
import { onBrowser } from "../solid/browser.ts";
import { useActions } from "../page/action.ts";
import { ViewError } from "../error/error.ts";
import { ObjectLookupContext, useEnvironment } from "../page/context.ts";
import type { ObjectLookup } from "../scope/lookup.ts";
import { type Shell, useShell } from "../frame/shell.tsx";
import { useLocale } from "../page/locale.ts";
import { useObject } from "../scope/lookup.ts";
import { useActionContext, useClient, useQuery } from "../scope/query.ts";
import { ViewLoading, ViewTrashed } from "../page/status.tsx";
import { Show } from "../solid/flow.ts";
import { Loading } from "../solid/loading.ts";
import { LocationState, type Navigate, useLocation, type ViewLocation } from "./location.ts";

/** The styles of an outlet. */
const styles = style.create({
    // fill the frame like its screens
    screen: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minInlineSize: 0,
        minBlockSize: 0,
        // take a lost focus without a ring
        outline: "none",
    },
});

/** The location of the nearest outlet's screen and its navigation, null outside one. */
const OutletContext = createContext<
    readonly [Accessor<ViewLocation<schema.Object>>, Navigate<schema.Object>] | null
>(null);

/** Read the location of the nearest outlet's screen and its navigation, as useLocation does. */
export function useOutlet(): readonly [
    Accessor<ViewLocation<schema.Object>>,
    Navigate<schema.Object>,
] {
    return present(useContext(OutletContext), "an outlet around");
}

/** The properties of an outlet. */
export interface OutletProperties<State extends schema.Object> {
    /** The view whose screens the outlet shows. */
    readonly view: View<State>;
}

/** Show the view's screen for the page's location, acting on the objects it opens. */
export function Outlet<State extends schema.Object>(
    properties: OutletProperties<State>,
): JSX.Element {
    // place each object the screen opens as current
    const [location, navigate] = useLocation(properties.view);
    const parameters = useParameters(location);
    const objects = () => Object.values(location().screen.objects(parameters()));
    const actions = useActions();
    onCleanup(actions.place(() => Place.current(...objects())));

    // create objects of the type the screen lists, else of the listed type it opens, where no list is nearer
    onCleanup(
        actions.place(() => {
            const type = location().screen.creation(properties.view);

            return type === undefined ? new Place() : new Place().with(creating(type), {});
        }),
    );

    // move a lost focus into the screen once each move to another path settles
    let root: HTMLDivElement | undefined;
    onBrowser(() => {
        const path = createMemo(() => location().path);
        createEffect(path, () => restoreFocus(present(root, "the outlet's screen")), {
            defer: true,
        });
    });

    // keep the path's looked up objects in its entry for the panels
    const { navigation } = useEnvironment();
    onBrowser(() => {
        createEffect(parameters, (values) => {
            const kept = untrack(location);
            const addressed = kept.screen.objects(values);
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
            followShell(properties.view, () => location().screen, objects, navigate, shell);
        }
    });

    // show a screen's failure and wait inside the outlet, so the frame around it stays
    return createComponent(OutletContext, {
        value: [location, navigate] as const,
        get children() {
            // show the screen's component, anew for each screen, below the outlet's location
            const screen = createMemo(() => location().screen);
            const shown = createMemo(() =>
                createComponent(screenComponent(screen().component), { parameters: parameters() }),
            );

            return (
                <div
                    ref={(created) => void (root = created)}
                    tabindex="-1"
                    {...style.attrs(styles.screen)}
                >
                    {createComponent(ViewBoundary, {
                        view: properties.view,
                        get children() {
                            return shown();
                        },
                    })}
                </div>
            );
        },
    });
}

/** Show the screen's object in the trash, else fail the screen as missing it. */
export function NotFound(properties: { readonly object: ObjectReference }): JSX.Element {
    // read the object's type from the screen that opens it, which stays for the screen's lifetime
    const [location] = useOutlet();
    const { object } = properties;
    const type = present(
        Object.values(untrack(location).screen.parameters)
            .filter((parameter) => parameter instanceof ObjectType)
            .find((each) => each.name === object.type && each.package.id === object.packageId),
        `the type of the screen's ${object.type}`,
    );

    // fail at once for a type without a trash
    if (type.lifecycle.trashable === undefined) {
        return <Missing object={object} />;
    }

    // look for the object in the type's trash
    const client = useClient({ trashed: type });
    const found = useQuery(() =>
        client.trashed.findFirst({ where: { id: object.id }, deleted: "only" }),
    );

    // hold the place while the trash loads, apart from the screen it replaces
    return (
        <Loading fallback={<ViewLoading />}>
            <Show when={found()} fallback={<Missing object={object} />}>
                <ViewTrashed type={type} />
            </Show>
        </Loading>
    );
}

/** Fail the screen as missing its object. */
function Missing(properties: { readonly object: ObjectReference }): JSX.Element {
    const { type, id } = properties.object;
    throw ViewError.of("OBJECT_NOT_FOUND", `${type} '${id}' not found`);
}

/** Focus a screen's first autofocus element, else the screen, where the focus is lost. */
function restoreFocus(root: HTMLElement): void {
    // keep a focus the person holds, as on a panel or the frame around
    const { activeElement, body } = root.ownerDocument;
    if (activeElement !== null && activeElement !== body) {
        return;
    }

    // focus the first autofocus element, else the screen
    const candidate = root.querySelector("[autofocus]");
    if (candidate instanceof HTMLElement) {
        candidate.focus();
    } else {
        root.focus({ preventScroll: true });
    }
}

/** Read the screen's parameters, looking up the objects the entry lacks. */
function useParameters<State extends schema.Object>(
    location: Accessor<ViewLocation<State>>,
): Accessor<Readonly<Record<string, unknown>>> {
    const lookup = useContext(ObjectLookupContext);

    // read them anew only when they change
    return createMemo(
        () => {
            // read the parameters once every object is known
            const { path, screen, texts, objects } = location();
            const read = (found: Readonly<Record<string, ObjectReference>>) =>
                present(screen.read(texts, found), `the parameters of '${path}'`);
            const missing = Object.entries(screen.parameters).flatMap(([name, parameter]) =>
                parameter instanceof ObjectType && objects[name] === undefined
                    ? [[name, parameter] as const]
                    : [],
            );
            if (missing.length === 0) {
                return read(objects);
            }

            // look up the rest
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

/** Take a screen's component as one of the values it reads from paths by its own parameters. */
function screenComponent(
    component: Component<never>,
): Component<{ readonly parameters: Readonly<Record<string, unknown>> }> {
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the screen reads these values by the parameters `defineScreen` typed its component with
    return component as Component<{ readonly parameters: Readonly<Record<string, unknown>> }>;
}

/** Tell the shell what the app shows, and move the app to the objects it asks for. */
function followShell<State extends schema.Object>(
    view: View<State>,
    screen: Accessor<Screen>,
    objects: Accessor<readonly ObjectReference[]>,
    navigate: Navigate<State>,
    shell: Shell,
): void {
    // read the innermost object the screen shows
    const current = createMemo(() => objects().at(-1));

    // tell the current object's title and icon, else the app's title at its start or the screen's, once each changes
    const object = useObject(current);
    const context = useActionContext();
    const localization = useLocale();
    const document = createMemo(
        () => {
            // title the view's start by its app, as the shell presents it
            const found = object();
            const app = shell.app();
            if (found === undefined && app !== null && screen() === view.start()) {
                return { title: app.title, icon: null, object: null };
            }
            // title another screen without an object by its own title
            else if (found === undefined) {
                return { title: screen().title(localization()), icon: null, object: null };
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

    // move to the screen showing an object of its type, for the shell
    onCleanup(
        shell.route((target) => {
            // show the first screen for the target's type, else fail
            const destination = view.destination(target);
            if (destination === undefined) {
                throw ViewError.of(
                    "SCREEN_NOT_FOUND",
                    `screen of ${target.type} '${target.id}' in view '${view.name}' not found`,
                );
            }
            navigate(destination, { history: "push" });
        }),
    );
}
