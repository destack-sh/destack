import type { IconName } from "@destack/icon";
import type { EmblemColors, EmblemGesture, EmblemLook } from "@destack/icon/emblem";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import type { SwatchName } from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { brand } from "@destack/theme/brand.stylex";
import { swatches } from "@destack/theme/swatch";
import { MOTION_SCALE } from "@destack/theme";
import { motion, size } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createEffect,
    createMemo,
    createSignal,
    createUniqueId,
    type JSX,
    Show,
    useContext,
} from "@destack/view";
import { IconSpriteContext } from "@destack/view/declare";
import { isMotionReduced } from "@destack/view/motion";
import { tile } from "../icon/tile.stylex.ts";
import { brightFill, TILE_INK } from "../icon/tile.tsx";

/** An emblem under the pointer, or on a link or a button under it. */
const HOVERED = ":is(:is(a, button, [data-alone]):hover *)";

/** An emblem under a press, or on a link or a button under one. */
const PRESSED = ":is(:is(a, button, [data-alone]):active *)";

/** How far an emblem floats, nowhere where motion is reduced. */
const OFFSET = `calc(-3.5px * var(${MOTION_SCALE}, 1))`;

/** The move of an emblem off its shadow. */
const FLOAT = `translate(${OFFSET}, ${OFFSET})`;

/** The time that dots take to flow by one cell, slow enough to follow. */
const FLOW_TIME = "700ms";

/** The frames of the flow by one cell. */
const flow = style.keyframes({
    from: { transform: "translateX(0)" },
    to: { transform: "translateX(var(--emblem-cell))" },
});

/** The styles of an emblem. */
const styles = style.create({
    // fill the tile inside its corners, in its own colors in every mode
    emblem: {
        display: "block",
        flexShrink: 0,
        inlineSize: "100%",
        blockSize: "100%",
        borderRadius: "inherit",
        overflow: "hidden",
        forcedColorAdjust: "none",
    },
    // stand on the page itself, as large as an empty screen's picture
    bare: {
        inlineSize: `calc(2 * ${size[4]})`,
        blockSize: `calc(2 * ${size[4]})`,
        overflow: "visible",
    },
    ground: (fill: string) => ({ backgroundColor: fill }),
    hue: (seed: string) => ({ [tile.hue]: seed }),
    // float off the shadow under the pointer, and go back down under a press
    object: (float: string) => ({
        transform: {
            default: "none",
            [HOVERED]: { default: null, [media.hover]: float },
            [PRESSED]: "translate(0px, 0px)",
        },
        transitionProperty: "transform",
        transitionDuration: { default: motion.durationLong, [PRESSED]: motion.durationShort },
        transitionTimingFunction: {
            default: motion.easingSpring,
            [PRESSED]: motion.easingStandard,
        },
    }),
    // flow by one cell again and again
    flowing: {
        animationName: { default: flow, [media.motionReduce]: "none" },
        animationDuration: FLOW_TIME,
        animationTimingFunction: "linear",
        animationIterationCount: "infinite",
    },
});

/** How an emblem draws: the inking of its object, its tile and its shades. */
export interface EmblemStyle extends EmblemLook {
    /** The color of the tile. */
    readonly ground: string;
    /** The dots. */
    readonly dot: string;
    /** The dotted side where dots would be too small to see. */
    readonly flat: string;
}

/** The tile in the emblem's hue, a little lighter than its parts. */
const BRIGHT = brightFill(tile.hue);

/** The pale hue of a dotted side at night. */
const PALE = `color-mix(in oklab, ${tile.hue} 55%, white)`;

/** The colors of an object in ink on paper. */
const INK: EmblemColors = {
    hue: tile.hue,
    band: brand.space,
    paper: "white",
    ink: brand.space,
    shadow: brand.space,
};

/** The inking of a large emblem. */
const BOLD = { edge: 5, weight: 1, reach: 5.6, lean: 1, isDetailed: true } as const;

