import {
    Boundary,
    createEffect,
    createMemo,
    createSignal,
    isPending,
    type JSX,
    Loading,
    onFlush,
    Show,
    untrack,
} from "@destack/view";
import * as style from "@destack/style";
import { motion } from "@destack/theme/tokens.stylex";
import { loading } from "../loader/loader.stylex.ts";
import { BoundaryFailure } from "./boundary.tsx";

/** The styles of a part that shows one value after another. */
const styles = style.create({
    // lay out the content as the parent does
    stack: {
        display: "contents",
    },
    // stay in view over the content before
    fallback: {
        position: "sticky",
        top: 0,
        flexShrink: 0,
        height: 0,
        visibility: "visible",
    },
    // hide the content before once loading reads as slow
    waiting: {
        visibility: "hidden",
        transitionProperty: "visibility",
        transitionDuration: "0s",
        transitionTimingFunction: motion.easingStandard,
        transitionDelay: loading.delay,
    },
});

/** The properties of a part that shows one value after another. */
export interface AsyncShowProperties<Value extends object | string | undefined> {
    /** The value to show. */
    readonly when: Value;
    /** What shows while the children load, from the loading delay on. */
    readonly fallback: JSX.Element;
    /** Render a value, anew for each one. */
    readonly children: (value: Value) => JSX.Element;
}

/** Show the content of a value until that of the next one loaded, each failing by itself. */
export function AsyncShow<Value extends object | string | undefined>(
    properties: AsyncShowProperties<Value>,
): JSX.Element {
    // follow the value in an update of its own, which waits for its content
    const when = () => properties.when;
    const [shown, setShown] = createSignal({ value: untrack(when) }, { ownedWrite: true });
    createEffect(when, (value) => {
        if (value !== untrack(shown).value) {
            onFlush(() => setShown({ value }));
        }
    });
    const isWaiting = createMemo(() => isPending(shown));

    return (
        <div
            data-slot="async-show"
            aria-busy={isWaiting() ? "true" : undefined}
            {...style.attrs(styles.stack, isWaiting() && styles.waiting)}
        >
            {/* Loading indicator over the content before */}
            <Show when={isWaiting()}>
                <div {...style.attrs(styles.fallback)}>{properties.fallback}</div>
            </Show>

            {/* Content, the one before until the next one loaded */}
            <Loading fallback={properties.fallback}>
                <Show when={shown()} keyed>
                    {({ value }) => (
                        <Boundary ungranted="ask" fallback={BoundaryFailure}>
                            {properties.children(value)}
                        </Boundary>
                    )}
                </Show>
            </Loading>
        </div>
    );
}
