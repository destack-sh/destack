import * as style from "@destack/style";
import type { ObjectReference } from "@destack/sync";
import { text } from "@destack/theme/text";
import { icon, space, weight } from "@destack/theme/tokens.stylex";
import { type JSX, Show, useObject } from "@destack/view";
import { icons } from "../icon/icons.stylex.ts";
import { ObjectChip, ObjectChipIcon, ObjectChipTitle } from "../object-chip/index.ts";
import { ObjectPicture } from "../object-picture/index.ts";

/** The styles of an embedded object's card. */
const styles = style.create({
    // center the icon and the title in the height it is given, cutting a long title
    card: {
        [icons.size]: icon.base,
        boxSizing: "border-box",
        display: "flex",
        alignItems: "center",
        gap: space[2],
        inlineSize: "100%",
        blockSize: "100%",
        minInlineSize: 0,
        overflow: "hidden",
        paddingInline: space[4],
        fontWeight: weight.medium,
    },
    title: {
        minInlineSize: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
});

/** The properties of an embedded object. */
export interface ObjectEmbedProperties {
    /** The object. */
    readonly reference: ObjectReference;
}

/** Render an embedded object: its picture, else a card of its icon and title. */
export function ObjectEmbed(properties: ObjectEmbedProperties): JSX.Element {
    // read the object for its cover or preview
    const found = useObject(() => properties.reference);

    return (
        <Show when={found()} fallback={<ObjectEmbedCard reference={properties.reference} />}>
            {(object) => (
                <ObjectPicture object={object().type} row={object().row}>
                    <ObjectEmbedCard reference={properties.reference} />
                </ObjectPicture>
            )}
        </Show>
    );
}

/** Render an embedded object as a card of its icon and title. */
function ObjectEmbedCard(properties: ObjectEmbedProperties): JSX.Element {
    return (
        <ObjectChip reference={properties.reference}>
            <span data-slot="object-embed-card" {...style.attrs(text.sm, styles.card)}>
                <ObjectChipIcon />
                <span {...style.attrs(styles.title)}>
                    <ObjectChipTitle />
                </span>
            </span>
        </ObjectChip>
    );
}
