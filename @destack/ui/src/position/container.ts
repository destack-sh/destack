import { type Accessor, createSignal, onSettled } from "@destack/view";

/** The parent of a mounted element. */
export interface Container {
    /** The parent element, absent before the mount. */
    readonly element: Accessor<HTMLElement | undefined>;
    /** Set the mounted element. */
    readonly attach: (mounted: HTMLElement) => void;
}

/** Follow the parent of a mounted element. */
export function createContainer(): Container {
    // read the parent after the mount
    const [element, setElement] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    let mounted: HTMLElement | undefined;
    onSettled(() => void setElement(mounted?.parentElement ?? undefined));

    return { element, attach: (each) => (mounted = each) };
}
