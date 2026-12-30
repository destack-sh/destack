import { TaskGroup } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import { canonicalize, present } from "@destack/schema";
import {
    type Accessor,
    createContext,
    createEffect,
    onCleanup,
    untrack,
    useContext,
    useLocationState,
    useEnvironment,
    type LocationScroll,
} from "@destack/view";

/** The attribute with the key of an element a page scrolls to, such as a heading's or a row's. */
const ANCHOR = "data-anchor";

/** The events of a person moving on their own, which end following an entry's place. */
export const PERSON_EVENTS = ["wheel", "touchmove", "pointerdown", "keydown"] as const;

/** Show the element of a key that is not in the document, such as a heading in a closed toggle. */
export type AnchorReveal = (key: string) => void;

/** The reveals of a page's content. */
export type AnchorReveals = Pick<Set<AnchorReveal>, "add" | "delete">;

/** The reveals of the page around, which it asks for a missing element, null outside a page. */
export const AnchorContext = createContext<AnchorReveals | null>(null);

/** The attribute of an element that scrolls to the anchors in it. */
export const ANCHOR_SCROLLER = "data-anchor-scroller";

/** Whether pages keep where they are scrolled to in the entry, unlike a preview over a page. */
export const EntryScrollContext = createContext(true);

/** Show elements the page around scrolls to, nothing outside a page. */
export function useAnchorReveal(reveal: AnchorReveal): void {
    const reveals = useContext(AnchorContext);
    reveals?.add(reveal);
    onCleanup(() => reveals?.delete(reveal));
}

/** Report whether the entry has the place of what scrolls here, outside a preview or a page. */
function useEntryPlace(): boolean {
    return useContext(EntryScrollContext) && useContext(AnchorContext) === null;
}

/** Read how far the entry's page or list is scrolled at first, in pixels. */
export function useEntryTop(): number {
    const { state } = useLocationState();

    return useEntryPlace() ? (untrack(state).scroll?.top ?? 0) : 0;
}

/** Keep where a page or its list is scrolled to in its entry, and scroll it where that says. */
export function useEntryScroll(scroller: Accessor<HTMLElement | undefined>): AnchorReveals {
    // leave out a preview over the entry's page, and a list that scrolls inside a page
    const reveals = new Set<AnchorReveal>();
    if (!useEntryPlace()) {
        return reveals;
    }

    // track the place the page shows, and the one it stays at until the person moves
    const environment = useEnvironment();
    const { log } = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    const entry = useLocationState();
    let current: string | undefined;
    let target: LocationScroll | null = null;
    const leave = () => (target = null);

    // follow the entry's place, which another page or panel moves
    createEffect(
        () => ({ element: scroller(), key: entry.key(), scroll: entry.state().scroll }),
        ({ element, key, scroll }) => {
            const place = canonicalize({ key, scroll });
            if (element !== undefined && place !== current) {
                current = place;
                target = scroll;
                settle(element, scroll ?? { top: 0, anchor: null }, reveals);
                log.debug("destack.view.scroll.restore", attributesOf(placeOf(element)));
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
        const tasks = TaskGroup.detached(listening.signal);
        const store = async (signal: AbortSignal) => {
            // wait until a long list has drawn the rows there
            const key = untrack(entry.key);
            await environment.display.frame(signal);

            // leave a place the entry gave, and an entry the person left meanwhile
            if (target === null && untrack(entry.key) === key) {
                const scroll = placeOf(element);
                current = canonicalize({ key, scroll });
                log.debug("destack.view.scroll.store", attributesOf(scroll));
                entry.change({ scroll });
            }
        };
        element.addEventListener("scrollend", () => tasks.run(store), options);

        // stay at the place as content arrives and resizes, until the person moves
        const resume = () => {
            if (target !== null) {
                settle(element, target, reveals);
                log.debug("destack.view.scroll.restore", attributesOf(placeOf(element)));
            }
        };
        const resizes = new ResizeObserver(resume);
        const measure = () => [...element.children].forEach((child) => resizes.observe(child));
        measure();

        // observe the content again while it stays at a place, which reports it once a frame
        const arrivals = new MutationObserver(() => {
            if (target !== null) {
                resizes.disconnect();
                measure();
            }
        });
        arrivals.observe(element, { childList: true, subtree: true });
        for (const type of PERSON_EVENTS) {
            element.ownerDocument.addEventListener(type, leave, options);
        }

        return () => {
            listening.abort();
            resizes.disconnect();
            arrivals.disconnect();
        };
    });

    return reveals;
}

/** Keep an element in view as content arrives and resizes, until the person moves or it stops. */
export function followElement(element: HTMLElement): () => void {
    // show it at each change of its size
    const resizes = new ResizeObserver(() => element.scrollIntoView({ block: "nearest" }));
    for (let around: Element | null = element; around !== null; around = around.parentElement) {
        resizes.observe(around);
    }

    // stop once the person moves
    const listening = new AbortController();
    const stop = () => {
        listening.abort();
        resizes.disconnect();
    };
    const options = { signal: listening.signal, passive: true, capture: true };
    for (const type of PERSON_EVENTS) {
        element.ownerDocument.addEventListener(type, stop, options);
    }

    return stop;
}

/** Scroll an element to a place, asking its content to show a missing anchor. */
function settle(
    element: HTMLElement,
    scroll: LocationScroll,
    reveals: ReadonlySet<AnchorReveal>,
): void {
    // scroll to the anchor, else to the pixels from the top
    const { anchor, top } = scroll;
    const found =
        anchor === null ? undefined : anchorsOf(element).find((each) => keyOf(each) === anchor.key);
    element.scrollTop =
        anchor === null || found === undefined
            ? top
            : element.scrollTop + topOf(found) - startOf(element) + anchor.offset;

    // ask the content to show a missing anchor
    if (anchor !== null && found === undefined) {
        untrack(() => reveals.forEach((reveal) => reveal(anchor.key)));
    }
}

/** Read where an element is scrolled to: the last anchor at or above its top. */
function placeOf(element: HTMLElement): LocationScroll {
    // find the anchor the person is at
    const start = startOf(element);
    const at = anchorsOf(element).findLast((each) => topOf(each) - start < 1);

    return {
        top: Math.max(Math.round(element.scrollTop), 0),
        anchor: at === undefined ? null : { key: keyOf(at), offset: Math.round(start - topOf(at)) },
    };
}

/** Read a place as the attributes of a log entry. */
function attributesOf({ top, anchor }: LocationScroll) {
    return {
        "destack.scroll.top": top,
        "destack.scroll.anchor": anchor?.key,
        "destack.scroll.offset": anchor?.offset,
    };
}

/** List the anchors an element scrolls itself, without those of a list that scrolls in it. */
function anchorsOf(element: HTMLElement): Element[] {
    return [...element.querySelectorAll(`[${ANCHOR}]`)].filter(
        (each) => each.closest(`[${ANCHOR_SCROLLER}]`) === element,
    );
}

/** Read an anchor's key. */
function keyOf(anchor: Element): string {
    return present(anchor.getAttribute(ANCHOR), "an anchor's key");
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
