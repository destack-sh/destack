import type { Clock } from "@destack/environment";
import * as style from "@destack/style";
import { motion } from "@destack/theme/tokens.stylex";
import { flush } from "@destack/view";
import { Swipe, type SwipeEvent } from "../interaction/index.ts";
import type { EventCalendarState } from "./state.ts";

/** The distance a finger travels before a view follows it, past a wavering tap or scroll. */
const DISTANCE = 12;

/** The speed past which a swipe turns the page however short, in pixels per millisecond. */
const FLICK_SPEED = 0.4;

/** The milliseconds in a second, as computed styles give durations in seconds. */
const SECOND = 1000;

/** The styles of a view a finger swipes. */
const styles = style.create({
    view: {
        touchAction: "pan-y pinch-zoom",
        transitionProperty: "translate",
        transitionDuration: motion.durationMedium,
        transitionTimingFunction: motion.easingStandard,
    },
});

/** A finger's swipe across a calendar view, which turns its pages. */
export class EventCalendarSwipe {
    /** The calendar. */
    readonly #state: EventCalendarState;
    /** Read whether the text runs from the right. */
    readonly #isReversed: () => boolean;
    /** The swipe the view follows to either side. */
    readonly #swipe: Swipe;

    /** Turn the pages of a calendar. */
    constructor(
        state: EventCalendarState,
        isReversed: () => boolean,
        clock: Pick<Clock, "setTimeout" | "clearTimeout">,
    ) {
        this.#state = state;
        this.#isReversed = isReversed;
        this.#swipe = new Swipe(
            {
                sides: () => ["left", "right"],
                distance: DISTANCE,
                flickSpeed: FLICK_SPEED,
                canStart: (event) => event.pointerType === "touch",
                onSwipeEnd: (event) => this.#turn(event),
            },
            clock,
        );
    }

    /** Read the handlers of the view's element, which leave its presses to what is inside. */
    attributes() {
        return this.#swipe.attributes();
    }

    /** Read the styles of the view's element. */
    style(): style.Styles {
        return [styles.view, this.#swipe.style()];
    }

    /** Turn the page where the view leaves to a side. */
    #turn({ side, target }: SwipeEvent): void {
        // slide back by the view's own transition
        if (side === undefined) {
            return;
        }
        this.#state.step((side === "left") !== this.#isReversed() ? 1 : -1);

        // bring the next page in from the other side, as fast and smooth as the view slides back
        flush();
        const { transitionDuration, transitionTimingFunction } = getComputedStyle(target);
        const { width } = target.getBoundingClientRect();
        const from = `${String(side === "left" ? width : -width)}px 0`;
        target.animate([{ translate: from }, { translate: "0 0" }], {
            duration: Number.parseFloat(transitionDuration) * SECOND,
            easing: transitionTimingFunction,
        });
    }
}
