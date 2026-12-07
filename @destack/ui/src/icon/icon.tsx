import { field } from "@destack/object";
import { type Message, t } from "@destack/locale";
import * as style from "@destack/style";
import { createMemo, isServer, type JSX, Match, Switch, useContext } from "@destack/view";
import { IconDrawing, type IconName, type IconWeight } from "@destack/icon";
import { IconLibraryContext } from "@destack/view/declare";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The weights an icon draws in, from thinnest to filled. */
const ICON_WEIGHTS = {
    thin: { title: t.context("option")`Thin` },
    light: { title: t.context("option")`Light` },
    regular: { title: t.context("option")`Regular` },
    bold: { title: t.context("option")`Bold` },
    fill: { title: t.context("option")`Fill` },
    duotone: { title: t.context("option")`Duotone` },
} satisfies Record<IconWeight, { readonly title: Message }>;

/** The properties people change in an icon's controls and inspector. */
const ICON_PROPERTIES = {
    weight: field
        .enum(ICON_WEIGHTS)
        .labeled(t.context("label")`Weight`)
        .described(t`How heavy the icon's strokes are, or whether it is filled.`)
        .default("regular"),
};

/** The properties of an icon besides its declared ones: what it draws, its size and label. */
export interface IconAttributes {
    /** The icon: its bodies or its name. */
    readonly icon: IconDrawing | IconName;
    /** The width and height as a CSS length or user units, 1em by default. */
    readonly size?: number | string;
    /** The accessible name, which exposes the icon as an image instead of hiding it. */
    readonly label?: string;
    /** The StyleX styles applied to the icon, such as its size or margins. */
    readonly xstyle?: style.Styles;
}

/** The styles of an icon: a fixed-size graphic that a flex container never shrinks. */
const styles = style.create({
    icon: { flexShrink: 0 },
});

/** Draw an icon in the current text color. */
export const Icon = defineComponent({
    name: "icon",
    properties: ICON_PROPERTIES,
    render(properties: RenderProperties<IconAttributes, typeof ICON_PROPERTIES>): JSX.Element {
        // read a declared icon from the page's library
        const library = useContext(IconLibraryContext);
        const drawing = createMemo(() => {
            const { icon } = properties;

            return typeof icon === "string"
                ? undefined
                : "package" in icon
                  ? library.get(icon)
                  : icon;
        });
        const attributes = (): JSX.SvgSVGAttributes<SVGSVGElement> => ({
            viewBox: "0 0 256 256",
            fill: "currentColor",
            width: properties.size ?? "1em",
            height: properties.size ?? "1em",
            role: properties.label === undefined ? undefined : "img",
            "aria-label": properties.label,
            "aria-hidden": properties.label === undefined ? "true" : undefined,
            "data-slot": "icon",
            ...style.attrs(styles.icon, properties.xstyle),
        });

        // draw a named icon's symbol, else its bodies
        const name = () => (typeof properties.icon === "string" ? properties.icon : undefined);

        return (
            <Switch>
                <Match when={name()}>
                    {(phosphor) => (
                        <svg {...attributes()}>
                            <use
                                href={
                                    isServer
                                        ? undefined
                                        : `${IconDrawing.url(phosphor()).href}#${properties.weight}`
                                }
                            />
                        </svg>
                    )}
                </Match>
                <Match when={drawing()}>
                    {(bodies) => <svg {...attributes()} innerHTML={bodies()[properties.weight]} />}
                </Match>
            </Switch>
        );
    },
});

/** The properties of an icon, what it draws included. */
export type IconProperties = ComponentProperties<typeof Icon>;
