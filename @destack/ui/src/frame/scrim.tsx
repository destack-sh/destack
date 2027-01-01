import * as style from "@destack/style";
import { fade } from "@destack/theme/motion.stylex";
import { color, motion } from "@destack/theme/tokens.stylex";
import { type Accessor, createEffect, createSignal, type JSX } from "@destack/view";
import type { Frame } from "@destack/view/frame";
import { type Bounds, createElementBounds } from "@destack/view/primitives/bounds";
import { TopLayer } from "../layer/index.ts";

/** The corners of a box as CSS names them, clockwise from the top left. */
const CORNERS = ["TopLeft", "TopRight", "BottomRight", "BottomLeft"] as const;

/** The styles of a frame's scrim. */
const styles = style.create({
    scrim: {
        position: "fixed",
        inset: 0,
        inlineSize: "auto",
        blockSize: "auto",
        margin: 0,
        padding: 0,
        borderStyle: "none",
        backgroundColor: color.scrim,
        opacity: {
            default: 0,
            ":popover-open": { default: 1, "@starting-style": 0 },
        },
        transitionProperty: "opacity, display, overlay",
        transitionDuration: fade.short,
        transitionTimingFunction: motion.easingStandard,
        transitionBehavior: "allow-discrete",
    },
    // leave the frame out, which the app dims by itself
    around: (path: string) => ({
        clipPath: `path(evenodd, "${path}")`,
    }),
});

/** Dim the window around a framed app while a dialog or sheet covers the app. */
export function FrameScrim(properties: {
    /** The app. */
    readonly frame: Frame;
    /** The element the app's frame fills. */
    readonly element: Accessor<HTMLElement | undefined>;
    /** Close what covers the app, once a person presses the scrim. */
    readonly onPress: () => void;
}): JSX.Element {
    // dim around a frame of its own alone, as a mounted app's dialog dims the whole window
    const isOpen = () => properties.frame.isCovered() && properties.frame.kind() === "frame";
    const [scrim, setScrim] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    createEffect(
        () => [scrim(), isOpen()] as const,
        ([element, isShown]) => {
            if (element !== undefined && isShown) {
                TopLayer.of(element).showPopover(
                    element,
                    () => element.showPopover(),
                    () => element.isConnected && isOpen(),
                );
            } else if (element !== undefined) {
                TopLayer.of(element).hidePopover(element);
            }
        },
    );

    // follow the window and the frame
    const around = createElementBounds(scrim, { trackMutation: false });
    const box = createElementBounds(() => properties.element(), { trackMutation: false });
    const path = () => {
        // leave nothing out before the frame has a box
        const element = properties.element();
        const { left, top, right, bottom } = box;
        const isMeasured = left !== null && top !== null && right !== null && bottom !== null;

        return element !== undefined && isMeasured
            ? pathAround(
                  { width: around.width ?? 0, height: around.height ?? 0 },
                  { left, top, right, bottom },
                  cornersOf(element),
              )
            : "";
    };

    return (
        <div
            ref={(created: HTMLElement) => setScrim(created)}
            popover="manual"
            data-slot="frame-scrim"
            aria-hidden="true"
            onClick={() => properties.onPress()}
            {...style.attrs(styles.scrim, styles.around(path()))}
        />
    );
}

/** Write the SVG path of a window without a box, whose corners are round. */
export function pathAround(
    window: Pick<Bounds, "width" | "height">,
    box: Pick<Bounds, "left" | "top" | "right" | "bottom">,
    corners: readonly [number, number, number, number],
): string {
    // go around the window
    const outer = `M0 0H${String(window.width)}V${String(window.height)}H0Z`;

    // go around the box, with an arc at each corner
    const { left, top, right, bottom } = box;
    const [topLeft, topRight, bottomRight, bottomLeft] = corners;
    const inner = [
        `M${String(left + topLeft)} ${String(top)}`,
        `H${String(right - topRight)}${arc(topRight, right, top + topRight)}`,
        `V${String(bottom - bottomRight)}${arc(bottomRight, right - bottomRight, bottom)}`,
        `H${String(left + bottomLeft)}${arc(bottomLeft, left, bottom - bottomLeft)}`,
        `V${String(top + topLeft)}${arc(topLeft, left + topLeft, top)}Z`,
    ].join("");

    return `${outer}${inner}`;
}

/** Write the arc of a corner, which ends at a point. */
function arc(radius: number, x: number, y: number): string {
    return `A${String(radius)} ${String(radius)} 0 0 1 ${String(x)} ${String(y)}`;
}

/** Read the radius at each corner of an element, from the boxes that clip it there. */
function cornersOf(element: HTMLElement): [number, number, number, number] {
    // start with square corners
    const corners: [number, number, number, number] = [0, 0, 0, 0];
    const own = element.getBoundingClientRect();

    // round each corner the element shares with a clipping box
    for (let box: HTMLElement | null = element; box !== null; box = box.parentElement) {
        const bounds = box.getBoundingClientRect();
        const computed = getComputedStyle(box);
        for (const [index, corner] of CORNERS.entries()) {
            const isTop = corner.startsWith("Top");
            const isLeft = corner.endsWith("Left");
            const horizontal = isLeft ? bounds.left - own.left : bounds.right - own.right;
            const vertical = isTop ? bounds.top - own.top : bounds.bottom - own.bottom;
            const isShared = Math.abs(horizontal) <= 1 && Math.abs(vertical) <= 1;
            if (isShared && (box === element || computed.overflow !== "visible")) {
                const radius = Number.parseFloat(computed[`border${corner}Radius`]);
                corners[index] = Math.max(corners[index] ?? 0, radius);
            }
        }
    }

    return corners;
}
