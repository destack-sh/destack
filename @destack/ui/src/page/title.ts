import { type Accessor, createContext, createSignal, onCleanup } from "@destack/view";

/** Where a page shows its title. */
export type PageTitlePlacement = "beside" | "below" | "scrolled";

/** The position of a page's title. */
export class PageTitleState {
    /** The current position, "beside" by default. */
    readonly placement: Accessor<PageTitlePlacement>;
    /** Follow a page's title until its owner is disposed. */
    readonly follow: (placement: Accessor<PageTitlePlacement>) => void;

    /** Create the state without a page. */
    constructor() {
        // use the last page
        const [pages, setPages] = createSignal<readonly Accessor<PageTitlePlacement>[]>([], {
            ownedWrite: true,
        });
        this.placement = () => pages().at(-1)?.() ?? "beside";
        this.follow = (page) => {
            setPages((before) => [...before, page]);
            onCleanup(() => setPages((before) => before.filter((each) => each !== page)));
        };
    }
}

/** The title position of the nearest frame, null outside one. */
export const PageTitleContext = createContext<PageTitleState | null>(null);
