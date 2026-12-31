import { present, schema } from "@destack/schema";
import { createMediaQuery } from "../primitives/media.ts";
import { createContext, useContext } from "../solid/context.ts";
import { type Accessor, createMemo, createSignal, onCleanup } from "../solid/reactive.ts";
import { isServer } from "@solidjs/web";
import { makeEventListener } from "../primitives/event-listener.ts";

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

/** The frame around a window that stands inside a page, such as a phone drawn on it. */
export type WindowFrame = {
    /** The name the frame's element gives as its CSS anchor. */
    readonly anchor: string;
    /** The radius of the frame's lower corners, as a CSS length. */
    readonly radius: string;
};

/** The window around a page, whose size a framed page takes from its shell. */
export class PageWindow {
    /** The window's size class: the one the shell told, else the page's own. */
    readonly size: Accessor<WindowSize>;
    /** The room a home indicator takes at the bottom, in CSS pixels. */
    readonly bottom: Accessor<number>;
    /** The frame sheets rise in, null for the viewport. */
    readonly frame: WindowFrame | null;
    /** Whether the inspector is open beside the page. */
    readonly isInspecting: Accessor<boolean>;
    /** Follow the inspector of the page's own shell. */
    readonly followInspector: (isInspecting: Accessor<boolean>) => void;
    /** Take the size class the shell tells. */
    readonly #setSize: (size: WindowSize) => void;
    /** Take the room at the bottom the shell tells. */
    readonly #setBottom: (bottom: number) => void;
    /** Set whether the inspector is open. */
    readonly #setInspecting: (isInspecting: boolean) => void;

    /** Start at the page's own size class and room, in a frame or the viewport. */
    constructor(
        own: Accessor<WindowSize>,
        ownBottom: Accessor<number>,
        frame: WindowFrame | null = null,
    ) {
        // start with nothing told
        this.frame = frame;
        const [size, setSize] = createSignal<WindowSize | undefined>(undefined, {
            ownedWrite: true,
            name: "page window size",
        });
        const [bottom, setBottom] = createSignal<number | undefined>(undefined, {
            ownedWrite: true,
            name: "page window bottom",
        });

        // create the inspector's state
        const [isInspecting, setInspecting] = createSignal<boolean | undefined>(undefined, {
            ownedWrite: true,
            name: "page window inspector",
        });
        const [shell, setShell] = createSignal<Accessor<boolean> | undefined>(undefined, {
            ownedWrite: true,
            name: "page window shell",
        });

        // read what the shell told, else the page's own
        this.size = () => size() ?? own();
        this.bottom = () => bottom() ?? ownBottom();

        // read the outer shell first
        this.isInspecting = () => isInspecting() ?? shell()?.() ?? false;
        this.followInspector = (next) => {
            setShell(() => next);
            onCleanup(() => setShell((current) => (current === next ? undefined : current)));
        };

        // connect the setters
        this.#setSize = (next) => void setSize(next);
        this.#setBottom = (next) => void setBottom(next);
        this.#setInspecting = (next) => void setInspecting(next);
    }

    /** Set the values the outer shell sends. */
    follow(size: WindowSize, bottom: number, isInspecting: boolean): void {
        this.#setSize(size);
        this.#setBottom(bottom);
        this.#setInspecting(isInspecting);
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
    // measure again as the person turns the device
    const [turns, setTurns] = createSignal(0, { ownedWrite: true, name: "page turns" });
    if (!isServer) {
        makeEventListener(window, "resize", () => setTurns((count) => count + 1));
    }

    // measure once it is read, as a page in a shell takes the shell's
    return createMemo(
        () => {
            // take no room on the server
            turns();
            if (isServer) {
                return 0;
            }

            // resolve the platform's value on the head, whose styles no element on screen inherits
            const { head } = document;
            head.style.setProperty(SCREEN_BOTTOM, "env(safe-area-inset-bottom, 0px)");
            const resolved = Number.parseFloat(
                getComputedStyle(head).getPropertyValue(SCREEN_BOTTOM),
            );
            head.style.removeProperty(SCREEN_BOTTOM);

            // take no room where the platform tells none
            return Number.isNaN(resolved) ? 0 : resolved;
        },
        { lazy: true, name: "own bottom" },
    );
}
