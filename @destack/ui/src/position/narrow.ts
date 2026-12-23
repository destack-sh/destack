import { type Accessor, createMemo, usePageWindow } from "@destack/view";
import { createElementSize } from "@destack/view/primitives/resize-observer";

/** The width below which lists replace tables, in rem. */
const NARROW_WIDTH = 36;

/** Follow whether an element is narrower than a limit, in rem. */
export function createNarrow(
    target: Accessor<Element | undefined>,
    limit: number = NARROW_WIDTH,
): Accessor<boolean> {
    const pageWindow = usePageWindow();
    const size = createElementSize(target);

    return createMemo(() => {
        // use the window's size until measured
        const { width } = size;
        if (width === null || width === 0) {
            return pageWindow.size() === "compact";
        }
        const { fontSize } = getComputedStyle(document.documentElement);

        return width < limit * Number.parseFloat(fontSize);
    });
}
