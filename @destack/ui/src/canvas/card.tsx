import * as style from "@destack/style";
import { surface } from "@destack/theme/surface";
import { color, radius, shadow, stroke } from "@destack/theme/tokens.stylex";
import { createSignal, For, type JSX, onSettled, Show } from "@destack/view";
import { ArrowPath } from "./arrow.ts";
import { pixels } from "./pixels.ts";
import { CanvasState, useCanvas } from "./state.ts";
import { type CanvasBox, type CanvasPoint, type CanvasShape } from "./shape.ts";

/** The width of a card in pixels, as wide as an open thread. */
const CARD_WIDTH = 280;

/** The pixels between the ends of an arrow and what they meet. */
const ARROW_GAP = 6;

/** The pixels under which an arrow is left out, as its head alone takes twelve. */
const LEAST_ARROW = 16;

/** The bend of an arrow, as a share of its length. */
const ARROW_BEND = 0.15;

/** The pixels a pointer moves before a press drags, past a hand's tremor. */
const DRAG_DISTANCE = 4;

/** The styles of a comment card. */
const styles = style.create({
    arrow: {
        position: "absolute",
        insetInlineStart: 0,
        insetBlockStart: 0,
        width: 1,
        height: 1,
        overflow: "visible",
        pointerEvents: "none",
    },
    line: {
        fill: "none",
        stroke: color.mutedForeground,
        strokeWidth: stroke.ring,
        strokeLinecap: "round",
        strokeLinejoin: "round",
    },
    card: (left: string, top: string) => ({
        position: "absolute",
        insetInlineStart: left,
        insetBlockStart: top,
        width: CARD_WIDTH,
        borderRadius: radius[4],
        boxShadow: shadow.raised,
        pointerEvents: "auto",
        touchAction: "none",
        userSelect: "none",
    }),
});

/** The properties of a comment card. */
export interface CanvasCommentCardProperties {
    /** What it is about, in pixels from the camera. */
    readonly about: CanvasBox;
    /** Where the corner of its card stands, in pixels from the camera. */
    readonly at: CanvasPoint;
    /** The name of its card. */
    readonly label: string;
    /** Handle a press on the card that a drag may follow. */
    readonly onPointerDown: (event: PointerEvent & { readonly currentTarget: HTMLElement }) => void;
    /** The content of the card. */
    readonly children: JSX.Element;
}

/** Render a card with an arrow to what it is about on a canvas. */
export function CanvasCommentCard(properties: CanvasCommentCardProperties): JSX.Element {
    // follow the height of the card
    const canvas = useCanvas();
    const [height, setHeight] = createSignal(0, { ownedWrite: true });
    let element: HTMLElement | undefined;
    onSettled(() => {
        if (element === undefined) {
            return undefined;
        }
        const card = element;
        const resizes = new ResizeObserver(() => void setHeight(card.offsetHeight));
        resizes.observe(card);

        return () => resizes.disconnect();
    });

    // run the arrow from the edge of the card to the edge of what it is about
    const arrow = (): CanvasShape | undefined => {
        // find both edges on the line between the middles
        const card = { ...properties.at, width: CARD_WIDTH, height: height() };
        const start = edgeOf(card, CanvasState.center(properties.about));
        const end = edgeOf(properties.about, CanvasState.center(card));
        const length = Math.hypot(end.x - start.x, end.y - start.y);
        const isCovering = CanvasState.union([card, properties.about]);
        const isApart =
            isCovering.width > card.width + properties.about.width ||
            isCovering.height > card.height + properties.about.height;

        return length < LEAST_ARROW || !isApart
            ? undefined
            : {
                  ...canvas.draft("text", { x: 0, y: 0 }),
                  id: "card",
                  parent: null,
                  x: 0,
                  y: 0,
                  form: {
                      kind: "arrow",
                      start: { kind: "free", point: start },
                      end: { kind: "free", point: end },
                      bend: length * ARROW_BEND,
                      route: "arc",
                      startHead: "none",
                      endHead: "arrow",
                  },
              };
    };

    return (
        <>
            {/* Arrow */}
            <Show when={arrow()}>
                {(shape) => (
                    <svg
                        data-slot="canvas-comment-card-arrow"
                        aria-hidden="true"
                        {...style.attrs(styles.arrow)}
                    >
                        <path
                            d={ArrowPath.line(canvas.arrow(shape()))}
                            {...style.attrs(styles.line)}
                        />
                        <For each={ArrowPath.heads(shape().form, canvas.arrow(shape()))}>
                            {(head) => <path d={head.path} {...style.attrs(styles.line)} />}
                        </For>
                    </svg>
                )}
            </Show>

            {/* Card */}
            <div
                ref={(created) => (element = created)}
                data-slot="canvas-comment-card"
                role="group"
                aria-label={properties.label}
                onPointerDown={(event) => properties.onPointerDown(event)}
                onWheel={(event) => {
                    // scroll long comments in place of the canvas
                    if (isScrollable(event.target, event.currentTarget)) {
                        event.stopPropagation();
                    }
                }}
                {...style.attrs(
                    surface.popover,
                    styles.card(pixels(properties.at.x), pixels(properties.at.y)),
                )}
            >
                {properties.children}
            </div>
        </>
    );
}

