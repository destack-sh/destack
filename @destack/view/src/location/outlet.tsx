import type { JSX } from "@solidjs/web";
import { creating, ObjectInput, Place } from "@destack/object";
import { present, type schema } from "@destack/schema";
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
import { FrameLocation } from "../frame/method.ts";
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
            const opened = Object.values(location().parameters).flatMap((value) => {
                const parsed = ObjectReference.safeParse(value);

                return parsed.success ? [parsed.data] : [];
            });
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

    // show the screen's component, which the view loaded with its root, with the parameters
    //  of its own location, which a shown screen keeps while the next one loads
    const screens = present(useContext(ScreensContext), "the screens of a mounted view");
    const shown = createMemo(() => {
        const { screen, parameters } = location();
        const component = present(
            screens.components.get(screen),
            `the component of screen '${screen.path}'`,
        );

        return createComponent(screenComponent(component), { parameters });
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

    // tell the shell framing the app where it is and what it shows, and move for it
    const shell = useShell();
    onBrowser(() => {
        if (shell !== null) {
            shell.follow(
                () => FrameLocation.of(location()),
                (at) => navigate.path(at.path, at.objects, { history: "push" }),
            );
            followShell(properties.view, location, navigate, shell);
        }
    });

    // show a screen's failure and wait inside the outlet, so the frame around it stays
    return screens.guard(() => shown());
}

/** Focus the first autofocus element, else the page, unless focus moved since the move began. */
function resetFocus(focused: Element | null): void {
    // keep a focus the person or the screen moved
    if (document.activeElement !== focused) {
        return;
    }

    // focus the first autofocus element, else the page
    const candidate = document.querySelector("[autofocus]");
    if (candidate instanceof HTMLElement) {
        candidate.focus();
    } else if (focused instanceof HTMLElement) {
        focused.blur();
    }
}

/** Take a screen's component as one of the values it reads from paths by its own parameters. */
function screenComponent(
    component: Component<never>,
): Component<{ readonly parameters: Readonly<Record<string, unknown>> }> {
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the screen reads these values by the parameters `defineScreen` typed its component with
    return component as Component<{ readonly parameters: Readonly<Record<string, unknown>> }>;
}

/** Tell the shell where the app is and what it shows, and move the app to objects for it. */
function followShell<State extends schema.Object>(
    view: View<State>,
    location: Accessor<ViewLocation<State>>,
    navigate: Navigate<State>,
    shell: Shell,
): void {
    // read the innermost object the screen shows
    const shown = createMemo(() => FrameLocation.object(FrameLocation.of(location())));

    // tell the shown object's title and icon, else the view's title
    const object = useObject(() => shown() ?? undefined);
    const context = useActionContext();
    const localization = useLocale();
    createEffect(
        () => {
            // fall back to the view's title without an object
            const found = object();
            if (found === undefined) {
                return { title: localization.render(view.title), icon: null };
            }

            // present the object as its type does
            const appearance = found.type.appearance(found.row, context(), localization);

            return { title: appearance.title, icon: appearance.icon ?? null };
        },
        (document) => shell.describe(document),
    );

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
