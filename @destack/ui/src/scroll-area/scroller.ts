import { type Accessor, createContext } from "@destack/view";

/** The element that scrolls the content inside it, such as a page's main column. */
export const ScrollerContext = createContext<Accessor<HTMLElement | undefined> | null>(null);
