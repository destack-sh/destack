import { t } from "@destack/locale";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, space, swatch, weight } from "@destack/theme/tokens.stylex";
import { type JSX, omit, Show, useLocale } from "@destack/view";
import { type FrameBadge } from "@destack/view/frame";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** The styles of a counter badge. */
const styles = style.create({
    // draw a dot
    dot: {
        display: "inline-block",
        flexShrink: 0,
        inlineSize: space[2],
        blockSize: space[2],
        borderRadius: radius.full,
        backgroundColor: color.foreground,
    },
    // draw a number
    count: {
        display: "inline-block",
        flexShrink: 0,
        boxSizing: "border-box",
        minInlineSize: space[4],
        blockSize: space[4],
        paddingInline: space[1],
        borderRadius: radius.full,
        lineHeight: space[4],
        fontWeight: weight.semibold,
        fontVariantNumeric: "tabular-nums",
        textAlign: "center",
    },
    // fill it, in red once urgent
    regular: {
        backgroundColor: color.foreground,
        color: color.background,
    },
    urgent: {
        backgroundColor: swatch.destructiveSolid,
        color: swatch.destructiveLabel,
    },
});

/** The properties of a counter badge, the native span's attributes included. */
export type CounterBadgeProperties = Omit<JSX.HTMLAttributes<HTMLSpanElement>, "class"> &
    ElementProperties & {
        /** The count and its urgency, nothing drawn when absent. */
        readonly badge: FrameBadge | undefined;
    };

/** Render a count as a number, or as a dot for zero. */
export function CounterBadge(properties: CounterBadgeProperties): JSX.Element {
    const locale = useLocale();
    const rest = omit(properties, "badge");

    return (
        <Show when={properties.badge}>
            {(badge) => {
                const isNumber = () => badge().count > 0;
                const fill = () => (badge().isUrgent ? styles.urgent : styles.regular);

                return renderElement(
                    "span",
                    "counter-badge",
                    rest,
                    () => (isNumber() ? [text.xs, styles.count, fill()] : styles.dot),
                    {
                        get role() {
                            return isNumber() ? undefined : "img";
                        },
                        get "aria-label"() {
                            return isNumber()
                                ? undefined
                                : locale().render(t.context("label")`New`);
                        },
                        get children() {
                            return isNumber() ? locale().number(badge().count) : undefined;
                        },
                    },
                );
            }}
        </Show>
    );
}
