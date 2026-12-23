import type { Clock } from "@destack/environment";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { type Accessor, createSignal, type Setter } from "@destack/view";
import type { Side } from "../position/index.ts";
import { INTERACTIVE } from "./interaction.ts";
import { Move, type MoveEvent } from "./move.ts";

/** The share of its own extent an element is swiped past to leave on release. */
const LEAVE_SHARE = 0.25;

/** The distance an element of any size is swiped past to leave on release, in pixels. */
const LEAVE_DISTANCE = 48;

/** The speed past which an element leaves on release, in pixels per millisecond, as in Sonner. */
const FLICK_SPEED = 0.11;

/** The distance a flick travels at least before its speed counts, in pixels. */
const FLICK_DISTANCE = 16;

/** The pixels from an edge of the screen in which the system swipes back, as on iOS. */
const SCREEN_EDGE = 24;

/** The styles of an element following a swipe. */
const styles = style.create({
    swiping: {
        transitionDuration: "0s",
        userSelect: "none",
    },
    offset: (translate: string) => ({ translate }),
});

/** The end of a swipe. */
export interface SwipeEvent extends Omit<MoveEvent, "type"> {
    /** The step. */
    readonly type: "swipeend";
    /** The distance travelled toward the first side in pixels, negative away from it. */
    readonly travel: number;
    /** The speed toward the first side as the pointer let go, in pixels per millisecond. */
    readonly speed: number;
    /** The side the element leaves to, undefined for one that springs back. */
    readonly side: Side | undefined;
}

/** The sides and handlers of a swipe. */
export interface SwipeOptions {
    /** Read the side the element may leave to, or two opposite ones. */
    readonly sides: () => readonly [Side, ...Side[]];
    /**
     * The pixels a pointer travels before the element follows it, none by default.
     *
     * A swipe that waits for a distance starts on the controls in the element as well.
     */
    readonly distance?: number;
    /** Handle the swipe ending, released or cancelled. */
    readonly onSwipeEnd?: (event: SwipeEvent) => void;
    /** Report whether a pointer may start a swipe here. */
    readonly canStart?: (event: PointerEvent) => boolean;
    /** The speed of a flick in pixels per millisecond, Sonner's 0.11 by default. */
    readonly flickSpeed?: number;
    /** Whether the element gives way a little when swiped away from its one side. */
    readonly isElastic?: boolean;
}

/** A move that an element follows until it leaves to a side or springs back. */
export class Swipe {
    /** Whether a swipe is under way. */
    readonly isSwiping: Accessor<boolean>;
    /** The distance the pointer travelled toward the first side, negative away from it. */
    readonly offset: Accessor<number | undefined>;
    /** The side the element leaves to where the pointer lets go now, undefined to spring back. */
    readonly leaving: Accessor<Side | undefined>;
    /** The sides and handlers. */
    readonly #options: SwipeOptions;
    /** The move the swipe follows. */
    readonly #move: Move;
    /** Replace the distance travelled. */
    readonly #setOffset: Setter<number | undefined>;
    /** Replace the side the element leaves to. */
    readonly #setLeaving: Setter<Side | undefined>;

