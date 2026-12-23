import { canonicalize } from "@destack/schema";
import {
    type Accessor,
    createContext,
    createEffect,
    onCleanup,
    untrack,
    useContext,
    useEntryState,
    type LocationScroll,
} from "@destack/view";

/** The attribute with the key of an element a page scrolls to, such as a heading's. */
const ANCHOR = "data-anchor";

/** The events of a person moving on their own, which end a scroll that waits for content. */
const PERSON_EVENTS = ["wheel", "touchmove", "pointerdown", "keydown"] as const;

/** Show the element of a key that is not in the document, such as a heading in a closed toggle. */
export type AnchorReveal = (key: string) => void;

/** The reveals of a page's content. */
export type AnchorReveals = Pick<Set<AnchorReveal>, "add" | "delete">;

/** The reveals of the page around, which it asks for a missing element, null outside a page. */
export const AnchorContext = createContext<AnchorReveals | null>(null);

/** Whether pages keep where they are scrolled to in the entry, unlike a preview over a page. */
export const EntryScrollContext = createContext(true);

/** Show elements the page around scrolls to, nothing outside a page. */
export function useAnchorReveal(reveal: AnchorReveal): void {
    const reveals = useContext(AnchorContext);
    reveals?.add(reveal);
    onCleanup(() => reveals?.delete(reveal));
}

/** Keep where a page is scrolled to in its entry, and scroll it where the entry says. */
export function useEntryScroll(scroller: Accessor<HTMLElement | undefined>): AnchorReveals {
    // leave out a preview over the entry's page
    const reveals = new Set<AnchorReveal>();
    if (!useContext(EntryScrollContext)) {
        return reveals;
    }

    // track the place the page shows, and one that waits for its content
    const entry = useEntryState();
    let shown: string | undefined;
    let waiting: LocationScroll | undefined;
    const leave = () => (waiting = undefined);

    // follow the entry's place, which another page or panel moves
    createEffect(
        () => ({ element: scroller(), key: entry.key(), scroll: entry.state().scroll }),
        ({ element, key, scroll }) => {
            const place = canonicalize({ key, scroll });
            if (element !== undefined && place !== shown) {
                shown = place;
                waiting = settle(element, scroll ?? { top: 0, anchor: null }, reveals);
            }
        },
    );

    // follow the scrolling element
    createEffect(scroller, (element) => {
        if (element === undefined) {
            return;
        }
        const listening = new AbortController();
        const options = { signal: listening.signal, passive: true, capture: true };

        // store where the person scrolls to
        const store = () => {
            if (waiting === undefined) {
                const scroll = placeOf(element);
                shown = canonicalize({ key: untrack(entry.key), scroll });
                entry.change({ scroll });
            }
        };
        element.addEventListener("scrollend", store, options);

        // scroll again as content arrives, until the person moves
        const resizes = new ResizeObserver(() => {
            if (waiting !== undefined) {
                waiting = settle(element, waiting, reveals);
            }
        });
        for (const child of element.children) {
            resizes.observe(child);
        }
        for (const type of PERSON_EVENTS) {
            element.ownerDocument.addEventListener(type, leave, options);
        }

        return () => {
            listening.abort();
            resizes.disconnect();
        };
    });

    return reveals;
}

/** Scroll an element to a place, returning the place while its content is not there yet. */
function settle(
    element: HTMLElement,
    scroll: LocationScroll,
    reveals: ReadonlySet<AnchorReveal>,
): LocationScroll | undefined {
    // find the anchor, asking the content to show a missing one
    const { anchor, top } = scroll;
    const found =
        anchor === null ? null : element.querySelector(`[${ANCHOR}="${CSS.escape(anchor.key)}"]`);
    if (anchor !== null && found === null) {
        untrack(() => reveals.forEach((reveal) => reveal(anchor.key)));
    }

    // scroll to the anchor, else to the pixels from the top
    const target =
        anchor === null || found === null
            ? top
            : element.scrollTop + topOf(found) - startOf(element) + anchor.offset;
    element.scrollTop = target;
    const isReached = Math.abs(element.scrollTop - Math.max(target, 0)) < 1;

    return isReached && (anchor === null || found !== null) ? undefined : scroll;
}

/** Read where an element is scrolled to: the last anchor at or above its top. */
function placeOf(element: HTMLElement): LocationScroll {
    // find the anchor the person is at
    const start = startOf(element);
    const anchors = [...element.querySelectorAll(`[${ANCHOR}]`)];
    const at = anchors.findLast((each) => topOf(each) - start < 1);
    const key = at?.getAttribute(ANCHOR);

    return {
        top: Math.max(Math.round(element.scrollTop), 0),
        anchor:
            at === undefined || key === null || key === undefined
                ? null
                : { key, offset: Math.round(start - topOf(at)) },
    };
}

/** Read where the area of a scrolling element starts, inside its scroll padding. */
function startOf(element: HTMLElement): number {
    const padding = Number.parseFloat(getComputedStyle(element).scrollPaddingTop);

    return topOf(element) + (Number.isNaN(padding) ? 0 : padding);
}

/** Read an element's top in the window. */
function topOf(element: Element): number {
    return element.getBoundingClientRect().top;
}
