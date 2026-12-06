import type { JSX } from "@solidjs/web";
import { creating, ObjectInput, Place } from "@destack/object";
import { present, type schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { type Component, createComponent, createMemo, useContext } from "solid-js";
import { ScreensContext, type View } from "../declare/view.ts";
import { placeOnPage } from "../page/action.ts";
import { useLocation } from "./location.ts";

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
    const [location] = useLocation(properties.view);
    placeOnPage(() => {
        const opened = Object.values(location().parameters).flatMap((value) => {
            const parsed = ObjectReference.safeParse(value);

            return parsed.success ? [parsed.data] : [];
        });
        const values = opened.map(
            (object) => [ObjectInput.keyOf("current", object), object] as const,
        );

        return new Place(new Map(values));
    });

    // create objects of the type the screen lists, else of the listed type it opens, where no list is nearer
    placeOnPage(() => {
        const type = location().screen.creation(properties.view);

        return type === undefined ? new Place() : new Place().with(creating(type), {});
    });

    // show the screen's component, which the view loaded with its root, with its parameters
    const screens = present(useContext(ScreensContext), "the screens of a mounted view");
    const shown = createMemo(() => {
        const { screen } = location();
        const component = present(
            screens.components.get(screen),
            `the component of screen '${screen.path}'`,
        );

        return createComponent(screenComponent(component), {
            get parameters() {
                return location().parameters;
            },
        });
    });

    // show a screen's failure and wait inside the outlet, so the frame around it stays
    return screens.guard(() => shown());
}

/** Take a screen's component as one of the values it reads from paths by its own parameters. */
function screenComponent(
    component: Component<never>,
): Component<{ readonly parameters: Readonly<Record<string, unknown>> }> {
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the screen reads these values by the parameters `defineScreen` typed its component with
    return component as Component<{ readonly parameters: Readonly<Record<string, unknown>> }>;
}
