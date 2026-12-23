import { type Accessor, createSignal, onSettled } from "@destack/view";

/** Follow the height of a phone's keyboard over the page, in pixels, zero without one. */
export function createKeyboardInset(): Accessor<number> {
    const [inset, setInset] = createSignal(0, { ownedWrite: true });
    onSettled(() => {
        // measure what the keyboard covers, leaving a zoomed page alone
        const viewport = window.visualViewport ?? undefined;
        if (viewport === undefined) {
            return;
        }
        const measure = () => {
            const covered = window.innerHeight - viewport.height - viewport.offsetTop;
            setInset(viewport.scale === 1 ? Math.max(0, Math.round(covered)) : 0);
        };
        measure();
        viewport.addEventListener("resize", measure);
        viewport.addEventListener("scroll", measure);

        return () => {
            viewport.removeEventListener("resize", measure);
            viewport.removeEventListener("scroll", measure);
        };
    });

    return inset;
}
