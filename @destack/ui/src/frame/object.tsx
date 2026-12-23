import { type ObjectRow, type ObjectType, toggleFavorite } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import type { JSX } from "@destack/view";
import { copyLink } from "@destack/view/frame";
import { ActionButton, ActionMenuButton } from "../action/index.ts";
import { HeaderActions } from "../header/index.ts";
import { ObjectEdited } from "../object-header/index.ts";
import { ObjectShareButton } from "../object-share/index.ts";
import { FramePresence } from "./frame.tsx";

/** The properties of the actions of an object's page. */
export interface FrameObjectActionsProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object, with its last edit. */
    readonly row: ObjectRow & {
        readonly updatedAt: number;
        readonly updatedBy: ObjectReference | null;
    };
    /** The type's own actions, such as starting a campaign. */
    readonly children?: JSX.Element;
}

/** Render the actions of an object's page, the type's own beside those of every object. */
export function FrameObjectActions(properties: FrameObjectActionsProperties): JSX.Element {
    return (
        <HeaderActions>
            <ObjectEdited row={properties.row} />
            {properties.children}
            <FramePresence />
            <ObjectShareButton object={properties.object} row={properties.row} />
            <ActionButton action={copyLink} variant="ghost" size="sm" isIconOnly />
            <ActionButton action={toggleFavorite} variant="ghost" size="sm" isIconOnly />
            <ActionMenuButton />
        </HeaderActions>
    );
}
