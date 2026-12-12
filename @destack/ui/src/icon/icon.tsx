import * as style from "@destack/style";
import { createMemo, createUniqueId, type JSX, Match, Switch, useContext } from "@destack/view";
import type { IconDrawing, IconName } from "@destack/icon";
import { IconSpriteContext } from "@destack/view/declare";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { icons } from "./icons.stylex.ts";

/** The properties of an icon besides its declared ones: what it draws, its size and label. */
export interface IconAttributes {
    /** The icon: its drawing or its name. */
    readonly icon: IconDrawing | IconName;
    /** The width and height as a CSS length or pixels, 1em of the text by default. */
    readonly size?: number | string;
    /** The accessible name, which exposes the icon as an image instead of hiding it. */
    readonly label?: string;
    /** The StyleX styles applied to the icon, such as its size or margins. */
    readonly xstyle?: style.Styles;
}

/** The frame of an icon body: strokes in the current color on the 24 grid. */
const BODY_FRAME = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor" } as const;

/** The styles of an icon: a graphic as wide as its font size, which flex never shrinks. */
const styles = style.create({
    // take the size its container sets, else the size of the text around it
    icon: { flexShrink: 0, fontSize: icons.size },
    sized: (size: string) => ({ fontSize: size }),
    // stroke 1.25px at 16px and 1.5px at 24px, and on along that line like an optical size axis
    stroked: { strokeWidth: "calc(0.75px + 0.03125em)" },
});

/** Draw an icon in the current text color. */
export const Icon = defineComponent({
    name: "icon",
    properties: {},
    render(properties: RenderProperties<IconAttributes, {}>): JSX.Element {
        // read a declared icon from the page's library, and a named one's symbol from its sprite
        const sprite = useContext(IconSpriteContext);
        const drawing = createMemo(() => {
            const { icon } = properties;

            return typeof icon === "string"
                ? undefined
                : "package" in icon
                  ? sprite.library.get(icon)
                  : icon;
        });

        // size the icon by its font size, so 1em inside it is its rendered size
        const sized = () => {
            const { size } = properties;

            return size === undefined
                ? undefined
                : styles.sized(typeof size === "number" ? `${String(size)}px` : size);
        };
        const attributes = (): JSX.SvgSVGAttributes<SVGSVGElement> => ({
            ...BODY_FRAME,
            width: "1em",
            height: "1em",
            role: properties.label === undefined ? undefined : "img",
            "aria-label": properties.label,
            "aria-hidden": properties.label === undefined ? "true" : undefined,
            "data-slot": "icon",
            ...style.attrs(styles.icon, styles.stroked, sized(), properties.xstyle),
        });

        // draw a named icon's symbol in the page's sprite, else its body
        const symbol = () => {
            const { icon } = properties;

            return typeof icon === "string" ? `#${sprite.use(icon)}` : undefined;
        };
        const id = createUniqueId();
        const body = () => {
            const shown = drawing();

            return shown === undefined ? undefined : masked(shown.body, id);
        };

        return (
            <Switch>
                <Match when={symbol()}>
                    {(href) => (
                        <svg {...attributes()}>
                            <use href={href()} />
                        </svg>
                    )}
                </Match>
                <Match when={body()}>
                    {(shapes) => <svg {...attributes()} innerHTML={shapes()} />}
                </Match>
            </Switch>
        );
    },
});

/** Make a body's mask ids unique to one icon, so a filled icon's cuts never mask another's. */
function masked(body: string, id: string): string {
    return body.replaceAll(/(id="|url\(#)cut-/gu, `$1${id}-cut-`);
}

/** The properties of an icon, what it draws included. */
export type IconProperties = ComponentProperties<typeof Icon>;
