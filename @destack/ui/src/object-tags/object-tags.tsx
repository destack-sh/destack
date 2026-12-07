import type { FindResult, tag } from "@destack/object";
import { For, type JSX, Show } from "@destack/view";
import { Badge } from "../badge/index.ts";

/** A tag as its badge draws it: its name, and its color where it has one. */
export type ObjectTagRow = Pick<FindResult<typeof tag, typeof tag>, "name" | "color">;

/** Render a tag as a badge in its color. */
export function ObjectTag(properties: {
    /** The tag. */
    readonly tag: ObjectTagRow;
}): JSX.Element {
    return (
        <Show when={properties.tag.color} fallback={<Badge>{properties.tag.name}</Badge>}>
            {(color) => (
                <Badge variant="soft" color={color()}>
                    {properties.tag.name}
                </Badge>
            )}
        </Show>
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