    /** Create a swipe toward its sides with its handlers. */
    constructor(options: SwipeOptions, clock: Pick<Clock, "setTimeout" | "clearTimeout">) {
        // start without a swipe under way
        const [offset, setOffset] = createSignal<number | undefined>(undefined, {
            ownedWrite: true,
        });
        const [leaving, setLeaving] = createSignal<Side | undefined>(undefined, {
            ownedWrite: true,
        });
        this.isSwiping = () => offset() !== undefined;
        this.offset = offset;
        this.leaving = leaving;
        this.#options = options;
        this.#setOffset = setOffset;
        this.#setLeaving = setLeaving;

        // follow a pointer from where it pressed
        this.#move = new Move(
            {
                distance: options.distance ?? 0,
                keys: [],
                orientation: () => (isVertical(options.sides()[0]) ? "vertical" : "horizontal"),
                canStart: (event) => this.#canStart(event),
                onMove: (event) => {
                    setOffset(this.#toward(event.offsetX, event.offsetY));
                    setLeaving(this.#sideFor(event));
                },
                onMoveEnd: (event) => this.#end(event),
            },
            clock,
        );
    }

    /** Read the handlers and state a swipeable element spreads. */
    attributes() {
        const move = this.#move.attributes();
        const offset = this.offset;

        return {
            get "data-swiping"(): "" | undefined {
                return offset() === undefined ? undefined : "";
            },
            onPointerDown: move.onPointerDown,
        };
    }

    /** Read the StyleX styles that move the element toward the side by the offset. */
    style(): style.Styles {
        // rest without a swipe
        const offset = this.offset();
        if (offset === undefined) {
            return null;
        }

        // move toward a side, and away from an only one against a resistance
        const [side, opposite] = this.#options.sides();
        const sign = side === "bottom" || side === "right" ? 1 : -1;
        const free = opposite === undefined ? Math.max(offset, 0) : offset;
        const toward = (free - this.resisted()) * sign;
        const translate = isVertical(side) ? `0 ${String(toward)}px` : `${String(toward)}px 0`;

        return [styles.swiping, styles.offset(translate)];
    }

    /** Read how far an elastic element gives way from its side, in pixels, as Vaul dampens it. */
    resisted(): number {
        const away = Math.max(-(this.offset() ?? 0), 0);

        return this.#options.isElastic === true ? Math.max(0, 8 * (Math.log(away + 1) - 2)) : 0;
    }

    /** Report whether a pointer may start a swipe. */
    #canStart(event: PointerEvent): boolean {
        // leave a control to its press, unless the swipe waits for a distance
        const { target } = event;
        const isControl =
            this.#options.distance === undefined &&
            target instanceof Element &&
            target.closest(INTERACTIVE) !== null;

        // leave the screen's edges to the system's swipe back
        const isAside = event.pointerType === "touch" && !isVertical(this.#options.sides()[0]);
        const width = target instanceof Element ? widthAround(target) : 0;
        const isEdge = event.clientX < SCREEN_EDGE || event.clientX > width - SCREEN_EDGE;

        return !isControl && !(isAside && isEdge) && this.#options.canStart?.(event) !== false;
    }

    /** End the swipe. */
    #end(event: MoveEvent): void {
        // leave to the side travelled to, past a share of the extent or on a flick
        const travel = this.#toward(event.offsetX, event.offsetY);
        const speed = this.#toward(event.velocityX, event.velocityY);
        const sign = travel < 0 ? -1 : 1;
        const isFlick =
            speed * sign > (this.#options.flickSpeed ?? FLICK_SPEED) &&
            travel * sign > FLICK_DISTANCE;
        const [side, opposite] = this.#options.sides();
        const flicked = isFlick ? (sign === 1 ? side : opposite) : undefined;
        const left = this.#sideFor(event) ?? flicked;
        this.#setOffset(undefined);
        this.#setLeaving(undefined);
        this.#options.onSwipeEnd?.({
            ...event,
            type: "swipeend",
            travel,
            speed,
            side: event.isCancelled ? undefined : left,
        });
    }

    /** Read the side a move went to past a share of the element's extent, undefined before. */
    #sideFor(event: MoveEvent): Side | undefined {
        // measure the travel against the element's extent
        const [side, opposite] = this.#options.sides();
        const bounds = event.target.getBoundingClientRect();
        const extent = isVertical(side) ? bounds.height : bounds.width;
        const travel = this.#toward(event.offsetX, event.offsetY);
        const isFar = Math.abs(travel) > Math.max(extent * LEAVE_SHARE, LEAVE_DISTANCE);

        return isFar ? (travel > 0 ? side : opposite) : undefined;
    }

    /** Read the part of a horizontal and a vertical distance that points toward the first side. */
    #toward(x: number, y: number): number {
        const [side] = this.#options.sides();
        const along = isVertical(side) ? y : x;

        return side === "bottom" || side === "right" ? along : -along;
    }
}

/** Read the width of the window around an element, in pixels. */
function widthAround(element: Element): number {
    return present(element.ownerDocument.defaultView, "the swiped element's window").innerWidth;
}

/** Report whether a side lies along the vertical axis. */
function isVertical(side: Side): boolean {
    return side === "top" || side === "bottom";
}
