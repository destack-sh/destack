import * as style from "@destack/style";
import { color, swatch } from "@destack/theme/tokens.stylex";
import { type JSX, omit, Show, useLocale } from "@destack/view";
import { icons } from "../icon/icons.stylex.ts";
import { Progress, ProgressCircle } from "../progress/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** The styles of a completion. */
const styles = style.create({
    // sit on the line of the words around, the circle centered beside the count
    completion: {
        display: "inline-flex",
        alignItems: "baseline",
        gap: icons.gap,
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
        whiteSpace: "nowrap",
    },
    circle: {
        alignSelf: "center",
        flexShrink: 0,
        width: "1.125em",
        height: "1.125em",
    },
    completed: {
        color: swatch.greenSolid,
    },
});

/** The properties of a completion, the native element's attributes included. */
export type ObjectCompletionProperties = Omit<
    JSX.HTMLAttributes<HTMLSpanElement>,
    "class" | "children"
> &
    ElementProperties & {
        /** How many objects are completed. */
        readonly completed: number;
        /** How many objects count, those ended without completing left out. */
        readonly total: number;
        /** What shows where no object counts, nothing by default. */
        readonly children?: JSX.Element;
    };

/** Render how many of some objects are completed: a circle, then such as `2/5`. */
export function ObjectCompletion(properties: ObjectCompletionProperties): JSX.Element {
    const locale = useLocale();
    const rest = omit(properties, "completed", "total", "children");

    return (
        <Show when={properties.total > 0} fallback={properties.children}>
            {renderElement("span", "object-completion", rest, styles.completion, {
                get children() {
                    return (
                        <>
                            {/* Circle, green once all are completed */}
                            <Progress
                                value={properties.completed}
                                max={properties.total}
                                aria-hidden="true"
                                xstyle={[
                                    styles.circle,
                                    properties.completed === properties.total && styles.completed,
                                ]}
                            >
                                <ProgressCircle />
                            </Progress>

                            {/* Count */}
                            <span>
                                {locale().number(properties.completed)}/
                                {locale().number(properties.total)}
                            </span>
                        </>
                    );
                },
            })}
        </Show>
    );
}
