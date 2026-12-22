import type { ObjectReference } from "@destack/sync";
import { type JSX, useLink, useObjectAppearance, usePresences } from "@destack/view";
import { useShell } from "@destack/view/frame";
import type { View } from "@destack/view/declare";
import { ObjectTitle } from "../avatar/index.ts";
import { ObjectIcon } from "../choice-icon/index.ts";
import { PanelMenuEnd } from "./end.tsx";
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
    const presences = usePresences(() => properties.reference);
    const shell = useShell();
    const appearance = useObjectAppearance(() => properties.reference);

    return (
        <PanelMenuItem>
            <PanelMenuButton {...link(properties.reference)}>
                <ObjectIcon reference={properties.reference} appearance={appearance()} />
                <ObjectTitle reference={properties.reference} />
                <PanelMenuEnd
                    presences={presences()}
                    badge={shell?.badges()[properties.reference.id]}
                />
            </PanelMenuButton>
        </PanelMenuItem>
    );
}
