import * as style from "@destack/style";
import { icon, space, swatch } from "@destack/theme/tokens.stylex";
import { type JSX, Show } from "@destack/view";
import { Icon } from "./icon.tsx";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** The styles of a check in its row's last column. */
const styles = style.create({
    check: {
        position: "absolute",
        insetBlock: 0,
        insetInlineEnd: space.rowInset,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: icon.base,
        color: swatch.accentText,
    },
});

/** The properties of a choice's check, the native element's attributes included. */
export type ChoiceCheckProperties = Omit<
    JSX.HTMLAttributes<HTMLSpanElement>,
    "class" | "children"
> &
    ElementProperties & {
        /** Whether the choice is chosen, which its row tells a screen reader. */
        readonly checked: boolean;
    };

/** Render whether a row's choice is chosen, in a last column every row of its list reserves. */
export function ChoiceCheck(properties: ChoiceCheckProperties): JSX.Element {
    return renderElement("span", "choice-check", properties, styles.check, {
        "aria-hidden": "true",
        "data-choice-check": "",
        get children() {
            return (
                <Show when={properties.checked}>
                    <Icon icon="check" />
                </Show>
            );
        },
    });
}
