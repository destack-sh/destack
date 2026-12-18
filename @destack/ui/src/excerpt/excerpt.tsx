import type { Search } from "@destack/db";
import type { TextSpan } from "@destack/object";
import { For, type JSX } from "@destack/view";
import { Highlight } from "../highlight/index.ts";
import { TextInline } from "../text/span.tsx";

/** Render a passage of a found object, with what the search matches marked. */
export function Excerpt(properties: {
    /** The passage. */
    readonly spans: readonly TextSpan[];
    /** The search it marks, the nearest list's by default. */
    readonly search?: Search | undefined;
}): JSX.Element {
    return (
        <For each={properties.spans}>
            {(span) =>
                "text" in span ? (
                    <Highlight text={span.text} search={properties.search} />
                ) : (
                    <TextInline span={span} />
                )
            }
        </For>
    );
}
