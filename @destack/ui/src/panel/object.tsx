import type { ObjectReference } from "@destack/sync";
import { type JSX, Show, useLink, useObjectAppearance } from "@destack/view";
import type { View } from "@destack/view/declare";
import { ObjectTitle } from "../avatar/index.ts";
import { ObjectIcon } from "../choice-icon/index.ts";
import { PanelMenuButton, PanelMenuItem } from "./panel.tsx";

/** Render a menu entry linking to an object's page in a view, with its icon and title. */
export function PanelMenuObject(properties: {
    /** The view whose route shows the object. */
    readonly view: View;
    /** The object. */
    readonly reference: ObjectReference;
}): JSX.Element {
    // show the object's icon as a tree row does
    const link = useLink(properties.view);
    const appearance = useObjectAppearance(() => properties.reference);

    return (
        <PanelMenuItem>
            <PanelMenuButton {...link(properties.reference)}>
                <Show when={appearance()}>
                    {(shown) => (
                        <ObjectIcon reference={properties.reference} appearance={shown()} />
                    )}
                </Show>
                <ObjectTitle reference={properties.reference} />
            </PanelMenuButton>
        </PanelMenuItem>
    );
}
