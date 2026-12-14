import type { JSX } from "@solidjs/web";
import { creating, ObjectInput, ObjectType, Place } from "@destack/object";
import { canonicalize, present, type schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import {
    type Accessor,
    type Component,
    createComponent,
    createEffect,
    createMemo,
    onCleanup,
    useContext,
} from "solid-js";
import { ScreensContext, type View } from "../declare/view.ts";
import { onBrowser } from "../solid/browser.ts";
import { useActions } from "../page/action.ts";
import { ViewError } from "../error/error.ts";
import { ObjectLookupContext } from "../page/context.ts";
import type { ObjectLookup } from "../scope/lookup.ts";
import { type Shell, useShell } from "../frame/shell.tsx";
import { useLocale } from "../page/locale.ts";
import { useObject } from "../scope/lookup.ts";
import { useActionContext } from "../scope/query.ts";
import { type Navigate, useLocation, type ViewLocation } from "./location.ts";

/** The properties of an outlet. */
export interface OutletProperties<State extends schema.Object> {
    /** The view whose screens the outlet shows. */
    readonly view: View<State>;
}

/** Show the view's screen for the page's location, acting on the objects it opens. */
export function Outlet<State extends schema.Object>(
    properties: OutletProperties<State>,
): JSX.Element {
    // act on each object the screen opens as the current one of its type
    const [location, navigate] = useLocation(properties.view);
    const actions = useActions();
    onCleanup(
        actions.place(() => {
            const opened = Object.values(location().objects);
            const values = opened.map(
                (object) => [ObjectInput.keyOf("current", object), object] as const,
            );

            return new Place(new Map(values));
        }),
    );

    // create objects of the type the screen lists, else of the listed type it opens, where no list is nearer
    onCleanup(
        actions.place(() => {
            const type = location().screen.creation(properties.view);

            return type === undefined ? new Place() : new Place().with(creating(type), {});
        }),
    );

    // show the screen's component with the parameters of its own location
    const screens = present(useContext(ScreensContext), "the screens of a mounted view");
    const parameters = useParameters(location);
    const shown = createMemo(() => {
        // take the screen's component
        const { screen } = location();
        const component = present(
            screens.components.get(screen),
            `the component of screen '${screen.path}'`,
        );

        return createComponent(screenComponent(component), { parameters: parameters() });
    });

    // reset focus once each move to another path settles, as the Navigation API's focusReset does
    onBrowser(() => {
        const path = createMemo(() => location().path);
        const focusedAtMove = () => {
            path();

            return document.activeElement;
        };
        createEffect(focusedAtMove, resetFocus, { defer: true });
    });

    // tell the shell framing the app what it shows, and show the objects it asks for
    const shell = useShell();
    onBrowser(() => {
        if (shell !== null) {
            followShell(properties.view, location, navigate, shell);
        }
    });

    // show a screen's failure and wait inside the outlet, so the frame around it stays
    return screens.guard(() => shown());
}

/** Fail the screen around as finding no object at its address, which its outlet shows. */
export function NotFound(properties: { readonly object: ObjectReference }): JSX.Element {
    const { type, id } = properties.object;
    throw ViewError.of("OBJECT_NOT_FOUND", `${type} '${id}' not found`);
}

/** Focus the first autofocus element, else the page, unless focus moved since the move began. */
function resetFocus(focused: Element | null): void {
    // keep a focus the person or the screen moved
    if (document.activeElement !== focused) {
        return;
    }

    // focus the first shown autofocus element, else the page
    const candidate = [...document.querySelectorAll<HTMLElement>("[autofocus]")].find((element) =>
        element.checkVisibility({ visibilityProperty: true }),
    );
    if (candidate !== undefined) {
        candidate.focus();
    } else if (focused instanceof HTMLElement) {
        focused.blur();
    }
}

/** Follow the screen's parameter values, and look up missing objects. */
function useParameters<State extends schema.Object>(
    location: Accessor<ViewLocation<State>>,
): Accessor<Readonly<Record<string, unknown>>> {
    const lookup = useContext(ObjectLookupContext);

    return createMemo(() => {
        // read the values when every object is known
        const { path, screen, texts, objects } = location();
        const read = (found: Readonly<Record<string, ObjectReference>>) =>
            present(screen.read(path, found), `the parameters of '${path}'`);
        const missing = Object.entries(screen.parameters).flatMap(([name, parameter]) =>
            parameter instanceof ObjectType && objects[name] === undefined
                ? [[name, parameter] as const]
                : [],
        );
        if (missing.length === 0) {
            return read(objects);
        }

        // look the rest up through the replica, until the next read
        const stopping = new AbortController();
        onCleanup(() => stopping.abort());
        const resolving = missing.map(async ([name, type]) => {
            const text = present(texts[name], `the text of '${name}'`);
            const found = await requireLookup(lookup, path).resolve(type, text, stopping.signal);

            return [name, found] as const;
        });

        return Promise.all(resolving).then((found) =>
            read({ ...objects, ...Object.fromEntries(found) }),
        );
    });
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
    location: Accessor<ViewLocation<State>>,
    navigate: Navigate<State>,
    shell: Shell,
): void {
    // read the innermost object the screen shows
    const shown = createMemo(() => Object.values(location().objects).at(-1));

    // tell the shown object's title and icon, else the view's title, once each changes
    const object = useObject(shown);
    const context = useActionContext();
    const localization = useLocale();
    const document = createMemo(
        () => {
            // fall back to the view's title without an object
            const found = object();
            if (found === undefined) {
                return { title: localization().render(view.title), icon: null, object: null };
            }

            // present the object as its type does
            const appearance = found.type.appearance(found.row, context(), localization());

            return {
                title: appearance.title,
                icon: appearance.icon ?? null,
                object: present(shown(), "the shown object"),
            };
        },
        { equals: (before, after) => canonicalize(before) === canonicalize(after) },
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