/** Follow a drag from a press, past a hand's tremor, and end it where the pointer lets go. */
export function dragFrom(
    event: PointerEvent & { readonly currentTarget: HTMLElement },
    onMove: (by: CanvasPoint) => void,
    onEnd: (by: CanvasPoint | null) => void,
): void {
    // follow the main button alone, and leave words a person writes to it
    const target = event.target instanceof Element ? event.target : event.currentTarget;
    if (event.button !== 0 || target.closest("[role=textbox]") !== null) {
        return;
    }
    const from = { x: event.clientX, y: event.clientY };
    const view = event.currentTarget.ownerDocument;
    const listening = new AbortController();
    const { signal } = listening;
    let isMoved = false;
    const byOf = (step: PointerEvent) => ({ x: step.clientX - from.x, y: step.clientY - from.y });

    // report each step
    view.addEventListener(
        "pointermove",
        (step) => {
            // leave other fingers
            if (step.pointerId !== event.pointerId) {
                return;
            }
            const by = byOf(step);
            isMoved ||= Math.hypot(by.x, by.y) > DRAG_DISTANCE;
            if (isMoved) {
                onMove(by);
            }
        },
        { signal },
    );

    // leave out the click after a drag, until the next press
    view.addEventListener(
        "pointerup",
        (step) => {
            // leave other fingers
            if (step.pointerId !== event.pointerId) {
                return;
            }
            listening.abort();
            if (isMoved) {
                view.addEventListener("click", swallow, { capture: true, once: true });
                view.addEventListener(
                    "pointerdown",
                    () => view.removeEventListener("click", swallow, { capture: true }),
                    { capture: true, once: true },
                );
                onEnd(byOf(step));
            }
        },
        { signal },
    );
    view.addEventListener(
        "pointercancel",
        (step) => {
            if (step.pointerId === event.pointerId) {
                listening.abort();
                onEnd(null);
            }
        },
        { signal },
    );
}

/** Report whether a wheel over an element scrolls something in a card. */
function isScrollable(target: EventTarget | null, card: HTMLElement): boolean {
    // look from the element up to the card
    for (
        let element = target instanceof Element ? target : null;
        element !== null && element !== card;
        element = element.parentElement
    ) {
        const { overflowY } = getComputedStyle(element);
        if (overflowY === "auto" && element.scrollHeight > element.clientHeight) {
            return true;
        }
    }

    return false;
}

/** Leave an event to nothing below. */
function swallow(event: Event): void {
    event.stopPropagation();
}

/** Read where the line from a box's middle to a point leaves the box, a gap outside. */
function edgeOf(box: CanvasBox, to: CanvasPoint): CanvasPoint {
    // stay at the middle for the same point
    const middle = CanvasState.center(box);
    const by = { x: to.x - middle.x, y: to.y - middle.y };
    const length = Math.hypot(by.x, by.y);
    if (length === 0) {
        return middle;
    }

    // go as far as the nearer side, and the gap
    const across = by.x === 0 ? Infinity : box.width / 2 / Math.abs(by.x);
    const down = by.y === 0 ? Infinity : box.height / 2 / Math.abs(by.y);
    const share = Math.min(across, down) + ARROW_GAP / length;

    return { x: middle.x + by.x * share, y: middle.y + by.y * share };
}
