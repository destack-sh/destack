import { isHydrating, isServer, onSettled, useContext } from "@destack/view";
import { PreviewCaptureContext } from "@destack/view";

/** How far outside the screen an element is near it, about a screen. */
const MARGIN = "800px 0px";

/** Report whether everything renders at once, as on a server and while hydrating its markup. */
export function isRenderedAtOnce(): boolean {
    return isServer || isHydrating();
}

/** Run once an element comes near the screen, at once in a capture or where nothing observes it. */
export function onNear(element: () => Element | undefined, run: () => void): void {
    const isCaptured = useContext(PreviewCaptureContext) !== null;
    onSettled(() => {
        // run at once
        const observed = element();
        if (isCaptured || observed === undefined || typeof IntersectionObserver === "undefined") {
            run();

            return undefined;
        }

        // run as it comes near
        const observer = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) {
                    run();
                    observer.disconnect();
                }
            },
            { rootMargin: MARGIN },
        );
        observer.observe(observed);

        return () => observer.disconnect();
    });
}
