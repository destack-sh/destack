import { renderElement, type Render } from "../render/index.ts";
import * as style from "@destack/style";
import { stroke } from "@destack/theme/tokens.stylex";
import {
    createEffect,
    createSignal,
    type InfiniteQueryAccessor,
    type JSX,
    omit,
    Show,
    untrack,
} from "@destack/view";
import { Scroll } from "../position/index.ts";

/** The styles of a load-more element. */
const styles = style.create({
    more: {
        display: "flex",
        justifyContent: "center",
        minBlockSize: stroke.border,
        minInlineSize: stroke.border,
    },
});

/** The properties of a load-more element, the native element's attributes included. */
export interface LoadMoreProperties extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> {
    /** The query whose next rows load as the element comes near the view. */
    readonly query: Pick<InfiniteQueryAccessor<unknown>, "hasNext" | "isFetching" | "fetchNext">;
    /** The distance from the view at which loading starts, in views, one by default. */
    readonly scrollOffset?: number;
    /** What shows while loading, such as a spinner. */
    readonly children?: JSX.Element;
    /** The StyleX styles applied after the element's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
}

/** Render the end of an infinite query's rows, which loads more as it scrolls near the view. */
export function LoadMore(properties: LoadMoreProperties): JSX.Element {
    // watch the element against the view, widened by the offset on every side
    const [element, setElement] = createSignal<HTMLElement>();
    const rest = omit(properties, "query", "scrollOffset", "children");
    createEffect(
        () => ({
            watched: element(),
            isWatching: properties.query.hasNext() && !properties.query.isFetching(),
            scrollOffset: properties.scrollOffset ?? 1,
        }),
        ({ watched, isWatching, scrollOffset }) => {
            // wait for the element and for more rows to load
            if (watched === undefined || !isWatching) {
                return undefined;
            }

            // load as the element comes within the offset of its scrolling ancestor
            const margin = `${String(100 * scrollOffset)}%`;
            const observer = new IntersectionObserver(
                (entries) => {
                    if (entries.some((entry) => entry.isIntersecting)) {
                        untrack(() => properties.query).fetchNext();
                    }
                },
                { root: Scroll.parentOf(watched) ?? null, rootMargin: margin },
            );
            observer.observe(watched);

            return () => observer.disconnect();
        },
    );

    return renderElement("div", "load-more", rest, styles.more, {
        get "data-loading"() {
            return properties.query.isFetching() ? "" : undefined;
        },
        ref: setElement,
        get children() {
            return <Show when={properties.query.isFetching()}>{properties.children}</Show>;
        },
    });
}
