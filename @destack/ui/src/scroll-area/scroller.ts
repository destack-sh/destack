import { type Accessor, createContext } from "@destack/view";

/** The element that scrolls the content inside it, such as a page's main column. */
export const ScrollerContext = createContext<Accessor<HTMLElement | undefined> | null>(null);

/** What scrolls a list's items: the list itself, or the page around it. */
export type Scroll = "self" | "page";

/** Follow the distance from a scroller's content start to an element in it, until stopped. */
export function followOffset(
    element: HTMLElement,
    scroller: HTMLElement,
    onChange: (offset: number) => void,
): () => void {
    // read the distance now
    const follow = () => {
        const top = element.getBoundingClientRect().top;
        const start = scroller.getBoundingClientRect().top;
        onChange(top - start + scroller.scrollTop);
    };
    follow();

    // read it again as the scroller scrolls or resizes
    scroller.addEventListener("scroll", follow, { passive: true });
    const resizes = new ResizeObserver(follow);
    resizes.observe(scroller);

    return () => {
        // stop following
        scroller.removeEventListener("scroll", follow);
        resizes.disconnect();
    };
}
