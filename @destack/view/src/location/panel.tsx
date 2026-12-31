import type { JSX } from "@solidjs/web";
import { Place } from "@destack/object";
import { present } from "@destack/schema";
import { createComponent, onCleanup } from "solid-js";
import type { View } from "../declare/view.ts";
import { ViewBoundary } from "../page/mount.ts";
import { useActions } from "../page/action.ts";
import { useUnlocked } from "../scope/lookup.ts";
import { useLocation } from "./location.ts";

/** The properties of a panel outlet. */
export interface PanelOutletProperties {
    /** The view whose panel the outlet shows. */
    readonly view: View;
    /** The name of the panel. */
    readonly name: string;
}

/** Show one of the view's panels, its failure and wait inside it. */
export function PanelOutlet(properties: PanelOutletProperties): JSX.Element {
    // find the panel and its loaded component
    const panel = present(
        properties.view.panels.find(({ name }) => name === properties.name),
        `the panel '${properties.name}' of view '${properties.view.name}'`,
    );

    // place the unlocked objects of the entry as current
    const [location] = useLocation(properties.view);
    const actions = useActions();
    const unlocked = useUnlocked(() => Object.values(location().objects));
    onCleanup(actions.place(() => Place.current(...unlocked())));

    return createComponent(ViewBoundary, {
        get children() {
            return createComponent(panel.component, {});
        },
    });
}
