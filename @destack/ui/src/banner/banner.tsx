import { field } from "@destack/object";
import * as style from "@destack/style";
import { color, size, space, swatch, weight } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import { t } from "@destack/locale";
import { type JSX, omit } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The styles of a banner and its parts. */
const styles = style.create({
    // span the route's width under its header, its actions at the end
    banner: {
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        flexShrink: 0,
        gap: space[2],
        minBlockSize: size[3],
        paddingBlock: space[1],
        paddingInline: space[4],
    },
    title: {
        fontWeight: weight.medium,
    },
    description: {
        color: { default: color.mutedForeground, ":is([data-variant=destructive] *)": "inherit" },
    },
    action: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
        marginInlineStart: "auto",
    },
});

/** The colors of each variant: a calm muted bar, or a tinted one for a page in a risky state. */
const variants = style.create({
    default: {
        backgroundColor: color.muted,
        color: color.foreground,
    },
    destructive: {
        backgroundColor: swatch.destructiveTint,
        color: swatch.destructiveTintText,
    },
});

/** The looks of a banner, from calm to urgent. */
const BANNER_VARIANTS = {
    default: { title: t.context("option")`Default` },
    destructive: {
        title: t.context("option")`Destructive`,
        description: t`A state a person must leave before working on, such as the trash.`,
    },
};

/** The properties people change in a banner's controls and inspector. */
const BANNER_PROPERTIES = {
    variant: field
        .enum(BANNER_VARIANTS)
        .labeled(t.context("label")`variant`)
        .described(t`How urgent the banner is, which sets its color.`)
        .default("default"),
};

/** The properties of an element of a banner, the native element's attributes included. */
export type BannerElementProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> &
    ElementProperties;

/** Render a bar across the top of a route, telling the state of all it shows. */
export const Banner = defineComponent({
    name: "banner",
    properties: BANNER_PROPERTIES,
    render(
        properties: RenderProperties<BannerElementProperties, typeof BANNER_PROPERTIES>,
    ): JSX.Element {
        return renderElement(
            "div",
            "banner",
            omit(properties, "variant"),
            () => [text.sm, styles.banner, variants[properties.variant]],
            {
                role: "status",
                get "data-variant"() {
                    return properties.variant;
                },
            },
        );
    },
});

/** The properties of a banner, its native attributes included. */
export type BannerProperties = ComponentProperties<typeof Banner>;

/** Render the title of a banner. */
export function BannerTitle(properties: BannerElementProperties): JSX.Element {
    return renderElement("div", "banner-title", properties, styles.title);
}

/** Render the description of a banner, after its title. */
export function BannerDescription(properties: BannerElementProperties): JSX.Element {
    return renderElement("div", "banner-description", properties, styles.description);
}

/** Render a banner's actions, at its end. */
export function BannerAction(properties: BannerElementProperties): JSX.Element {
    return renderElement("div", "banner-action", properties, styles.action);
}
