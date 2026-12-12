import type { JSX } from "@solidjs/web";
import { present } from "@destack/schema";
import { createComponent, useContext } from "solid-js";
import { ScreensContext, type View } from "../declare/view.ts";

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
    const screens = present(useContext(ScreensContext), "the screens of a mounted view");
    const component = present(screens.panels.get(panel), `the component of panel '${panel.name}'`);

    return screens.guard(() => createComponent(component, {}));
}
