import { Place } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import {
    type JSX,
    place,
    useDocument,
    useLink,
    useObjectAppearance,
    usePresences,
} from "@destack/view";
import { useShell } from "@destack/view/frame";
import { useObjectDraggable } from "../drag/index.ts";
import { ObjectTitle } from "../avatar/index.ts";
import { ObjectIcon } from "../choice-icon/index.ts";
import { useFrame } from "../frame/context.ts";
import { PanelMenuEnd } from "./end.tsx";
import { PanelMenuButton, PanelMenuItem } from "./panel.tsx";

/** Render a menu entry linking to an object's page in a view, with its icon and title. */
export function PanelMenuObject(properties: {
    /** The object. */
    readonly reference: ObjectReference;
}): JSX.Element {
    // show the object's icon as a tree row does
    const link = useLink(useFrame());
    const presences = usePresences(() => properties.reference);
    const shell = useShell();
    const appearance = useObjectAppearance(() => properties.reference);

    // mark the object that the page shows
    const document = useDocument();
    const isActive = () => document().object?.id === properties.reference.id;

    return (
        <PanelMenuItem ref={place(() => Place.current(properties.reference))}>
            <PanelMenuButton
                active={isActive()}
                {...link.object(properties.reference, appearance.object())}
                {...useObjectDraggable()}
            >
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
