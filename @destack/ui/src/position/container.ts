import { type Accessor, createSignal, onFlush } from "@destack/view";

/** The parent of a mounted element. */
export interface Container {
    /** The parent element, absent before the mount. */
    readonly element: Accessor<HTMLElement | undefined>;
    /** Set the mounted element. */
    readonly attach: (mounted: HTMLElement) => void;
}

/** Follow the parent of a mounted element. */
export function createContainer(): Container {
    const [element, setElement] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });

    // read the parent once the element is in it
    const attach = (mounted: HTMLElement): void =>
        onFlush(() => void setElement(mounted.parentElement ?? undefined));

    return { element, attach };
}
