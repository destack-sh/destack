import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { type JSX, omit } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** The longest line of running text, in characters, the measure long-form text reads best at. */
const MEASURE = "65ch";

/** The line height of body text: 25.6px at 16px. */
const LEADING = 1.6;

/** The styles of a prose container; its elements take theirs from `prose.css`. */
const styles = style.create({
    prose: {
        lineHeight: LEADING,
        maxInlineSize: MEASURE,
        minInlineSize: 0,
    },
});

/** The text sizes of prose: body text, or the smaller text of dense parts such as an activity. */
const SIZES = { base: text.base, sm: text.sm };

/** The text size of prose. */
export type ProseSize = keyof typeof SIZES;

/** The properties of prose, the native element's attributes included. */
export type ProseProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> &
    ElementProperties & {
        /** The size of its body text, base by default. */
        readonly size?: ProseSize;
    };

/** Style rendered HTML, such as converted Markdown, by its semantic elements. */
export function Prose(properties: ProseProperties): JSX.Element {
    return renderElement("div", "prose", omit(properties, "size"), () => [
        SIZES[properties.size ?? "base"],
        styles.prose,
    ]);
}
