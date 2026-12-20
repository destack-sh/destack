import type { ObjectReference } from "@destack/sync";
import { type JSX, Show, useObject } from "@destack/view";
import { ObjectChip, ObjectChipIcon, ObjectChipTitle } from "../object-chip/index.ts";
import { ObjectPicture } from "../object-picture/index.ts";

/** The properties of an embedded object. */
export interface ObjectEmbedProperties {
    /** The object. */
    readonly reference: ObjectReference;
}

/** Render an embedded object: its picture, else its chip. */
export function ObjectEmbed(properties: ObjectEmbedProperties): JSX.Element {
    // read the object for its cover or preview
    const found = useObject(() => properties.reference);

    return (
        <Show when={found()} fallback={<ObjectEmbedChip reference={properties.reference} />}>
            {(object) => (
                <ObjectPicture object={object().type} row={object().row}>
                    <ObjectEmbedChip reference={properties.reference} />
                </ObjectPicture>
            )}
        </Show>
    );
}

/** Render an embedded object's chip, of its icon and title. */
function ObjectEmbedChip(properties: ObjectEmbedProperties): JSX.Element {
    return (
        <ObjectChip reference={properties.reference}>
            <ObjectChipIcon />
            <ObjectChipTitle />
        </ObjectChip>
    );
}
