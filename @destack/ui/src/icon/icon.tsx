import * as style from "@destack/style";
import {
    type Accessor,
    createContext,
    createMemo,
    createUniqueId,
    type JSX,
    Match,
    Switch,
    useContext,
} from "@destack/view";
import { type IconDrawing, IconName } from "@destack/icon";
import { motion } from "@destack/theme/tokens.stylex";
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

/** The icon size in pixels past which strokes stop growing, so large icons keep a fine line. */
const STROKE_LIMIT = 32;

/** Whether named icons inside show their filled version, such as in a selected item. */
export const IconFillContext = createContext<Accessor<boolean> | null>(null);

/** The frame of an icon body: strokes in the current color on the 24 grid. */
const BODY_FRAME = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor" } as const;

/** The styles of an icon: a graphic as wide as its font size, which flex never shrinks. */
const styles = style.create({
    // take the size its container sets, else the size of the text around it
    icon: { flexShrink: 0, fontSize: icons.size },
    sized: (size: string) => ({ fontSize: size }),
    // stroke as the source draws it on the grid, scaled to the icon's size up to the limit
    stroked: {
        strokeWidth: `min(calc(1em * ${icons.weight} / 24), calc(${icons.weight} * ${String(STROKE_LIMIT)}px / 24))`,
    },
    // stack an icon over its filled version in one cell, fading between them
    pair: { display: "inline-grid", flexShrink: 0, fontSize: icons.size, lineHeight: 0 },
    layer: {
        gridArea: "1 / 1",
        transitionProperty: "opacity",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
    hidden: { opacity: 0 },
    // mirror an icon of a reading direction where text runs right to left
    mirrored: {
        scale: { default: null, ":dir(rtl)": "-1 1" },
        // turn its upright shapes back, such as digits and checks
        "--icon-upright": { default: null, ":dir(rtl)": "-1 1" },
    },
});

/** Draw one layer of an icon's pair at the pair's size, hidden while the other shows. */
function layer(isHidden: boolean): JSX.SvgSVGAttributes<SVGSVGElement> {
    return {
        ...BODY_FRAME,
        width: "1em",
        height: "1em",
        "aria-hidden": "true",
        ...style.attrs(styles.stroked, styles.layer, isHidden && styles.hidden),
    };
}

/** Draw an icon in the current text color. */
export const Icon = defineComponent({
    name: "icon",
    properties: {},
    render(properties: RenderProperties<IconAttributes, {}>): JSX.Element {
        // read a drawing given as the icon
        const sprite = useContext(IconSpriteContext);
        const drawing = createMemo(() => {
            const { icon } = properties;

            return typeof icon === "string" || "package" in icon ? undefined : icon;
        });

        // size the icon by its font size, so 1em inside it is its rendered size
        const sized = () => {
            const { size } = properties;

            return size === undefined
                ? undefined
                : styles.sized(typeof size === "number" ? `${String(size)}px` : size);
        };

        // mirror a named icon of a reading direction
        const isMirrored = () => {
            const { icon } = properties;

            return (typeof icon === "string" || "package" in icon) && IconName.isMirrored(icon);
        };

        // describe the graphic
        const attributes = (): JSX.SvgSVGAttributes<SVGSVGElement> => ({
            ...BODY_FRAME,
            width: "1em",
            height: "1em",
            role: properties.label === undefined ? undefined : "img",
            "aria-label": properties.label,
            "aria-hidden": properties.label === undefined ? "true" : undefined,
            "data-slot": "icon",
            ...style.attrs(
                styles.icon,
                styles.stroked,
                isMirrored() && styles.mirrored,
                sized(),
                properties.xstyle,
            ),
        });

        // pair a named icon with its filled version where a context asks for fills
        const isFilled = useContext(IconFillContext);
        const filled = createMemo(() => {
            const { icon } = properties;

            return isFilled === null || typeof icon !== "string"
                ? undefined
                : IconName.filled(icon);
        });

        // show the fill while the context asks for it
        const isShown = () => isFilled?.() ?? false;

        // draw a named icon's symbol in the page's sprite, else its body
        const symbol = () => {
            const { icon } = properties;

            return typeof icon === "string" || "package" in icon
                ? `#${sprite.use(icon)}`
                : undefined;
        };
        const id = createUniqueId();
        const body = () => {
            const shown = drawing();

            return shown === undefined ? undefined : masked(shown.body, id);
        };

        return (
            <Switch>
                <Match when={filled()}>
                    {(name) => (
                        <span
                            role={properties.label === undefined ? undefined : "img"}
                            aria-label={properties.label}
                            data-slot="icon"
                            {...style.attrs(
                                styles.pair,
                                isMirrored() && styles.mirrored,
                                sized(),
                                properties.xstyle,
                            )}
                        >
                            <svg {...layer(isShown())}>
                                <use href={symbol()} />
                            </svg>
                            <svg {...layer(!isShown())}>
                                <use href={`#${sprite.use(name())}`} />
                            </svg>
                        </span>
                    )}
                </Match>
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
