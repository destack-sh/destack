import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import { surfaces } from "@destack/theme/surface.stylex";
import { color, radius, size, space, stroke } from "@destack/theme/tokens.stylex";
import { media } from "@destack/style/media.stylex";
import { type FindResult, type ObjectType, type tag, tagging } from "@destack/object";
import * as style from "@destack/style";
import { For, type JSX, Show } from "@destack/view";
import { ActionButton } from "../action/index.ts";
import { ObjectListItemLabel } from "../object-list/end.tsx";
import { tagMarker } from "./object-tags.stylex.ts";

/** The styles of a tag and its parts. */
const styles = style.create({
    // stand as a quiet pill, its hue in a dot
    tag: {
        position: "relative",
        display: "inline-flex",
        flexShrink: 0,
        alignItems: "center",
        gap: `calc(${space[1]} * 1.5)`,
        height: size[1],
        paddingInline: space[2],
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: radius.full,
        color: color.foreground,
        whiteSpace: "nowrap",
    },
    dot: {
        flexShrink: 0,
        width: space[2],
        height: space[2],
        borderRadius: radius.full,
        backgroundColor: color.mutedForeground,
    },
    hue: (background: string) => ({ backgroundColor: background }),
    // cover the dot with the cross under the pointer or the focus
    remove: {
        position: "absolute",
        insetInlineStart: `calc(${space[2]} * 1.5 - ${space[3]} / 2)`,
        width: space[3],
        height: space[3],
        minWidth: 0,
        padding: 0,
        borderRadius: radius.full,
        backgroundColor: surfaces.ground,
        color: color.mutedForeground,
        opacity: {
            default: 0,
            [style.when.ancestor(":has(:focus-visible)", tagMarker)]: 1,
            [style.when.ancestor(":hover", tagMarker)]: { default: null, [media.hover]: 1 },
        },
    },
});

/** A tag as its pill draws it: its name, and its color where it has one. */
export type ObjectTagRow = Pick<FindResult<typeof tag, typeof tag>, "id" | "name" | "color">;

/** Render a tag as a pill: a dot in its color, its name, then what it holds. */
export function ObjectTag(properties: {
    /** The tag. */
    readonly tag: ObjectTagRow;
    /** What follows the name, such as its remove button. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // paint the dot in the tag's hue, gray without one
    const hue = () => {
        const { color: chosen } = properties.tag;

        return chosen === null || chosen === undefined
            ? undefined
            : styles.hue(swatches[chosen].solid);
    };

    return (
        <span data-slot="object-tag" {...style.attrs(text.xs, styles.tag, tagMarker)}>
            {/* Dot */}
            <span aria-hidden="true" {...style.attrs(styles.dot, hue())} />

            {/* Name */}
            <ObjectListItemLabel>{properties.tag.name}</ObjectListItemLabel>
            {properties.children}
        </span>
    );
}

/** Render the button taking a tagging off the object of a type where it stands. */
export function ObjectTagRemove(properties: {
    /** The type of the tagged object. */
    readonly object: ObjectType;
    /** The tagging putting the tag on the object. */
    readonly tagging: Pick<FindResult<typeof tagging, typeof tagging>, "id" | "scope">;
}): JSX.Element {
    return (
        <ActionButton
            action={tagging.action("untag", properties.object)}
            given={{ tagging: tagging.reference(properties.tagging.scope, properties.tagging.id) }}
            icon="x"
            variant="ghost"
            size="sm"
            isIconOnly
            xstyle={styles.remove}
        />
    );
}

/** Render an object's tags, leaving out a tagging whose tag the person cannot read. */
export function ObjectTags(properties: {
    /** The object's taggings, each with its tag, absent where the person cannot read it. */
    readonly taggings: readonly { readonly tag?: ObjectTagRow | null | undefined }[];
}): JSX.Element {
    return (
        <For each={properties.taggings}>
            {(one) => <Show when={one.tag}>{(found) => <ObjectTag tag={found()} />}</Show>}
        </For>
    );
}
