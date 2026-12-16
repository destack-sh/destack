import { SPACE } from "../position/index.ts";
import { t } from "@destack/locale";
import { field } from "@destack/object";
import { schema } from "@destack/schema";
import * as style from "@destack/style";
import { size, space } from "@destack/theme/tokens.stylex";
import { type JSX, omit } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The styles of a switcher. */
const styles = style.create({
    switcher: {
        display: "flex",
        flexWrap: "wrap",
    },
    layout: (threshold: string, gap: string) => ({
        "--switcher-threshold": threshold,
        gap,
    }),
});

/** The properties people change in a switcher's controls and inspector. */
const SWITCHER_PROPERTIES = {
    threshold: field
        .string(schema.string())
        .labeled(t.context("label")`threshold`)
        .described(t`The container width below which the elements stack, any CSS length.`)
        .default(`calc(12 * ${size[3]})`),
    space: SPACE.described(t`The space between the elements.`).default("4"),
    limit: field
        .integer(schema.number().int().min(1).max(9))
        .labeled(t.context("label")`limit`)
        .described(t`The most elements in one row, above which they always stack.`)
        .default(4),
};

/** The properties of a switcher besides its declared ones: its attributes. */
export interface SwitcherAttributes
    extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "style">, ElementProperties {}

/** Lay elements out in one row of equal widths. */
export const Switcher = defineComponent({
    name: "switcher",
    properties: SWITCHER_PROPERTIES,
    render(
        properties: RenderProperties<SwitcherAttributes, typeof SWITCHER_PROPERTIES>,
    ): JSX.Element {
        return renderElement(
            "div",
            "switcher",
            omit(properties, "threshold", "space", "limit"),
            () => [styles.switcher, styles.layout(properties.threshold, space[properties.space])],
            {
                get "data-limit"() {
                    return properties.limit;
                },
            },
        );
    },
});

/** The properties of a switcher, its native attributes included. */
export type SwitcherProperties = ComponentProperties<typeof Switcher>;
