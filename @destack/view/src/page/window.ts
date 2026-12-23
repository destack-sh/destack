import { present, schema } from "@destack/schema";
import { createMediaQuery } from "../primitives/media.ts";
import { createContext, useContext } from "../solid/context.ts";
import { type Accessor, createSignal, onSettled } from "../solid/reactive.ts";

/** The widths of a compact window: below the theme's medium breakpoint. */
const COMPACT_QUERY = "(width < 48rem)";

/** The widths of a window below the theme's large breakpoint. */
const MEDIUM_QUERY = "(width < 64rem)";

/** The CSS property a page resolves the room of its screen's bottom edge through. */
const SCREEN_BOTTOM = "--destack-screen-bottom";

/** A window's size class: a phone's, a tablet's or a desktop's. */
export const WindowSize = schema.enum(["compact", "medium", "expanded"]);
/** A window's size class. */
export type WindowSize = schema.Infer<typeof WindowSize>;

/** The window around a page, whose size a framed page takes from its shell. */
export class PageWindow {
    /** The window's size class: the one the shell told, else the page's own. */
    readonly size: Accessor<WindowSize>;
    /** The room a home indicator takes at the bottom, in CSS pixels. */
    readonly bottom: Accessor<number>;
    /** Take the size class the shell tells. */
    readonly #setSize: (size: WindowSize) => void;
    /** Take the room at the bottom the shell tells. */
    readonly #setBottom: (bottom: number) => void;

    /** Start at the page's own size class and room. */
    constructor(own: Accessor<WindowSize>, ownBottom: Accessor<number>) {
        // start with nothing told
        const [size, setSize] = createSignal<WindowSize | undefined>(undefined, {
            ownedWrite: true,
            name: "page window size",
        });
        const [bottom, setBottom] = createSignal<number | undefined>(undefined, {
            ownedWrite: true,
            name: "page window bottom",
        });

        // read what the shell told, else the page's own
        this.size = () => size() ?? own();
        this.bottom = () => bottom() ?? ownBottom();
        this.#setSize = (next) => void setSize(next);
        this.#setBottom = (next) => void setBottom(next);
    }

    /** Take the window's size class and bottom room from the shell around the page. */
    follow(size: WindowSize, bottom: number): void {
        this.#setSize(size);
        this.#setBottom(bottom);
    }
}

/** The window around the page, null outside one. */
export const PageWindowContext = createContext<PageWindow | null>(null);

/** Read the window around the page, refusing a caller outside one. */
export function usePageWindow(): PageWindow {
    return present(useContext(PageWindowContext), "the window of the page");
}

/** Follow the size class of the page's own viewport, expanded on the server. */
export function createPageSize(): Accessor<WindowSize> {
    const isCompact = createMediaQuery(COMPACT_QUERY);
    const isMedium = createMediaQuery(MEDIUM_QUERY);

    return () => (isCompact() ? "compact" : isMedium() ? "medium" : "expanded");
}

/** Follow the room a home indicator takes at the bottom of the page's own screen, in CSS pixels. */
export function createPageBottom(): Accessor<number> {
    const [bottom, setBottom] = createSignal(0, { ownedWrite: true, name: "own bottom" });
    onSettled(() => {
        // resolve the platform's value through a property, as scripts cannot read it
        const root = document.documentElement;
        const measure = () => {
            // read it once resolved
            root.style.setProperty(SCREEN_BOTTOM, "env(safe-area-inset-bottom, 0px)");
            const resolved = Number.parseFloat(
                getComputedStyle(root).getPropertyValue(SCREEN_BOTTOM),
            );
            root.style.removeProperty(SCREEN_BOTTOM);

            // take no room where the platform tells none
            setBottom(Number.isNaN(resolved) ? 0 : resolved);
        };

        // measure it now, and again as the person turns the device
        measure();
        window.addEventListener("resize", measure);

        return () => window.removeEventListener("resize", measure);
    });

    return bottom;
}