/** The looks of emblems, from the calm of a rail to the full drawing. */
export const EMBLEM_LOOKS = {
    /** Thin warm lines, upright and without a shadow at rest, beside text such as in a rail. */
    quiet: {
        colors: { ...INK, band: TILE_INK, paper: "#fffdfb", ink: TILE_INK, shadow: TILE_INK },
        edge: 6,
        weight: 0.72,
        reach: 0,
        lean: 0,
        isDetailed: false,
        ground: BRIGHT,
        dot: TILE_INK,
        flat: "#d9d2ca",
    },
    /** The full drawing on its tile, from 64 pixels. */
    bold: { ...BOLD, colors: INK, ground: BRIGHT, dot: brand.space, flat: "#c4c3cf" },
    /** The full drawing lit by its hue on deep space, from 64 pixels. */
    night: {
        ...BOLD,
        colors: { ...INK, band: tile.hue, shadow: tile.hue },
        ground: brand.space,
        dot: tile.hue,
        flat: PALE,
    },
    /** Thin warm lines with dots and a shadow in the hue, without a tile, on an empty page. */
    bare: {
        colors: {
            ...INK,
            band: tile.hue,
            paper: "#fffdfb",
            ink: TILE_INK,
            shadow: tile.hue,
        },
        edge: 5,
        weight: 0.7,
        reach: 3.4,
        lean: 1,
        isDetailed: true,
        ground: "transparent",
        dot: TILE_INK,
        flat: "#c4c3cf",
    },
} as const satisfies Record<string, EmblemStyle>;

/** The name of a look. */
export type EmblemLookName = keyof typeof EMBLEM_LOOKS;

/** What an emblem's place tells it, such as a rail's item. */
export interface EmblemState {
    /** Whether the place is open. */
    readonly isOpen: Accessor<boolean>;
    /** How many things are new there. */
    readonly count: Accessor<number>;
    /** Whether an emblem stands alone, which moves as it first shows and under the pointer. */
    readonly isAlone: boolean;
}

/** The place around an emblem, null outside one. */
export const EmblemContext = createContext<EmblemState | null>(null);

/** The properties of an emblem. */
export interface EmblemProperties {
    /** The icon of the object, else the icon that a card shows. */
    readonly icon: IconName;
    /** The look, by name or of one's own, quiet by default. */
    readonly look?: EmblemLookName | EmblemStyle;
    /** The hue, its tile's by default. */
    readonly color?: SwatchName | undefined;
    /** Whether its app is busy, which lets the dots flow. */
    readonly isBusy?: boolean;
    /** The styles a caller adds. */
    readonly xstyle?: style.Styles;
}

