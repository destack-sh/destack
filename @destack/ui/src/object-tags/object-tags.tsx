import { type FindResult, tag } from "@destack/object";
import { For, type JSX, Show, useAppearance } from "@destack/view";
import { Hue } from "@destack/style";
import { Badge } from "../badge/index.ts";

/** A tag as its badge draws it: its name, and its color, stored or by its id. */
export type ObjectTagRow = Pick<
    FindResult<typeof tag, typeof tag>,
    "id" | "scope" | "name" | "color"
>;

/** Render a tag as a soft badge in its color. */
export function ObjectTag(properties: {
    /** The tag. */
    readonly tag: ObjectTagRow;
}): JSX.Element {
    // read the tag's name and color as it appears
    const appearance = useAppearance(tag);
    const shown = () => appearance(properties.tag);

    return (
        <Badge variant="soft" color={Hue.parse(shown().color)}>
            {shown().title}
        </Badge>
    );
}

/** Render an object's tags, leaving out a tagging whose tag the person cannot read. */
export function ObjectTags(properties: {
    /** The object's taggings, each with its tag, absent where the person cannot read it. */
    readonly taggings: readonly { readonly tag?: ObjectTagRow | null | undefined }[];
}): JSX.Element {
    return (
        <For each={properties.taggings}>
            {(tagging) => <Show when={tagging.tag}>{(found) => <ObjectTag tag={found()} />}</Show>}
        </For>
    );
}
