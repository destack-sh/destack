import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, size, space, stroke, width } from "@destack/theme/tokens.stylex";
import { For } from "@destack/view";
import { Badge } from "../badge/index.ts";
import {
    ScrollArea,
    ScrollAreaRoot,
    ScrollAreaScrollbar,
    ScrollAreaViewport,
} from "./scroll-area.tsx";

/** The height of the tag list. */
const styles = style.create({
    tags: {
        width: width.hoverCard,
        height: `calc(5 * ${size[3]})`,
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: radius[4],
    },
    strip: {
        width: width.hoverCard,
        paddingBlock: space[3],
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: radius[4],
    },
    labels: {
        display: "flex",
        gap: space[2],
        width: "max-content",
        paddingInline: space[3],
    },
    tag: {
        margin: 0,
        paddingBlock: space[2],
        paddingInline: space[3],
        borderBlockEndWidth: stroke.border,
        borderBlockEndStyle: "solid",
        borderBlockEndColor: color.border,
    },
});

/** The tags of a notebook, more than the region shows at once. */
const TAGS = Array.from({ length: 40 }, (_, index) => `tag-${index + 1}`);

/** A long list of tags in a scrolling region. */
export const scrollAreaNotebookTags = defineScenario({
    of: ScrollArea,
    name: "notebookTags",
    description: t`A long list of tags in a scrolling region.`,
    render: (properties) => (
        <ScrollArea {...properties} xstyle={styles.tags}>
            <For each={TAGS}>{(tag) => <p {...style.attrs(text.sm, styles.tag)}>{tag}</p>}</For>
        </ScrollArea>
    ),
    when: [
        {
            set: {
                orientation: "vertical",
                "aria-label": "Tags",
            },
        },
    ],
});

/** A row of labels wider than its region, scrolling sideways. */
export const scrollAreaLabelStrip = defineScenario({
    of: ScrollArea,
    name: "labelStrip",
    description: t`A row of labels wider than its region, scrolling sideways.`,
    render: (properties) => (
        <ScrollArea {...properties} xstyle={styles.strip}>
            <div {...style.attrs(styles.labels)}>
                <For each={TAGS.slice(0, 12)}>
                    {(tag) => (
                        <Badge variant="soft" color="gray">
                            {tag}
                        </Badge>
                    )}
                </For>
            </div>
        </ScrollArea>
    ),
    when: [
        {
            set: {
                orientation: "horizontal",
                "aria-label": "Labels",
            },
        },
    ],
});

/** A long list of tags with its one bar set on its own. */
export const scrollAreaScrollbarDefault = defineScenario({
    of: ScrollAreaScrollbar,
    name: "default",
    description: t`A long list of tags with its one bar set on its own.`,
    render: (properties) => (
        <ScrollAreaRoot orientation="both" fade={false} xstyle={styles.tags}>
            <ScrollAreaViewport aria-label="Tags">
                <For each={TAGS}>{(tag) => <p {...style.attrs(text.sm, styles.tag)}>{tag}</p>}</For>
            </ScrollAreaViewport>
            <ScrollAreaScrollbar {...properties} />
        </ScrollAreaRoot>
    ),
});
