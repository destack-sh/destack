import { onCleanup, useEnvironment } from "@destack/view";

/** The milliseconds a drag waits over an element before the element opens, as long as a lift. */
const OPEN_DELAY = 500;

/** Open an element, such as an app's icon, once a drag waits over it. */
export function useDragOpen() {
    // count the wait over the element
    const { clock } = useEnvironment();
    let timer: ReturnType<typeof clock.setTimeout> | undefined;
    const stop = (): void => {
        clock.clearTimeout(timer);
        timer = undefined;
    };
    onCleanup(stop);

    return {
        onDragEnter: (event: DragEvent) => {
            const element = event.currentTarget;
            if (!isWithin(event) && element instanceof HTMLElement) {
                stop();
                timer = clock.setTimeout(() => element.click(), OPEN_DELAY);
            }
        },
        onDragLeave: (event: DragEvent) => {
            if (!isWithin(event)) {
                stop();
            }
        },
        onDrop: stop,
    };
}

/** Report whether a drag steps within an element, rather than over the edge. */
function isWithin({ currentTarget, relatedTarget }: DragEvent): boolean {
    return (
        currentTarget instanceof Node &&
        relatedTarget instanceof Node &&
        currentTarget.contains(relatedTarget)
    );
}
