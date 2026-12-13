import { media } from "@destack/style/media.stylex";
import * as style from "@destack/style";
import { motion } from "@destack/theme/tokens.stylex";
import { type Accessor, createSignal } from "@destack/view";
import type { EventCalendarControl } from "./control.ts";

/** The distance a finger travels before a view follows it, past a wavering tap or scroll. */
const DISTANCE = 12;

/** The share of its width a view is swiped past to turn the page on release. */
const TURN_SHARE = 0.25;

/** The speed past which a swipe turns the page however short, in pixels per millisecond. */
const FLICK_SPEED = 0.4;

/** The distance a flick travels at least, in pixels. */
const FLICK_DISTANCE = 24;

/** The milliseconds in a second, as computed styles give durations in seconds. */
const SECOND = 1000;

/** The styles of a view a finger swipes. */
const styles = style.create({
    view: {
        touchAction: "pan-y pinch-zoom",
        transitionProperty: "translate",
        transitionDuration: { default: motion.durationMedium, [media.motionReduce]: "0s" },
        transitionTimingFunction: motion.easingStandard,
    },
    moving: {
        transitionProperty: "none",
        userSelect: "none",
    },
    at: (offset: number) => ({ translate: `${String(offset)}px 0` }),
});

/** A finger's place and time. */
interface Place {
    /** The horizontal place. */
    readonly x: number;
    /** The vertical place. */
    readonly y: number;
    /** The time, in milliseconds. */
    readonly time: number;
}

/** A finger that swipes a view. */
interface Finger {
    /** Where it pressed. */
    readonly start: Place;
    /** Where it is. */
    last: Place;
    /** Whether the view follows it, undecided until it travelled. */
    isFollowed: boolean | undefined;
}

/** A finger's swipe across a calendar view, which turns its pages. */
export class EventCalendarSwipe {
    /** Read how far the view is swiped, undefined while it rests. */
    readonly offset: Accessor<number | undefined>;
    /** The calendar. */
    readonly #control: EventCalendarControl;
    /** Read whether the text runs from the right. */
    readonly #isReversed: () => boolean;
    /** Set how far the view is swiped. */
    readonly #setOffset: (offset: number | undefined) => void;
    /** The finger. */
    #finger: Finger | undefined;

    /** Turn the pages of a calendar. */
    constructor(control: EventCalendarControl, isReversed: () => boolean) {
        // rest without a finger
        const [offset, setOffset] = createSignal<number | undefined>(undefined, {
            ownedWrite: true,
        });
        this.offset = offset;
        this.#control = control;
        this.#isReversed = isReversed;
        this.#setOffset = (next) => void setOffset(next);
        this.#finger = undefined;
    }

    /** Read the handlers of the view's element, which leave its pointer to what is inside. */
    attributes() {
        return {
            onTouchStart: (event: TouchEvent) => this.#start(event),
            onTouchMove: (event: TouchEvent & { readonly currentTarget: HTMLElement }) =>
                this.#follow(event),
            onTouchEnd: (event: TouchEvent & { readonly currentTarget: HTMLElement }) =>
                this.#end(event.currentTarget),
            onTouchCancel: () => this.#rest(),
        };
    }

    /** Read the styles of the view's element. */
    style(): style.Styles {
        const offset = this.offset();

        return offset === undefined ? styles.view : [styles.view, styles.moving, styles.at(offset)];
    }

    /** Take a finger alone. */
    #start(event: TouchEvent): void {
        // leave two fingers to a pinch
        const [touch, ...others] = event.touches;
        if (touch === undefined || others.length > 0) {
            this.#rest();

            return;
        }
        const start = { x: touch.clientX, y: touch.clientY, time: event.timeStamp };
        this.#finger = { start, last: start, isFollowed: undefined };
    }

    /** Follow the finger along the view, unless it scrolls, drags an event or sweeps a time. */
    #follow(event: TouchEvent & { readonly currentTarget: HTMLElement }): void {
        // step to where it is
        const finger = this.#finger;
        const [touch] = event.touches;
        if (finger === undefined || touch === undefined) {
            return;
        }
        finger.last = { x: touch.clientX, y: touch.clientY, time: event.timeStamp };

        // decide once it travelled
        const across = finger.last.x - finger.start.x;
        const along = finger.last.y - finger.start.y;
        if (finger.isFollowed === undefined && Math.hypot(across, along) > DISTANCE) {
            const isTaken = event.currentTarget.querySelector("[data-moving]") !== null;
            finger.isFollowed = Math.abs(across) > Math.abs(along) && !isTaken;
        }
        if (finger.isFollowed === true) {
            this.#setOffset(across);
        }
    }

    /** Turn the page where the view was swiped far or fast enough, else rest. */
    #end(view: HTMLElement): void {
        // measure how far and how fast
        const finger = this.#finger;
        if (finger?.isFollowed !== true) {
            this.#rest();

            return;
        }
        const { start, last } = finger;
        const travel = last.x - start.x;
        const speed = Math.abs(travel) / Math.max(1, last.time - start.time);
        const { width } = view.getBoundingClientRect();
        const isFar = Math.abs(travel) > width * TURN_SHARE;
        const isFlick = speed > FLICK_SPEED && Math.abs(travel) > FLICK_DISTANCE;

        // bring the next page in from the other side, as fast and smooth as the view slides back
        if (isFar || isFlick) {
            this.#control.step(travel < 0 !== this.#isReversed() ? 1 : -1);
            this.#finger = undefined;
            this.#setOffset(0);
            const { transitionDuration, transitionTimingFunction } = getComputedStyle(view);
            const from = `${String(-Math.sign(travel) * width)}px 0`;
            const turn = view.animate([{ translate: from }, { translate: "0 0" }], {
                duration: Number.parseFloat(transitionDuration) * SECOND,
                easing: transitionTimingFunction,
            });
            turn.onfinish = () => this.#settle();
        }
        // else slide back
        else {
            this.#rest();
        }
    }

    /** Let the view rest after a turn, unless a finger took it again. */
    #settle(): void {
        if (this.#finger === undefined) {
            this.#setOffset(undefined);
        }
    }

    /** Let the view rest. */
    #rest(): void {
        this.#finger = undefined;
        this.#setOffset(undefined);
    }
}