/** Render an object as the face of an app, filling the tile around it in the tile's hue. */
export function Emblem(properties: EmblemProperties): JSX.Element {
    // load the drawing, and show the bare tile until then
    const { library } = present(useContext(IconSpriteContext), "the page's icon sprite");
    const [loads, setLoads] = createSignal(0);
    const emblem = createMemo(() => {
        loads();

        return library.emblem(properties.icon);
    });
    createEffect(
        () => (emblem() === undefined ? properties.icon : undefined),
        (icon) => {
            if (icon !== undefined) {
                library
                    .loadEmblem(icon)
                    .then(() => setLoads((count) => count + 1))
                    .catch(reportError);
            }
        },
    );

    // draw it in its look
    const id = createUniqueId();
    const look = (): EmblemStyle => {
        const chosen = properties.look ?? "quiet";

        return typeof chosen === "string" ? EMBLEM_LOOKS[chosen] : chosen;
    };
    const layers = createMemo(() => emblem()?.draw(look(), id));

    // make the gesture as it arrives, as its place opens, or as something new is there
    let root: SVGSVGElement | undefined;
    const place = useContext(EmblemContext);
    createEffect(
        () => ({
            emblem: emblem(),
            isOpen: place?.isOpen() ?? false,
            count: place?.count() ?? 0,
        }),
        (current, previous) => {
            // read what changed since the last time
            const isOpening = current.isOpen && previous?.isOpen === false;
            const isFirst = current.emblem !== undefined && previous?.emblem === undefined;
            const isArriving = place?.isAlone === true && isFirst;
            const isNew = previous !== undefined && current.count > previous.count;

            // make the gesture for any of them
            const gesture =
                isOpening || isArriving || isNew ? current.emblem?.gesture() : undefined;
            if (root !== undefined && gesture !== undefined) {
                play(root, gesture);
            }
        },
    );

    // make it again on a click, and under the pointer where it stands alone
    const answer = (event: MouseEvent) => {
        const gesture = emblem()?.gesture();
        const isAnswered = event.type === "click" ? place !== null : place?.isAlone === true;
        if (isAnswered && root !== undefined && gesture !== undefined) {
            play(root, gesture);
        }
    };

    return (
        <svg
            ref={(element) => {
                root = element;
            }}
            aria-hidden="true"
            data-alone={place?.isAlone === true ? "" : undefined}
            onPointerEnter={answer}
            onClick={answer}
            viewBox="0 0 100 100"
            data-slot="emblem"
            data-icon={JSON.stringify(properties.icon)}
            {...style.attrs(
                styles.emblem,
                styles.ground(look().ground),
                properties.look === "bare" && styles.bare,
                properties.color !== undefined && styles.hue(swatches[properties.color].seed),
                properties.xstyle,
            )}
        >
            <Show when={layers()}>
                {(shown) => (
                    <>
                        {/* Dots: a flat shade until the app is busy where they are too small */}
                        <defs>
                            <pattern
                                id={shown().dots.id}
                                width={shown().dots.cell}
                                height={shown().dots.cell}
                                patternUnits="userSpaceOnUse"
                                patternTransform={shown().dots.transform}
                            >
                                <rect
                                    width={shown().dots.cell}
                                    height={shown().dots.cell}
                                    fill={look().isDetailed ? "none" : look().flat}
                                />
                                <Show when={look().isDetailed || properties.isBusy === true}>
                                    <g
                                        style={{ "--emblem-cell": `${shown().dots.cell}px` }}
                                        {...style.attrs(
                                            properties.isBusy === true && styles.flowing,
                                        )}
                                    >
                                        <path
                                            d={dotsOf(shown().dots.cell, shown().dots.radius)}
                                            fill={look().dot}
                                        />
                                    </g>
                                </Show>
                            </pattern>
                        </defs>
                        <defs innerHTML={shown().clips} />

                        {/* Object, over its shadow */}
                        <g transform={shown().transform}>
                            <g transform={shown().fall} innerHTML={shown().shadow} />
                            <g {...style.attrs(styles.object(FLOAT))} innerHTML={shown().object} />
                        </g>
                    </>
                )}
            </Show>
        </svg>
    );
}

/** Move an emblem's parts through its gesture once, unless one plays or motion is reduced. */
function play(root: SVGSVGElement, gesture: EmblemGesture): void {
    // let a gesture end before the next one
    const parts = [...root.querySelectorAll("[data-part]")];
    if (isMotionReduced(root) || parts.some((part) => part.getAnimations().length > 0)) {
        return;
    }

    // move each part, its shadow included
    for (const part of parts) {
        const name = part.getAttribute("data-part") ?? "";
        const frames = present(gesture.frames.get(name), `the frames of part '${name}'`);
        part.animate(
            frames.map((frame) => ({ ...frame })),
            { duration: gesture.duration },
        );
    }
}

/** Outline a cell's dot, and the one that flows in after it. */
function dotsOf(cell: number, radius: number): string {
    const dot = (x: number) =>
        `M${x - radius} ${cell / 2}a${radius} ${radius} 0 1 0 ${2 * radius} 0a${radius} ${radius} 0 1 0 ${-2 * radius} 0Z`;

    return dot(cell / 2) + dot(cell / -2);
}
