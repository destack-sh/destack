import type { ObjectReference } from "@destack/sync";
import { type JSX, useLink } from "@destack/view";
import type { View } from "@destack/view/declare";
import { ObjectAvatar, ObjectTitle } from "../avatar/index.ts";
import { PanelMenuButton, PanelMenuItem } from "./panel.tsx";

/** Render a menu entry linking to an object's page in a view, with its icon and title. */
export function PanelMenuObject(properties: {
    /** The view whose route shows the object. */
    readonly view: View;
    /** The object. */
    readonly reference: ObjectReference;
}): JSX.Element {
    const link = useLink(properties.view);

    return (
        <PanelMenuItem>
            <PanelMenuButton {...link(properties.reference)}>
                <ObjectAvatar reference={properties.reference} size="sm" />
                <ObjectTitle reference={properties.reference} />
            </PanelMenuButton>
        </PanelMenuItem>
    );
}
